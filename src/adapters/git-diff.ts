/**
 * The pinned `git diff` of the pipeline (see DIFF_ARGS): one fixed-argv
 * invocation whose output user config and attributes cannot change, plus the
 * forced-text variant for named files. Re-exported from git.ts.
 */

import { EMPTY_TREE_SHA, GitError, hasHeadCommit, runGit } from './git.js';

/**
 * Pinned diff invocation. User/repo config and attributes must not change
 * what the scanners see: `--no-textconv` defeats `diff=<driver>` textconv,
 * `--no-ext-diff` defeats diff.external and GIT_EXTERNAL_DIFF, `--no-color`
 * defeats color.ui=always, explicit prefixes defeat
 * diff.noprefix/mnemonicPrefix, `--no-relative` defeats diff.relative, and
 * core.quotepath=false keeps non-ASCII names raw.
 *
 * `--text` is NOT part of it: it would print every binary blob (images,
 * videos, archives) as text, and one large asset would overflow the output
 * cap. Git therefore summarises what it treats as binary in one line, and
 * the files a scanner reads are fetched again as forced text by name
 * (`textPaths`, see `diffArgsFor`), so a `-diff` / `binary` attribute still
 * cannot hide source from the scan.
 */
export const DIFF_ARGS = [
  '-c',
  'core.quotepath=false',
  'diff',
  '-U0',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--no-relative',
  '--src-prefix=a/',
  '--dst-prefix=b/',
] as const;

/** Empty-tree object id of a SHA-256 repository (`git init --object-format=sha256`). */
export const EMPTY_TREE_SHA256 = '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321';

/**
 * The empty tree in this repository's object format. Only needed before the
 * first commit, so the extra `rev-parse` spawn stays off the common path.
 * A git without `--show-object-format` (< 2.25) only has SHA-1.
 */
export async function emptyTreeFor(cwd: string): Promise<string> {
  try {
    const format = (await runGit(cwd, ['rev-parse', '--show-object-format'])).trim();
    return format === 'sha256' ? EMPTY_TREE_SHA256 : EMPTY_TREE_SHA;
  } catch {
    return EMPTY_TREE_SHA;
  }
}

/** Paths per forced-text invocation: keeps the argv far below the OS limit. */
export const TEXT_PATHS_PER_CALL = 200;

/**
 * argv of one pinned diff of `rev`. With `textPaths` (work-tree-top relative,
 * matched literally) only those files are diffed, as text whatever their
 * attributes or content say. `--end-of-options` stops option parsing, so a
 * `rev` starting with `-` is a revision, never a flag (e.g. --output=<file>).
 */
export function diffArgsFor(rev: string, textPaths?: readonly string[]): string[] {
  if (textPaths === undefined) return [...DIFF_ARGS, '--end-of-options', rev];
  return [...DIFF_ARGS, '--text', '--end-of-options', rev, '--', ...textPaths.map((p) => `:(top,literal)${p}`)];
}

/** One pinned diff, or the forced-text diffs of `textPaths` in bounded batches (concatenated). */
export async function runPinnedDiff(cwd: string, rev: string, textPaths?: readonly string[]): Promise<string> {
  if (textPaths === undefined) return runGit(cwd, diffArgsFor(rev));
  let out = '';
  for (let i = 0; i < textPaths.length; i += TEXT_PATHS_PER_CALL) {
    out += await runGit(cwd, diffArgsFor(rev, textPaths.slice(i, i + TEXT_PATHS_PER_CALL)));
  }
  return out;
}

/**
 * Unified diff with zero context lines; paths are relative to the work-tree
 * top regardless of cwd (callers re-root them with the RepoState prefix).
 * - baseRef given  → `git diff -U0 <baseRef>...HEAD` (empty string is an error)
 * - no baseRef     → working tree vs HEAD; when no commits exist, vs the empty
 *   tree of the repository's object format (SHA-1 or SHA-256)
 * Pass `hasHead` when already known to skip the HEAD probe spawn.
 * With `textPaths` only those files are diffed, as forced text (see DIFF_ARGS).
 */
export async function getUnifiedDiff(
  cwd: string,
  baseRef?: string,
  opts: { readonly hasHead?: boolean; readonly textPaths?: readonly string[] } = {},
): Promise<string> {
  if (baseRef !== undefined) {
    if (baseRef.trim() === '') {
      throw new GitError('REF_NOT_FOUND', 'empty base ref: pass a branch, tag or commit to --base', '');
    }
    return runPinnedDiff(cwd, `${baseRef}...HEAD`, opts.textPaths);
  }
  const hasHead = opts.hasHead ?? (await hasHeadCommit(cwd));
  return runPinnedDiff(cwd, hasHead ? 'HEAD' : await emptyTreeFor(cwd), opts.textPaths);
}
