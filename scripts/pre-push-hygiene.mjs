#!/usr/bin/env node
/** Run public-hygiene scans for refs supplied by git's pre-push hook. */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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

// Resolve what the remote actually advertises. Local tracking refs can be
// stale after the push target is switched, so they are never trusted as a
// scan base. Returns null when the remote cannot be queried.
async function listRemote(target) {
  let out;
  try {
    const result = await execFileAsync('git', ['ls-remote', '--symref', target], {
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

async function mergeBase(a, b) {
  try {
    const result = await execFileAsync('git', ['merge-base', a, b], {
      shell: false,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

async function remoteTargets(name, url) {
  try {
    const result = await execFileAsync('git', ['remote', 'get-url', '--push', '--all', name], {
      shell: false,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const targets = result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
    return [...new Set(targets.length > 0 ? targets : [url || name])];
  } catch {
    return [url || name];
  }
}

async function main() {
  const [remoteName = '', remoteUrl = ''] = process.argv.slice(2);
  if (!existsSync(SCANNER)) {
    console.error('PUBLIC_HYGIENE_SCAN_ERROR scripts/check-public-hygiene.mjs is not available in this worktree');
    process.exit(2);
  }
  const targets = await remoteTargets(remoteName, remoteUrl);
  // Git hands the hook the first push URL only; a second pushurl can still
  // publish this push, so any public target forces strict mode.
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
      // Only refs the remote itself advertises may narrow the scan. The
      // baseline is the merge-base with the advertised default tip: commits
      // already on the remote's default branch are public content, so a merge
      // of `main` into a pushed branch must not re-scan them — the range is
      // then exactly what this push publishes beyond the default tip. For a
      // ref the remote does not have yet this is the same post-fork anchor
      // the fallback used; with no default tip (or no common ancestor) the
      // ref tip and then the full-history scan still apply.
      const tip = remote && remoteRef ? remote.refs.get(remoteRef) : undefined;
      const baseline = remote?.defaultTip
        ? (await mergeBase(remote.defaultTip, localSha)) ?? tip
        : tip;
      const base = baseline ?? ZERO;
      const fallback = remote?.defaultTip && remote.defaultTip !== base ? ['--fallback-base', remote.defaultTip] : [];
      if (await scan(['--range', `${base}..${localSha}`, ...fallback, ...mode]) !== 0) status = 1;
    }
  }
  process.exit(status);
}

await main();
