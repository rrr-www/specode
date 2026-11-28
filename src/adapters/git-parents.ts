/**
 * Commit-parent lookup for SHA discipline (merge-ref checkouts).
 * Always execFile('git', args, { shell: false }); the rev is a validated
 * CommitSha, never user text.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseCommitSha } from '../domain/sha-discipline.js';
import type { CommitSha } from '../domain/sha-discipline.js';
import { gitEnv } from './git.js';

const execFileAsync = promisify(execFile);
const PARENTS_TIMEOUT_MS = 30_000;

/** Parents of `sha` (empty for a root commit or when git fails or times out). */
export async function getCommitParents(cwd: string, sha: CommitSha): Promise<CommitSha[]> {
  try {
    const { stdout } = await execFileAsync('git', ['log', '-1', '--format=%P', sha], {
      cwd,
      shell: false,
      env: gitEnv(),
      timeout: PARENTS_TIMEOUT_MS,
    });
    return stdout
      .trim()
      .split(/\s+/)
      .map((p) => parseCommitSha(p))
      .filter((p): p is CommitSha => p !== null);
  } catch {
    return [];
  }
}
