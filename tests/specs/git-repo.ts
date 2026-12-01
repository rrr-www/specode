/**
 * Create a throwaway git repository in a fresh tmpdir for spec tests.
 * Commits are unsigned with a fixed identity so the setup is hermetic.
 * The caller tracks the root in its own tmpRoots list for cleanup.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function gitIn(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });
}

export function newGitRepo(prefix: string, tmpRoots: string[]): string {
  const r = mkdtempSync(join(tmpdir(), prefix));
  tmpRoots.push(r);
  gitIn(r, ['init', '-q', '-b', 'main']);
  gitIn(r, ['config', 'user.email', 't@t.dev']);
  gitIn(r, ['config', 'user.name', 't']);
  gitIn(r, ['config', 'commit.gpgsign', 'false']);
  return r;
}
