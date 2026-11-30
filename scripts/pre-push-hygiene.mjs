#!/usr/bin/env node
/** Run public-hygiene scans for refs supplied by git's pre-push hook. */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ZERO = '0'.repeat(40);
const SCANNER = join(import.meta.dirname, 'check-public-hygiene.mjs');

function isPublicRemote(name, url) {
  if (name === 'release' || name === 'public') return true;
  const markers = (process.env.PUBLIC_HYGIENE_PUBLIC_REMOTES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return markers.some((marker) => `${name}:${url}`.includes(marker));
}

async function scan(args) {
  try {
    const result = await execFileAsync(process.execPath, [SCANNER, ...args], {
      shell: false,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (result.stdout) process.stderr.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    return 0;
  } catch (error) {
    const e = error;
    if (e.stdout) process.stderr.write(e.stdout);
    if (e.stderr) process.stderr.write(e.stderr);
    return typeof e.code === 'number' ? e.code : 1;
  }
}

// Environment for remote queries: the repository's effective git config is
// re-injected minus URL-rewriting rules (url.*.insteadOf / pushInsteadOf) and
// include directives, which env-scoped config cannot resolve anyway — the
// values they expand to are already present in the flattened --list output.
// Credential helpers, http.extraHeader, proxies and everything else pass
// through so remotes that need authentication still answer.
const CONFIG_DROP = /^(?:url\..*\.(?:insteadof|pushinsteadof)|include(?:if\..*)?\.path)$/i;

async function remoteQueryEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^GIT_(?:CONFIG|DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR)/.test(key)) continue;
    env[key] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = devNull;
  // --null emits one NUL-terminated `key\nvalue` record per entry, so values
  // containing newlines (e.g. multi-line credential helpers) stay intact.
  let entries = [];
  try {
    const result = await execFileAsync('git', ['config', '--null', '--list'], {
      cwd: process.cwd(),
      shell: false,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    entries = result.stdout.split('\0').filter(Boolean);
  } catch {
    entries = [];
  }
  const kept = [];
  for (const record of entries) {
    const sep = record.indexOf('\n');
    const key = sep === -1 ? record : record.slice(0, sep);
    if (!CONFIG_DROP.test(key)) kept.push([key, sep === -1 ? 'true' : record.slice(sep + 1)]);
  }
  env.GIT_CONFIG_COUNT = String(kept.length);
  kept.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

// Resolve what the remote actually advertises. Local tracking refs can be
// stale after the push target is switched, so they are never trusted as a
// scan base. Returns null when the remote cannot be queried.
// Git's own rule: a colon before the first slash means an SSH "host:path"
// destination (scheme URLs and scp syntax alike). The lone drive-letter
// exception (C:\ or C:/) is a Windows-only interpretation — on Linux a
// single-letter name like "a:/srv/repo.git" is an SSH host alias, not a
// path. Anything else resolves against the worktree.
function isRemoteSpecifier(target) {
  const colon = target.indexOf(':');
  if (colon === -1) return false;
  if (process.platform === 'win32' && colon === 1 && /[a-z]/i.test(target.charAt(0)) && /[\\/]/.test(target.charAt(2))) return false;
  const slash = target.indexOf('/');
  return slash === -1 || colon < slash;
}

async function listRemote(target) {
  let out;
  // Point GIT_DIR at an empty directory: that stops repository discovery so
  // the worktree's local config (and its URL rewrites) cannot apply, while
  // the process still runs from the worktree so relative paths in connection
  // config — e.g. `core.sshCommand = ssh -i .git/deploy_key` — resolve the
  // same way they do for the real push.
  const query = isRemoteSpecifier(target) ? target : resolve(process.cwd(), target);
  const env = await remoteQueryEnv();
  env.GIT_DIR = mkdtempSync(join(tmpdir(), 'specode-remote-query-'));
  try {
    const result = await execFileAsync('git', ['ls-remote', '--symref', query], {
      cwd: process.cwd(),
      env,
      shell: false,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    out = result.stdout;
  } catch {
    return null;
  }
  const refs = new Map();
  let headSha = null;
  let headTarget = null;
  for (const line of out.split('\n')) {
    const symref = line.match(/^ref: (\S+)\tHEAD$/);
    if (symref) {
      headTarget = symref[1];
      continue;
    }
    const entry = line.match(/^([0-9a-f]{40})\t(\S+)$/);
    if (!entry) continue;
    if (entry[2] === 'HEAD') headSha = entry[1];
    else refs.set(entry[2], entry[1]);
  }
  const defaultTip = (headTarget ? refs.get(headTarget) : null) ?? headSha;
  return { refs, defaultTip };
}

// Git invokes this hook once per push URL and passes the resolved push
// destination as $2, so that URL alone is the scan target. The remote's
// configured URLs are only a fallback for manual invocations.
async function remoteTargets(name, url) {
  if (url) return [url];
  try {
    const result = await execFileAsync('git', ['remote', 'get-url', '--push', '--all', name], {
      shell: false,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const targets = result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
    return [...new Set(targets.length > 0 ? targets : [name])];
  } catch {
    return [name];
  }
}

async function main() {
  const [remoteName = '', remoteUrl = ''] = process.argv.slice(2);
  if (!existsSync(SCANNER)) {
    console.error('PUBLIC_HYGIENE_SCAN_ERROR scripts/check-public-hygiene.mjs is not available in this worktree');
    process.exit(2);
  }
  const targets = await remoteTargets(remoteName, remoteUrl);
  const dev = !isPublicRemote(remoteName, remoteUrl) && !targets.some((t) => isPublicRemote(remoteName, t));
  const mode = dev ? ['--dev'] : [];
  const remotes = [];
  for (const target of targets) remotes.push(await listRemote(target));
  let status = 0;
  for (const line of readFileSync(0, 'utf8').split('\n')) {
    const [localRef, localSha, remoteRef] = line.trim().split(/\s+/);
    if (!localRef || !localSha || localSha === ZERO) continue;
    const isTag = localRef.startsWith('refs/tags/') || remoteRef?.startsWith('refs/tags/');
    if (isTag) {
      if (await scan(['--tag', localSha, ...mode]) !== 0) status = 1;
      continue;
    }
    for (const remote of remotes) {
      // Only refs the remote itself advertises may narrow the scan. For a ref
      // the remote does not have yet, anchor on its real default-branch tip so
      // the scan covers the post-fork history (or everything when unrelated).
      const tip = remote && remoteRef ? remote.refs.get(remoteRef) : undefined;
      const base = tip ?? ZERO;
      const fallback = remote?.defaultTip && remote.defaultTip !== base ? ['--fallback-base', remote.defaultTip] : [];
      if (await scan(['--range', `${base}..${localSha}`, ...fallback, ...mode]) !== 0) status = 1;
    }
  }
  process.exit(status);
}

await main();
