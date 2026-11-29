#!/usr/bin/env node
/** Scan release-bound git content for secrets, private paths, local paths, and personal emails. */
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const DEFAULT_EMAIL_DOMAINS = [
  'example.com',
  'example.org',
  'noreply.github.com',
  'specode.dev',
  't.dev',
  'users.noreply.github.com',
];

const PATH_RULES = [
  { re: /(?:^|\/)\.claude(?:\/|$)/, label: '.claude agent worktrees', devAllowed: true },
  { re: /(?:^|\/)private(?:\/|$)/, label: 'private development notes', devAllowed: true },
  { re: /(?:^|\/)node_modules(?:\/|$)/, label: 'node_modules' },
  { re: /^docs\/(?:plan|check)\.md$/, label: 'internal planning documents', devAllowed: true },
  { re: /^\.devin\/config\.local\.json$/, label: 'local Devin configuration', devAllowed: true },
  { re: /(?:^|\/)\.yomiyasu(?:\/|$)/, label: 'local writing-assistant state', devAllowed: true },
  { re: /(?:^|\/)\.env(?:rc|[.\-_]|$)/, label: 'environment files' },
  { re: /(?:^|\/)id_rsa$/, label: 'SSH private keys' },
  { re: /\.(?:pem|key|p12|pfx)$/i, label: 'certificate or key files' },
];

const SECRET_RULES = [
  { kind: 'private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY(?: BLOCK)?-----/ },
  { kind: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { kind: 'OpenAI or Anthropic API key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/ },
  { kind: 'npm token', re: /\bnpm_[A-Za-z0-9]{30,}\b/ },
  { kind: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: 'AWS access key', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { kind: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { kind: 'credential-bearing URL', re: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i },
  { kind: 'secret-like assignment', re: /(?:password|passwd|api[_-]?key|secret|token)[A-Za-z0-9_-]*\s*[:=]\s*["']?[A-Za-z0-9+/=_-]{16,}["']?/i },
];

const LOCAL_PATH_RULES = [
  { kind: 'macOS user path', re: /\/Users\/[A-Za-z0-9._-]+/ },
  { kind: 'container workspace path', re: /\/workspaces\/[A-Za-z0-9._-]+/ },
];

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const ZERO_SHA = /^0{40}$/;

function usage() {
  return `Usage: node scripts/check-public-hygiene.mjs (--tree | --range <base..head>) [--cwd <dir>] [--dev] [--json]\n`;
}

function git(cwd, args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    shell: false,
    encoding: options.buffer ? undefined : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function allowedEmailDomains() {
  const extra = (process.env.PUBLIC_HYGIENE_ALLOWED_EMAIL_DOMAINS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_EMAIL_DOMAINS, ...extra]);
}

function violation(code, file, line, why, fix) {
  return { code, file, line, why, fix };
}

function pathViolations(path, dev = false) {
  const normalized = path.replaceAll('\\', '/');
  const searchable = normalized.toLowerCase();
  return PATH_RULES.filter((rule) => rule.re.test(searchable) && !(dev && rule.devAllowed)).map((rule) =>
    violation(
      'PUBLIC_HYGIENE_PATH',
      normalized,
      1,
      `${rule.label} must not be published in the release repository.`,
      'Move the file to the private development repository or add it to the release exclusion list.',
    ),
  );
}

function looksPlaceholder(value) {
  return /(?:example|dummy|placeholder|redacted|your[_-]?|xxx+|\*+|<[^>]+>)/i.test(value);
}

function scanText(path, text, dev = false) {
  const out = [];
  const emailDomains = allowedEmailDomains();
  const home = process.env.HOME && isAbsolute(process.env.HOME) ? process.env.HOME : null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i];
    for (const rule of SECRET_RULES) {
      const match = line.match(rule.re);
      if (match && !looksPlaceholder(match[0])) {
        out.push(violation(
          'PUBLIC_HYGIENE_SECRET',
          path,
          lineNo,
          `A ${rule.kind} appears in release-bound content.`,
          'Remove the credential, rotate it if it was ever valid, and keep it outside git.',
        ));
      }
    }
    for (const rule of LOCAL_PATH_RULES) {
      if (rule.re.test(line)) {
        out.push(violation(
          'PUBLIC_HYGIENE_LOCAL_PATH',
          path,
          lineNo,
          `A machine-specific ${rule.kind} appears in release-bound content.`,
          'Replace the absolute local path with a relative path or a documented placeholder.',
        ));
      }
    }
    if (home && home.length > 5 && line.includes(home)) {
      out.push(violation(
        'PUBLIC_HYGIENE_LOCAL_PATH',
        path,
        lineNo,
        'The current machine home directory appears in release-bound content.',
        'Replace the absolute local path with a relative path or a documented placeholder.',
      ));
    }
    for (const match of dev ? [] : line.matchAll(EMAIL_RE)) {
      const domain = match[1].toLowerCase();
      if (!emailDomains.has(domain)) {
        out.push(violation(
          'PUBLIC_HYGIENE_EMAIL',
          path,
          lineNo,
          `Email domain ${domain} is not in the public-release allowlist.`,
          'Use a GitHub noreply address or remove the personal email address.',
        ));
      }
    }
  }
  return out;
}

function scanTree(cwd, dev = false) {
  const output = git(cwd, ['ls-files', '-z'], { encoding: undefined });
  const paths = output.toString('utf8').split('\0').filter(Boolean).sort();
  const out = [];
  const root = realpathSync(cwd);
  for (const path of paths) {
    out.push(...pathViolations(path, dev));
    const full = join(cwd, path);
    let st;
    try {
      st = lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      const target = readlinkSync(full);
      const resolved = resolve(join(full, '..'), target);
      if (isAbsolute(target) || !resolved.startsWith(root + sep)) {
        out.push(violation(
          'PUBLIC_HYGIENE_SYMLINK',
          path,
          1,
          'A tracked symlink points outside the repository or to an absolute machine path.',
          'Replace the symlink with a regular file or a repository-relative symlink.',
        ));
      }
      continue;
    }
    if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
    const buf = readFileSync(full);
    if (buf.includes(0)) continue;
    out.push(...scanText(path, buf.toString('utf8'), dev));
  }
  return out;
}

function splitRange(spec, cwd) {
  const triple = spec.split('...');
  const double = spec.split('..');
  if (triple.length === 2 && triple[0] && triple[1]) {
    const base = git(cwd, ['merge-base', triple[0], triple[1]]).trim();
    return { base, head: triple[1] };
  }
  if (double.length === 2 && double[0] && double[1]) return { base: double[0], head: double[1] };
  throw new Error(`invalid range '${spec}'; expected base..head or base...head`);
}

function metadataViolations(cwd, sha, dev = false) {
  const raw = git(cwd, ['show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', sha]);
  const parts = raw.split('\0');
  const [authorName, authorEmail, committerName, committerEmail, ...messageParts] = parts;
  const message = messageParts.join('\0');
  const domains = allowedEmailDomains();
  const out = [];
  const file = `commit:${sha}`;
  const check = (email, role) => {
    const domain = email.split('@').at(-1)?.toLowerCase() ?? '';
    if (!domains.has(domain)) {
      out.push(violation(
        'PUBLIC_HYGIENE_COMMIT_EMAIL',
        file,
        1,
        `The ${role} email domain ${domain} is not in the public-release allowlist.`,
        'Rewrite the commit using a GitHub noreply email address before publishing it.',
      ));
    }
  };
  if (!dev && authorEmail) check(authorEmail, `author (${authorName})`);
  if (!dev && committerEmail) check(committerEmail, `committer (${committerName})`);
  for (const match of dev ? [] : message.matchAll(EMAIL_RE)) {
    const domain = match[1].toLowerCase();
    if (!domains.has(domain)) {
      out.push(violation(
        'PUBLIC_HYGIENE_COMMIT_EMAIL',
        file,
        1,
        `Commit message or trailer email domain ${domain} is not in the public-release allowlist.`,
        'Remove the personal email address or replace it with a GitHub noreply address.',
      ));
    }
  }
  out.push(...scanText(file, message, dev));
  return { out, message };
}

function scanCommitPatch(cwd, sha, dev = false) {
  const patch = git(cwd, ['-c', 'core.quotePath=false', 'show', '--format=', '--unified=0', '--no-renames', '--no-ext-diff', sha]);
  const out = [];
  let file = null;
  let lineNo = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      file = target === '/dev/null' ? null : target.startsWith('b/') ? target.slice(2) : target;
      if (file) out.push(...pathViolations(file, dev));
      continue;
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      lineNo = Number(hunk[1]);
      continue;
    }
    if (!file) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      out.push(...scanText(file, line.slice(1), dev).map((v) => ({ ...v, line: lineNo })));
      lineNo += 1;
    } else if (!line.startsWith('-') && !line.startsWith('\\')) {
      lineNo += 1;
    }
  }
  return out;
}

function scanRange(cwd, spec, dev = false) {
  const { base, head } = splitRange(spec, cwd);
  const headSha = git(cwd, ['rev-parse', '--verify', head]).trim();
  const commits = ZERO_SHA.test(base)
    ? git(cwd, ['rev-list', '--reverse', headSha]).trim().split('\n').filter(Boolean)
    : git(cwd, ['rev-list', '--reverse', `${base}..${headSha}`]).trim().split('\n').filter(Boolean);
  const out = [];
  for (const sha of commits) {
    out.push(...metadataViolations(cwd, sha, dev).out);
    out.push(...scanCommitPatch(cwd, sha, dev));
  }
  return out;
}

function printHuman(violations) {
  if (violations.length === 0) {
    console.log('✓ public hygiene scan passed');
    return;
  }
  console.error(`✖ ${violations.length} public hygiene violation(s)`);
  for (const v of violations) {
    console.error(`${v.code} ${v.file}:${v.line}`);
    console.error(`  Why: ${v.why}`);
    console.error(`  Fix: ${v.fix}`);
  }
}

function main() {
  let args;
  try {
    args = parseArgs({
      options: {
        tree: { type: 'boolean' },
        range: { type: 'string' },
        cwd: { type: 'string', default: process.cwd() },
        json: { type: 'boolean' },
        dev: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
    });
  } catch (error) {
    console.error(usage());
    console.error(`PUBLIC_HYGIENE_USAGE ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  if (args.values.help || (!args.values.tree && !args.values.range)) {
    console.error(usage());
    process.exit(args.values.help ? 0 : 2);
  }
  const cwd = resolve(args.values.cwd);
  let violations;
  try {
    violations = args.values.tree ? scanTree(cwd, args.values.dev) : scanRange(cwd, args.values.range, args.values.dev);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (args.values.json) console.log(JSON.stringify({ ok: false, code: 'PUBLIC_HYGIENE_SCAN_ERROR', error: message }, null, 2));
    else console.error(`PUBLIC_HYGIENE_SCAN_ERROR ${message}`);
    process.exit(2);
  }
  if (args.values.json) console.log(JSON.stringify({ ok: violations.length === 0, violations }, null, 2));
  else printHuman(violations);
  process.exit(violations.length === 0 ? 0 : 1);
}

main();
