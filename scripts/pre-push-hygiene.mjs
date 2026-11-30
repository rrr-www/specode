#!/usr/bin/env node
/** Run public-hygiene scans for refs supplied by git's pre-push hook. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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

function scan(args) {
  try {
    const result = execFileSync(process.execPath, [SCANNER, ...args], {
      shell: false,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (result) process.stderr.write(result);
    return 0;
  } catch (error) {
    const e = error;
    if (e.stdout) process.stderr.write(e.stdout);
    if (e.stderr) process.stderr.write(e.stderr);
    return e.status ?? 1;
  }
}

// Resolve every URL this push can publish to. A remote can carry several
// pushurl entries and git only hands the first one to the hook as $2, so
// each configured push target must be inspected directly.
function remoteTargets(name, url) {
  try {
    const out = execFileSync('git', ['remote', 'get-url', '--push', '--all', name], {
      shell: false,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    const targets = out.split('\n').map((line) => line.trim()).filter(Boolean);
    return [...new Set(targets.length > 0 ? targets : [url || name])];
  } catch {
    return [url || name];
  }
}

// Resolve what the remote actually advertises. Local tracking refs can be
// stale after the push target is switched, so they are never trusted as a
// scan base. Returns null when the remote cannot be queried.
function listRemote(target) {
  let out;
  try {
    out = execFileSync('git', ['ls-remote', '--symref', target], {
      shell: false,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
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

function main() {
  const [remoteName = '', remoteUrl = ''] = process.argv.slice(2);
  if (!existsSync(SCANNER)) {
    console.error('PUBLIC_HYGIENE_SCAN_ERROR scripts/check-public-hygiene.mjs is not available in this worktree');
    process.exit(2);
  }
  const targets = remoteTargets(remoteName, remoteUrl);
  const dev = !isPublicRemote(remoteName, remoteUrl) && !targets.some((t) => isPublicRemote(remoteName, t));
  const mode = dev ? ['--dev'] : [];
  const remotes = targets.map(listRemote);
  let status = 0;
  for (const line of readFileSync(0, 'utf8').split('\n')) {
    const [localRef, localSha, remoteRef] = line.trim().split(/\s+/);
    if (!localRef || !localSha || localSha === ZERO) continue;
    const isTag = localRef.startsWith('refs/tags/') || remoteRef?.startsWith('refs/tags/');
    if (isTag) {
      if (scan(['--tag', localSha, ...mode]) !== 0) status = 1;
      continue;
    }
    for (const remote of remotes) {
      // Only refs the remote itself advertises may narrow the scan. For a ref
      // the remote does not have yet, anchor on its real default-branch tip so
      // the scan covers the post-fork history (or everything when unrelated).
      const tip = remote && remoteRef ? remote.refs.get(remoteRef) : undefined;
      const base = tip ?? ZERO;
      const fallback = remote?.defaultTip && remote.defaultTip !== base ? ['--fallback-base', remote.defaultTip] : [];
      if (scan(['--range', `${base}..${localSha}`, ...fallback, ...mode]) !== 0) status = 1;
    }
  }
  process.exit(status);
}

main();
