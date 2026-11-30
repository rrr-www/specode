#!/usr/bin/env node
/** Scan release-bound git content for secrets, private paths, local paths, and personal emails. */
import { execFile } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { parseArgs, promisify } from 'node:util';

const DEFAULT_EMAIL_DOMAINS = [
  'example.com',
  'example.org',
  'noreply.github.com',
  'specode.dev',
  't.dev',
  'users.noreply.github.com',
];

const ALLOWED_EMAILS = new Set(['noreply@github.com']);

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
  { kind: 'Linux user path', re: /\/home\/[A-Za-z0-9._-]+/ },
];

const execFileAsync = promisify(execFile);
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const ZERO_SHA = /^0{40}$/;
const SAFE_REV = /^[A-Za-z0-9._/@~^{}-]+$/;

/**
 * A ref that reaches a git call must never be read as an option: `--tag=--all`
 * and `--range=--x...HEAD` bypass the parseArgs check on spaced values, and
 * `--end-of-options` only guards the commands that support it.
 */
function checkRev(what, rev) {
  if (rev.startsWith('-') || rev.includes('..') || !SAFE_REV.test(rev)) {
    throw new Error(`invalid ${what} '${rev.slice(0, 60)}'; expected a git ref, not an option`);
  }
  return rev;
}

function usage() {
  return `Usage: node scripts/check-public-hygiene.mjs (--tree | --range <base..head> | --tag <ref>) [--cwd <dir>] [--dev] [--fallback-base <ref>] [--json]\n`;
}

async function git(cwd, args, options = {}) {
  const result = await execFileAsync('git', args, {
    cwd,
    shell: false,
    encoding: options.buffer ? undefined : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  });
  return result.stdout;
}

function allowedEmailDomains() {
  const extra = (process.env.PUBLIC_HYGIENE_ALLOWED_EMAIL_DOMAINS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_EMAIL_DOMAINS, ...extra]);
}

function emailAllowed(email) {
  const normalized = email.toLowerCase();
  if (ALLOWED_EMAILS.has(normalized)) return true;
  const domain = normalized.split('@').at(-1) ?? '';
  return allowedEmailDomains().has(domain);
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
  const normalized = value.trim().replace(/^(?:password|passwd|api[_-]?key|secret|token)[A-Za-z0-9_-]*\s*[:=]\s*/i, '').replace(/^['"]|['"]$/g, '');
  return /^(?:(?:example)+|dummy|placeholder|redacted|your[_-]?[A-Za-z0-9_-]*|x{3,}|\*+|<[^>]+>)$/i.test(normalized);
}

function regexMatches(line, re) {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  return line.matchAll(new RegExp(re.source, flags));
}

function decodeTextBuffer(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }
  const limit = Math.min(buf.length, 4096);
  let evenNul = 0;
  let oddNul = 0;
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) {
      if (i % 2 === 0) evenNul += 1;
      else oddNul += 1;
    }
  }
  if (evenNul > limit / 8) {
    const swapped = Buffer.allocUnsafe(buf.length - (buf.length % 2));
    for (let i = 0; i + 1 < buf.length; i += 2) {
      swapped[i] = buf[i + 1];
      swapped[i + 1] = buf[i];
    }
    return swapped.toString('utf16le');
  }
  if (oddNul > limit / 8) return buf.toString('utf16le');
  return buf.includes(0) ? null : buf.toString('utf8');
}

function scanText(path, text, dev = false) {
  const out = [];
  const home = process.env.HOME && isAbsolute(process.env.HOME) ? process.env.HOME : null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i];
    for (const rule of SECRET_RULES) {
      for (const match of regexMatches(line, rule.re)) {
      if (!looksPlaceholder(match[0])) {
        out.push(violation(
          'PUBLIC_HYGIENE_SECRET',
          path,
          lineNo,
          `A ${rule.kind} appears in release-bound content.`,
          'Remove the credential, rotate it if it was ever valid, and keep it outside git.',
        ));
      }
      }
    }
    for (const rule of dev ? [] : LOCAL_PATH_RULES) {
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
    if (!dev && home && home.length > 5 && line.includes(home)) {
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
      if (!emailAllowed(match[0])) {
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

async function scanTree(cwd, dev = false) {
  const output = await git(cwd, ['ls-files', '-z'], { encoding: 'buffer' });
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
    if (!st.isFile() || st.size > 64 * 1024 * 1024) continue;
    const text = decodeTextBuffer(readFileSync(full));
    if (text === null) continue;
    out.push(...scanText(path, text, dev));
  }
  return out;
}

async function splitRange(spec, cwd) {
  const triple = spec.split('...');
  const double = spec.split('..');
  if (triple.length === 2 && triple[0] && triple[1]) {
    // No common ancestor (unrelated histories) degrades to the full-history
    // scan — a missing merge-base must widen coverage, never skip it.
    const rangeBase = checkRev('range base', triple[0]);
    const head = checkRev('range head', triple[1]);
    let base;
    try {
      base = (await git(cwd, ['merge-base', '--end-of-options', rangeBase, head])).trim();
    } catch {
      base = ZERO_SHA;
    }
    return { base, head };
  }
  if (double.length === 2 && double[0] && double[1]) return { base: checkRev('range base', double[0]), head: checkRev('range head', double[1]) };
  throw new Error(`invalid range '${spec.slice(0, 60)}'; expected base..head or base...head`);
}

async function metadataViolations(cwd, sha, dev = false) {
  const raw = await git(cwd, ['show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', sha]);
  const parts = raw.split('\0');
  const [authorName, authorEmail, committerName, committerEmail, ...messageParts] = parts;
  const message = messageParts.join('\0');
  const out = [];
  const file = `commit:${sha}`;
  const check = (email, role) => {
    const domain = email.split('@').at(-1)?.toLowerCase() ?? '';
    if (!emailAllowed(email)) {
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
    if (!emailAllowed(match[0])) {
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

async function commitParents(cwd, sha) {
  const parents = (await git(cwd, ['show', '-s', '--format=%P', sha])).trim();
  return parents ? parents.split(/\s+/) : [];
}

async function commitPatch(cwd, sha) {
  const parents = await commitParents(cwd, sha);
  if (parents.length > 1) {
    return {
      parents,
      patch: await git(cwd, ['-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-renames', '--no-ext-diff', parents[0], sha]),
    };
  }
  return {
    parents,
    patch: await git(cwd, ['-c', 'core.quotePath=false', 'show', '--format=', '--unified=0', '--no-renames', '--no-ext-diff', sha]),
  };
}

async function scanCommitPatch(cwd, sha, dev = false) {
  const { parents, patch } = await commitPatch(cwd, sha);
  const out = [];
  const scannedPaths = new Set();
  const opaquePaths = new Set();
  let file = null;
  let lineNo = 0;
  let inHunk = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = null;
      lineNo = 0;
      inHunk = false;
      continue;
    }
    if (line.startsWith('+++ ') && !inHunk) {
      const target = line.slice(4).trim();
      file = target === '/dev/null' ? null : target.startsWith('b/') ? target.slice(2) : target;
      if (file) out.push(...pathViolations(file, dev));
      continue;
    }
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      lineNo = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!file) continue;
    if (line.startsWith('+')) {
      scannedPaths.add(file);
      if (line.includes('\0')) opaquePaths.add(file);
      out.push(...scanText(file, line.slice(1), dev).map((v) => ({ ...v, line: lineNo })));
      lineNo += 1;
    } else if (!line.startsWith('-') && !line.startsWith('\\')) {
      lineNo += 1;
    }
  }
  return { out, parents, scannedPaths, opaquePaths };
}

async function changedPaths(cwd, sha, parents) {
  const args = parents.length > 1
    ? ['diff', '--diff-filter=d', '--name-only', parents[0], sha]
    : ['diff-tree', '--root', '--no-commit-id', '--diff-filter=d', '--name-only', '-r', sha];
  return (await git(cwd, ['-c', 'core.quotePath=false', ...args])).split('\n').filter(Boolean);
}

const BLOB_SIZE_CAP = 64 * 1024 * 1024;
const DIFF_MAX_BUFFER = 160 * 1024 * 1024;

async function decodedAddedLines(cwd, baseText, text) {
  const dir = mkdtempSync(join(tmpdir(), 'hygiene-diff-'));
  try {
    const before = join(dir, 'before.txt');
    const after = join(dir, 'after.txt');
    writeFileSync(before, baseText);
    writeFileSync(after, text);
    let patch;
    try {
      patch = await git(cwd, ['diff', '--no-index', '--unified=0', '--no-ext-diff', '--', before, after], { maxBuffer: DIFF_MAX_BUFFER });
    } catch (error) {
      if (!error || error.code !== 1 || typeof error.stdout !== 'string') return null;
      patch = error.stdout;
    }
    const added = [];
    let lineNo = 0;
    let inHunk = false;
    for (const line of patch.split('\n')) {
      const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        lineNo = Number(hunk[1]);
        inHunk = true;
        continue;
      }
      if (!inHunk) continue;
      if (line.startsWith('+')) {
        added.push(lineNo);
        lineNo += 1;
      } else if (!line.startsWith('-') && !line.startsWith('\\')) {
        lineNo += 1;
      }
    }
    return added;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function decodedParentText(cwd, parent, path) {
  let buf;
  try {
    buf = await git(cwd, ['show', `${parent}:${path}`], { encoding: 'buffer' });
  } catch {
    return '';
  }
  if (buf.length > BLOB_SIZE_CAP) return null;
  return decodeTextBuffer(buf);
}

async function scanChangedBlobs(cwd, sha, parents, scannedPaths, opaquePaths, dev = false) {
  const out = [];
  for (const path of await changedPaths(cwd, sha, parents)) {
    if (!scannedPaths.has(path)) out.push(...pathViolations(path, dev));
    else if (!opaquePaths.has(path)) continue;
    let buf;
    try {
      buf = await git(cwd, ['show', `${sha}:${path}`], { encoding: 'buffer' });
    } catch {
      continue;
    }
    if (buf.length > BLOB_SIZE_CAP) continue;
    const text = decodeTextBuffer(buf);
    if (text === null) continue;
    const baseText = parents.length > 0 ? await decodedParentText(cwd, parents[0], path) : '';
    const added = baseText === null ? null : await decodedAddedLines(cwd, baseText, text);
    const lines = text.split('\n');
    const lineNumbers = added ?? lines.map((_, i) => i + 1);
    for (const lineNo of lineNumbers) {
      const line = lines[lineNo - 1];
      if (line === undefined) continue;
      out.push(...scanText(path, line, dev).map((v) => ({ ...v, line: lineNo })));
    }
  }
  return out;
}

async function commitExists(cwd, rev) {
  try {
    await git(cwd, ['cat-file', '-e', '--end-of-options', `${checkRev('base', rev)}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

async function resolveBase(cwd, base, headSha, fallbackBase) {
  if (!ZERO_SHA.test(base) && (await commitExists(cwd, base))) return base;
  if (fallbackBase && (await commitExists(cwd, fallbackBase))) {
    try {
      return (await git(cwd, ['merge-base', '--end-of-options', fallbackBase, headSha])).trim();
    } catch {
      return '0'.repeat(40);
    }
  }
  return '0'.repeat(40);
}

async function scanCommitRange(cwd, base, headSha, dev = false, fallbackBase = null) {
  const resolvedBase = await resolveBase(cwd, base, headSha, fallbackBase);
  // Commits already reachable from the fallback base (the remote's default
  // tip) are public content: a merge of `main` must not rescan them, so they
  // are excluded from the range regardless of where the base resolved.
  const excluded =
    fallbackBase !== null && !ZERO_SHA.test(fallbackBase) && fallbackBase !== resolvedBase && (await commitExists(cwd, fallbackBase))
      ? [`^${fallbackBase}`]
      : [];
  const commits = ZERO_SHA.test(resolvedBase)
    ? (await git(cwd, ['rev-list', '--reverse', '--end-of-options', headSha, ...excluded])).trim().split('\n').filter(Boolean)
    : (await git(cwd, ['rev-list', '--reverse', '--end-of-options', `${resolvedBase}..${headSha}`, ...excluded])).trim().split('\n').filter(Boolean);
  const out = [];
  for (const sha of commits) {
    out.push(...(await metadataViolations(cwd, sha, dev)).out);
    const patch = await scanCommitPatch(cwd, sha, dev);
    out.push(...patch.out);
    out.push(...(await scanChangedBlobs(cwd, sha, patch.parents, patch.scannedPaths, patch.opaquePaths, dev)));
  }
  return out;
}

async function scanRange(cwd, spec, dev = false, fallbackBase = null) {
  if (fallbackBase !== null) checkRev('fallback base', fallbackBase);
  const { base, head } = await splitRange(spec, cwd);
  const headSha = (await git(cwd, ['rev-parse', '--verify', '--end-of-options', `${head}^{}`])).trim();
  return await scanCommitRange(cwd, base, headSha, dev, fallbackBase);
}

async function scanTag(cwd, ref, dev = false, base = '0'.repeat(40)) {
  const sha = (await git(cwd, ['rev-parse', '--verify', '--end-of-options', checkRev('tag', ref)])).trim();
  const type = (await git(cwd, ['cat-file', '-t', '--end-of-options', sha])).trim();
  const target = (await git(cwd, ['rev-parse', '--verify', '--end-of-options', `${sha}^{}`])).trim();
  const out = [];
  if (type === 'tag') {
    const raw = await git(cwd, ['cat-file', '-p', '--end-of-options', sha]);
    const file = `tag:${sha}`;
    for (const match of dev ? [] : raw.matchAll(EMAIL_RE)) {
      const domain = match[1].toLowerCase();
      if (!emailAllowed(match[0])) {
        out.push(violation(
          'PUBLIC_HYGIENE_COMMIT_EMAIL',
          file,
          1,
          `Tag metadata email domain ${domain} is not in the public-release allowlist.`,
          'Recreate the tag using a GitHub noreply email address before publishing it.',
        ));
      }
    }
    out.push(...scanText(file, raw, dev).filter((v) => v.code !== 'PUBLIC_HYGIENE_EMAIL'));
  }
  out.push(...(await scanCommitRange(cwd, base, target, dev)));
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

async function main() {
  let args;
  try {
    args = parseArgs({
      options: {
        tree: { type: 'boolean' },
        range: { type: 'string' },
        tag: { type: 'string' },
        'fallback-base': { type: 'string' },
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
  const modes = [args.values.tree, Boolean(args.values.range), Boolean(args.values.tag)].filter(Boolean).length;
  if (args.values.help || modes !== 1) {
    console.error(usage());
    process.exit(args.values.help ? 0 : 2);
  }
  const cwd = resolve(args.values.cwd);
  let violations;
  try {
    if (args.values.tree) violations = await scanTree(cwd, args.values.dev);
    else if (args.values.tag) violations = await scanTag(cwd, args.values.tag, args.values.dev);
    else violations = await scanRange(cwd, args.values.range, args.values.dev, args.values['fallback-base']);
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

await main();
