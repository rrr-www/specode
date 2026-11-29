#!/usr/bin/env node
/** Export a filtered development commit as a clean public-release snapshot commit. */
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { parseArgs, promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const SCANNER = join(import.meta.dirname, 'check-public-hygiene.mjs');
const ZERO_BASE = '0'.repeat(40);
const EXACT_EXCLUSIONS = new Set(['docs/check.md', 'docs/plan.md', '.devin/config.local.json']);
const SEGMENT_EXCLUSIONS = new Set(['.claude', '.devin', '.yomiyasu', 'node_modules', 'private']);
const GITIGNORE_REQUIRED = ['node_modules', '.claude/', 'private/', '.devin/config.local.json', '.devin/hooks/', '.yomiyasu/'];

function usage() {
  return 'Usage: node scripts/export-public-release.mjs --output <dir> [--cwd <dir>] [--source <ref>] [--message <text>] [--remote <url>] [--push] [--target-ref <name>] [--author-name <name>] [--author-email <email>] [--json]\n';
}

function fail(code, message, json) {
  if (json) console.log(JSON.stringify({ ok: false, code, error: message }, null, 2));
  else console.error(`${code} ${message}`);
  process.exit(1);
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

async function gitBuffer(cwd, args) {
  const result = await execFileAsync('git', args, { cwd, shell: false, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  return result.stdout;
}

function excluded(path) {
  const normalized = path.replaceAll('\\', '/').toLowerCase();
  return EXACT_EXCLUSIONS.has(normalized) || normalized.split('/').some((segment) => SEGMENT_EXCLUSIONS.has(segment));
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

async function exportFiles(cwd, source, staging) {
  const entries = parseTreeEntries(await gitBuffer(cwd, ['ls-tree', '-r', '-z', '--full-tree', source]));
  for (const entry of entries) {
    if (!validRepoPath(entry.path)) throw new Error(`unsafe git path in source tree: ${entry.path}`);
    if (excluded(entry.path)) continue;
    const target = join(staging, entry.path);
    if (entry.type === 'commit') throw new Error(`submodules are not supported in public exports: ${entry.path}`);
    if (entry.mode === '120000') throw new Error(`symlinks are not supported in public exports: ${entry.path}`);
    if (entry.type !== 'blob') continue;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, await gitBuffer(cwd, ['cat-file', 'blob', entry.sha]));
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

async function scan(cwd, args) {
  try {
    const result = await execFileAsync(process.execPath, [SCANNER, ...args, '--cwd', cwd, '--json'], {
      shell: false,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    return { status: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const e = error;
    return { status: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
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

async function remoteBranchTip(staging, refname) {
  const refs = await git(staging, ['ls-remote', 'release', `refs/heads/${refname}`]);
  return refs.split('\n').map((line) => line.split(/\s+/)[0]).filter(Boolean)[0] ?? null;
}

async function remoteDefaultTip(staging) {
  const out = await git(staging, ['ls-remote', '--symref', 'release', 'HEAD']);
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

async function fetchSha(staging, refspec, label) {
  try {
    await git(staging, ['fetch', '--depth=1', 'release', refspec]);
  } catch (error) {
    throw new Error(`failed to fetch release ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return (await git(staging, ['rev-parse', '--verify', 'FETCH_HEAD'])).trim();
}

async function fetchParent(staging, remote, cwd, targetRef) {
  await git(staging, ['remote', 'add', 'release', remoteSpecifier(remote, cwd)]);
  try {
    if (targetRef) {
      const sha = await remoteBranchTip(staging, targetRef);
      if (sha) return await fetchSha(staging, `refs/heads/${targetRef}`, targetRef);
      if (targetRef === 'main') {
        throw new Error('--target-ref must name an existing release branch; use a release PR branch instead of pushing main directly');
      }
    }
    const base = await remoteDefaultTip(staging);
    if (base) return await fetchSha(staging, base.refname ? `refs/heads/${base.refname}` : 'HEAD', base.refname ?? 'HEAD');
    const mainSha = await remoteBranchTip(staging, 'main');
    return mainSha ? await fetchSha(staging, 'refs/heads/main', 'main') : null;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('--target-ref')) throw error;
    throw new Error(`failed to query release remote: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main() {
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
        'target-ref': { type: 'string' },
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
  if (args.values.push && !args.values['target-ref']) fail('PUBLIC_EXPORT_USAGE', '--push requires an explicit --target-ref <release-pr-branch>', args.values.json);
  const targetRef = args.values['target-ref'] ?? null;
  if (targetRef && !validTargetRef(targetRef)) fail('PUBLIC_EXPORT_USAGE', '--target-ref must be a git branch name without .. or trailing /', args.values.json);

  const cwd = resolve(args.values.cwd);
  const output = resolve(args.values.output);
  if (existsSync(output)) fail('PUBLIC_EXPORT_OUTPUT_EXISTS', `output path already exists: ${output}. Fix: choose an unused --output path inside a writable directory.`, args.values.json);
  let staging;
  try {
    mkdirSync(dirname(output), { recursive: true });
    staging = mkdtempSync(join(dirname(output), '.specode-public-export-'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail('PUBLIC_EXPORT_FAILED', `${message}. Fix: choose an unused --output path inside a writable directory.`, args.values.json);
  }

  try {
    await exportFiles(cwd, args.values.source, staging);
    ensureGitignore(staging);
    await git(staging, ['init', '-q', '-b', 'main']);
    await git(staging, ['add', '-f', '-A']);

    const treeScan = await scan(staging, ['--tree']);
    if (treeScan.status !== 0) {
      relayScanFailure(treeScan, args.values.json);
      const error = new Error('filtered release tree failed public hygiene scan');
      error.reported = true;
      throw error;
    }

    const parent = args.values.remote ? await fetchParent(staging, args.values.remote, cwd, targetRef) : null;
    const tree = (await git(staging, ['write-tree'])).trim();
    const authorName = args.values['author-name'] ?? process.env.SPECODE_RELEASE_AUTHOR_NAME ?? 'specode release';
    const authorEmail = args.values['author-email'] ?? process.env.SPECODE_RELEASE_AUTHOR_EMAIL ?? 'specode-release@users.noreply.github.com';
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
    };
    const commitArgs = ['commit-tree', tree, '-m', args.values.message];
    if (parent) commitArgs.push('-p', parent);
    const commit = (await git(staging, commitArgs, { env })).trim();
    await git(staging, ['update-ref', 'refs/heads/main', commit]);

    const base = parent ?? ZERO_BASE;
    const rangeScan = await scan(staging, ['--range', `${base}..HEAD`]);
    if (rangeScan.status !== 0) {
      relayScanFailure(rangeScan, args.values.json);
      const error = new Error('release commit failed public hygiene scan');
      error.reported = true;
      throw error;
    }

    if (args.values.push) {
      try {
        await git(staging, ['push', 'release', `HEAD:refs/heads/${targetRef}`]);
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

await main();
