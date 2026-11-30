#!/usr/bin/env node
/** Export a filtered development commit as a clean public-release snapshot commit. */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { parseArgs } from 'node:util';

const SCANNER = join(import.meta.dirname, 'check-public-hygiene.mjs');
const ZERO_BASE = '0'.repeat(40);
const EXACT_EXCLUSIONS = new Set(['docs/check.md', 'docs/plan.md']);
const PREFIX_EXCLUSIONS = ['.claude/', '.devin/', '.yomiyasu/', 'node_modules/', 'private/'];
const GITIGNORE_REQUIRED = ['node_modules', '.claude/', 'private/', '.devin/config.local.json', '.devin/hooks/', '.yomiyasu/'];

function usage() {
  return 'Usage: node scripts/export-public-release.mjs --output <dir> [--cwd <dir>] [--source <ref>] [--message <text>] [--remote <url>] [--push] [--target-ref <name>] [--author-name <name>] [--author-email <email>] [--json]\n';
}

function fail(code, message, json) {
  if (json) console.log(JSON.stringify({ ok: false, code, error: message }, null, 2));
  else console.error(`${code} ${message}`);
  process.exit(1);
}

function git(cwd, args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    shell: false,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...options,
  });
}

function gitBuffer(cwd, args) {
  return execFileSync('git', args, { cwd, shell: false, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
}

function excluded(path) {
  return EXACT_EXCLUSIONS.has(path) || PREFIX_EXCLUSIONS.some((prefix) => path === prefix.slice(0, -1) || path.startsWith(prefix));
}

function validRepoPath(path) {
  return path !== '' && !path.startsWith('/') && !path.includes('\\') && !win32.isAbsolute(path) && !path.split('/').some((part) => part === '' || part === '.' || part === '..');
}

function parseTreeEntries(raw) {
  return raw
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf('\t');
      const meta = entry.slice(0, tab).split(' ');
      return { mode: meta[0], type: meta[1], sha: meta[2], path: entry.slice(tab + 1) };
    });
}

function exportFiles(cwd, source, staging) {
  const entries = parseTreeEntries(gitBuffer(cwd, ['ls-tree', '-r', '-z', '--full-tree', source]));
  for (const entry of entries) {
    if (!validRepoPath(entry.path)) throw new Error(`unsafe git path in source tree: ${entry.path}`);
    if (excluded(entry.path)) continue;
    const target = join(staging, entry.path);
    if (entry.type === 'commit') throw new Error(`submodules are not supported in public exports: ${entry.path}`);
    if (entry.mode === '120000') throw new Error(`symlinks are not supported in public exports: ${entry.path}`);
    if (entry.type !== 'blob') continue;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, gitBuffer(cwd, ['cat-file', 'blob', entry.sha]));
    chmodSync(target, entry.mode === '100755' ? 0o755 : 0o644);
  }
}

function ensureGitignore(staging) {
  const path = join(staging, '.gitignore');
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const lines = existing.split('\n').map((line) => line.trim());
  const missing = GITIGNORE_REQUIRED.filter((line) => !lines.includes(line));
  if (missing.length > 0) writeFileSync(path, `${existing}${existing.endsWith('\n') || existing === '' ? '' : '\n'}${missing.join('\n')}\n`);
}

function scan(cwd, args) {
  return spawnSync(process.execPath, [SCANNER, ...args, '--cwd', cwd, '--json'], {
    shell: false,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

function relayScanFailure(result, json) {
  if (json && result.stdout) console.log(result.stdout.trim());
  else {
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
}

function remoteSpecifier(remote, cwd) {
  if (isAbsolute(remote) || /^[a-z][a-z0-9+.-]*:/i.test(remote) || /^[^/@\s]+@[^/:\s]+:/.test(remote)) return remote;
  return resolve(cwd, remote);
}

function validTargetRef(ref) {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref) && !ref.includes('..') && !ref.endsWith('/');
}

function remoteBranchTip(staging, refname) {
  const refs = git(staging, ['ls-remote', 'release', `refs/heads/${refname}`]);
  return refs.split('\n').map((line) => line.split(/\s+/)[0]).filter(Boolean)[0] ?? null;
}

function remoteDefaultTip(staging) {
  const out = git(staging, ['ls-remote', '--symref', 'release', 'HEAD']);
  let target = null;
  let sha = null;
  for (const line of out.split('\n')) {
    const symref = line.match(/^ref: refs\/heads\/(\S+)\tHEAD$/);
    if (symref) {
      target = symref[1];
      continue;
    }
    const entry = line.match(/^([0-9a-f]{40})\tHEAD$/);
    if (entry) sha = entry[1];
  }
  if (target) return { refname: target, sha };
  return sha ? { refname: null, sha } : null;
}

function fetchSha(staging, refspec, label) {
  try {
    git(staging, ['fetch', '--depth=1', 'release', refspec]);
  } catch (error) {
    throw new Error(`failed to fetch release ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return git(staging, ['rev-parse', '--verify', 'FETCH_HEAD']).trim();
}

function fetchParent(staging, remote, cwd, targetRef) {
  git(staging, ['remote', 'add', 'release', remoteSpecifier(remote, cwd)]);
  let sha;
  try {
    sha = remoteBranchTip(staging, targetRef);
    if (!sha) {
      // A brand-new target ref still needs a shared ancestor with the remote's
      // base branch, otherwise a release pull request cannot be opened.
      const base = remoteDefaultTip(staging);
      return base ? fetchSha(staging, base.refname ? `refs/heads/${base.refname}` : 'HEAD', base.refname ?? 'HEAD') : null;
    }
  } catch (error) {
    throw new Error(`failed to query release remote: ${error instanceof Error ? error.message : String(error)}`);
  }
  return fetchSha(staging, `refs/heads/${targetRef}`, targetRef);
}

function main() {
  let args;
  try {
    args = parseArgs({
      options: {
        cwd: { type: 'string', default: process.cwd() },
        source: { type: 'string', default: 'HEAD' },
        output: { type: 'string' },
        message: { type: 'string', default: 'chore: public release snapshot' },
        remote: { type: 'string' },
        push: { type: 'boolean' },
        'target-ref': { type: 'string', default: 'main' },
        'author-name': { type: 'string' },
        'author-email': { type: 'string' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      allowPositionals: false,
    });
  } catch (error) {
    fail('PUBLIC_EXPORT_USAGE', error instanceof Error ? error.message : String(error), false);
  }
  if (args.values.help) {
    console.log(usage());
    return;
  }
  if (!args.values.output) fail('PUBLIC_EXPORT_USAGE', usage(), args.values.json);
  if (args.values.push && !args.values.remote) fail('PUBLIC_EXPORT_USAGE', '--push requires --remote <url>', args.values.json);
  const targetRef = args.values['target-ref'];
  if (!validTargetRef(targetRef)) fail('PUBLIC_EXPORT_USAGE', '--target-ref must be a git branch name without .. or trailing /', args.values.json);

  const cwd = resolve(args.values.cwd);
  const output = resolve(args.values.output);
  if (existsSync(output)) fail('PUBLIC_EXPORT_OUTPUT_EXISTS', `output path already exists: ${output}`, args.values.json);
  let staging;
  try {
    mkdirSync(dirname(output), { recursive: true });
    staging = mkdtempSync(join(dirname(output), '.specode-public-export-'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail('PUBLIC_EXPORT_FAILED', `${message}. Fix: choose an unused --output path inside a writable directory.`, args.values.json);
  }

  try {
    exportFiles(cwd, args.values.source, staging);
    ensureGitignore(staging);
    git(staging, ['init', '-q', '-b', 'main']);
    git(staging, ['add', '-f', '-A']);

    const treeScan = scan(staging, ['--tree']);
    if (treeScan.status !== 0) {
      relayScanFailure(treeScan, args.values.json);
      const error = new Error('filtered release tree failed public hygiene scan');
      error.reported = true;
      throw error;
    }

    const parent = args.values.remote ? fetchParent(staging, args.values.remote, cwd, targetRef) : null;
    const tree = git(staging, ['write-tree']).trim();
    const authorName = args.values['author-name'] ?? process.env.SPECODE_RELEASE_AUTHOR_NAME ?? 'specode release';
    const authorEmail = args.values['author-email'] ?? process.env.SPECODE_RELEASE_AUTHOR_EMAIL ?? 'specode-release@users.noreply.github.com';
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
    };
    const commitArgs = ['commit-tree', tree];
    if (parent) commitArgs.push('-p', parent);
    const commit = git(staging, commitArgs, { input: `${args.values.message}\n`, env }).trim();
    git(staging, ['update-ref', 'refs/heads/main', commit]);

    const base = parent ?? ZERO_BASE;
    const rangeScan = scan(staging, ['--range', `${base}..HEAD`]);
    if (rangeScan.status !== 0) {
      relayScanFailure(rangeScan, args.values.json);
      const error = new Error('release commit failed public hygiene scan');
      error.reported = true;
      throw error;
    }

    if (args.values.push) {
      try {
        git(staging, ['push', 'release', `HEAD:refs/heads/${targetRef}`]);
      } catch (error) {
        const e = error;
        throw new Error(String(e.stderr || e.stdout || e.message || 'git push failed').trim());
      }
    }

    renameSync(staging, output);
    const result = { ok: true, commit, output, pushed: Boolean(args.values.push), parent, targetRef };
    if (args.values.json) console.log(JSON.stringify(result, null, 2));
    else console.log(`✓ public release snapshot ${commit} written to ${output}${args.values.push ? ' and pushed' : ''}`);
  } catch (error) {
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
    if (error && typeof error === 'object' && 'reported' in error && error.reported) process.exit(1);
    fail('PUBLIC_EXPORT_FAILED', error instanceof Error ? error.message : String(error), args.values.json);
  }
}

main();
