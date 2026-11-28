/**
 * Working-tree diff against the merge base of a base ref and HEAD: what
 * `git diff <base>...HEAD` shows, plus staged and unstaged changes. Used by
 * `specode remediate --base`, whose re-check must see the edits it applied
 * to the working tree. Two fixed-argv spawns (merge-base, then the pinned
 * diff) so it does not depend on `git diff --merge-base` (git ≥ 2.30).
 */

import { GitError, runGit, runPinnedDiff } from './git.js';

/** Merge base of `baseRef` and HEAD. REF_NOT_FOUND for an unknown ref; GIT_FAILED when unrelated. */
export async function getMergeBase(cwd: string, baseRef: string): Promise<string> {
  if (baseRef.trim() === '') {
    throw new GitError('REF_NOT_FOUND', 'empty base ref: pass a branch, tag or commit to --base', '');
  }
  let out: string;
  try {
    // `--end-of-options`: a ref starting with `-` is a revision, never a flag.
    out = await runGit(cwd, ['merge-base', '--end-of-options', baseRef, 'HEAD']);
  } catch (e) {
    if (!(e instanceof GitError) || e.code !== 'GIT_FAILED') throw e;
    if (/not a valid object name/i.test(e.stderr)) throw new GitError('REF_NOT_FOUND', e.message, e.stderr);
    // Exit 1 with no output: the histories share no commit (or the clone is shallow).
    if (e.stderr.trim() === '') {
      throw new GitError('GIT_FAILED', `git merge-base failed: no merge base between ${baseRef} and HEAD`, '');
    }
    throw e;
  }
  const sha = out.trim().split('\n')[0] ?? '';
  if (!/^[0-9a-f]{40,64}$/.test(sha)) {
    throw new GitError('GIT_FAILED', `git merge-base failed: unexpected output for ${baseRef}`, out);
  }
  return sha;
}

/**
 * Pinned `git diff -U0 <merge-base>`: merge base → working tree; paths relative to the work-tree top.
 * With `textPaths` only those files are diffed, as forced text.
 */
export async function getWorktreeDiffFromBase(cwd: string, baseRef: string, textPaths?: readonly string[]): Promise<string> {
  const mergeBase = await getMergeBase(cwd, baseRef);
  return runPinnedDiff(cwd, mergeBase, textPaths);
}

/** True when commit `sha` is HEAD or an ancestor of it; false when it is not, is unknown, or git fails. */
export async function isAncestorOfHead(cwd: string, sha: string): Promise<boolean> {
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return false;
  try {
    await runGit(cwd, ['merge-base', '--is-ancestor', sha, 'HEAD']);
    return true;
  } catch {
    return false;
  }
}
