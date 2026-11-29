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

function main() {
  const [remoteName = '', remoteUrl = ''] = process.argv.slice(2);
  if (!existsSync(SCANNER)) {
    console.error('PUBLIC_HYGIENE_SCAN_ERROR scripts/check-public-hygiene.mjs is not available in this worktree');
    process.exit(2);
  }
  const dev = !isPublicRemote(remoteName, remoteUrl);
  const mode = dev ? ['--dev'] : [];
  let status = 0;
  for (const line of readFileSync(0, 'utf8').split('\n')) {
    const [localRef, localSha, remoteRef, remoteSha] = line.trim().split(/\s+/);
    if (!localRef || !localSha || localSha === ZERO) continue;
    const isTag = localRef.startsWith('refs/tags/') || remoteRef?.startsWith('refs/tags/');
    const args = isTag
      ? ['--tag', localSha, ...mode]
      : ['--range', `${remoteSha || ZERO}..${localSha}`, ...mode];
    if (scan(args) !== 0) status = 1;
  }
  process.exit(status);
}

main();
