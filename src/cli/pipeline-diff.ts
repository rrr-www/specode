/**
 * Diff collection for the pipeline: one `rev-parse` (prefix + HEAD), one
 * pinned `git diff`, re-rooted onto the specode root, plus untracked files
 * for local (non-base) checks. Only when git reports a source file as binary
 * is that file diffed a second time, as forced text (domain/diff-text.ts).
 */

import { join } from 'node:path';
import { neutralizeBinaryContent, parseUnifiedDiff } from '../domain/diff-parser.js';
import type { ChangedFile, ParsedDiff } from '../domain/diff-parser.js';
import { scopeDiffToRoot } from '../domain/diff-scope.js';
import { mergeForcedText, textPathBatches } from '../domain/diff-text.js';
import type { CommitSha } from '../domain/sha-discipline.js';
import type { PosixPath } from '../domain/types.js';
import { TEXT_PATHS_PER_CALL, getRepoState, getUnifiedDiff } from '../adapters/git.js';
import { getWorktreeDiffFromBase } from '../adapters/git-merge-base.js';
import { checkBoundaries, matchesBoundaryFrom } from '../domain/boundary.js';
import type { BoundaryViolation, SourceFile } from '../domain/boundary.js';
import type { SpecodeConfig } from '../domain/config.js';
import { countLines, lstatOrNull, readFilePrefix } from '../adapters/fs.js';
import { readRepoFile } from './pipeline-io.js';
import type { RepoListing } from './pipeline-io.js';

export interface CollectedDiff {
  readonly headSha: CommitSha | null;
  /** Changed files inside the specode root (root-relative), untracked included. */
  readonly diff: ParsedDiff;
  /** Every path the real git diff touched (new + old), root-relative. */
  readonly touchedPaths: readonly PosixPath[];
  /**
   * Which side the diff's added-line numbers refer to: `commit` for
   * `base...HEAD` diffs (uncommitted worktree edits are NOT the post-image),
   * `worktree` for local and merge-base-to-worktree diffs.
   */
  readonly postImage: 'worktree' | 'commit';
}

/** Untracked file as an all-added change; null for dirs, gitlinks, outside symlinks. */
async function untrackedChange(root: string, p: PosixPath): Promise<ChangedFile | null> {
  const content = await readRepoFile(root, p);
  if (content === null) return null;
  const parts = content.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return neutralizeBinaryContent({
    path: p,
    status: 'added',
    addedLines: parts.map((line, i) => ({ lineNumber: i + 1, content: line })),
    removedLineCount: 0,
    isBinary: false,
    hunkCount: 0,
  });
}

/**
 * Untracked file as an `added` shell with no lines read, for paths whose
 * content no check consumes (`untrackedContent` below). Still a real file
 * entry — it changed, so file counts and risk see it — but its bytes never
 * reach the scanners. Directories, gitlinks and symlinks keep the guarded
 * read's old outcome (usually null): only a regular file is skipped here.
 * The guarded read used to mark NUL-bearing files binary via
 * neutralizeBinaryContent; a small prefix sniff keeps that flag honest
 * without opening the whole file.
 */
async function untrackedEntry(
  root: string,
  p: PosixPath,
  wantContent: (p: PosixPath) => boolean,
): Promise<ChangedFile | null> {
  if (wantContent(p)) return untrackedChange(root, p);
  const st = await lstatOrNull(join(root, p as string));
  if (st === null || st.isSymbolicLink()) return untrackedChange(root, p);
  if (!st.isFile()) return null;
  const prefix = await readFilePrefix(join(root, p as string), 4096);
  return {
    path: p,
    status: 'added',
    addedLines: [],
    removedLineCount: 0,
    isBinary: prefix?.includes(0) === true,
    hunkCount: 0,
  };
}

/**
 * `untrackedP` is the shared listing (null when git listing failed); it is
 * only scanned for local checks — `git diff HEAD` silently omits untracked
 * files, which would hide brand-new escape hatches. With `worktree` and a
 * base ref the diff runs from the merge base to the working tree (committed
 * + uncommitted) and untracked files are scanned as in a local check.
 * `untrackedContent` (default: read everything) says which untracked paths
 * any check reads the content of; the rest are listed without being opened.
 */
export async function collectDiff(
  root: string,
  baseRef: string | undefined,
  untrackedP: Promise<readonly PosixPath[] | null>,
  opts: { readonly worktree?: boolean; readonly untrackedContent?: (p: PosixPath) => boolean } = {},
): Promise<CollectedDiff> {
  const stateP = getRepoState(root);
  const local = baseRef === undefined || opts.worktree === true;
  const fetchDiff = (textPaths?: readonly string[]): Promise<string> =>
    baseRef === undefined
      ? stateP.then((s) => getUnifiedDiff(root, undefined, { hasHead: s.headSha !== null, ...(textPaths !== undefined ? { textPaths } : {}) }))
      : opts.worktree === true
        ? getWorktreeDiffFromBase(root, baseRef, textPaths)
        : getUnifiedDiff(root, baseRef, textPaths !== undefined ? { textPaths } : {});
  const [state, diffText, untracked] = await Promise.all([stateP, fetchDiff(), untrackedP]);
  let parsed = parseUnifiedDiff(diffText);
  // Source files git reported as binary (attribute, NUL byte): read them as
  // text after all, one call per batch so a rename pair is never split.
  const batches = textPathBatches(parsed, TEXT_PATHS_PER_CALL);
  if (batches.length > 0) {
    let forced = '';
    for (const batch of batches) forced += await fetchDiff(batch);
    parsed = mergeForcedText(parsed, parseUnifiedDiff(forced));
  }
  const scoped = scopeDiffToRoot(parsed, state.prefix);
  const files = [...scoped.diff.files];
  if (local && untracked !== null) {
    const seen = new Set(files.map((f) => f.path as string));
    const extra = await Promise.all(
      untracked
        .filter((p) => !seen.has(p as string))
        .map((p) => untrackedEntry(root, p, opts.untrackedContent ?? (() => true))),
    );
    for (const f of extra) if (f !== null) files.push(f);
  }
  return { headSha: state.headSha, diff: { files }, touchedPaths: scoped.touchedPaths, postImage: local ? 'worktree' : 'commit' };
}

/**
 * Boundary scan. Default: only changed files governed by a `from` glob
 * (fast path). `all: true` scans every governed file in the repo.
 */
export async function collectBoundaryViolations(
  root: string,
  config: SpecodeConfig,
  diff: ParsedDiff,
  all: boolean,
  listing: RepoListing,
): Promise<BoundaryViolation[]> {
  if (config.boundaries.length === 0) return [];
  const paths = all
    ? listing.all.filter((p) => matchesBoundaryFrom(p, config.boundaries))
    : diff.files
        .filter((f) => f.status !== 'deleted' && !f.isBinary && matchesBoundaryFrom(f.path, config.boundaries))
        .map((f) => f.path);
  const files = await Promise.all(
    paths.map(async (p) => {
      const content = await readRepoFile(root, p);
      return content === null ? null : { path: p, content };
    }),
  );
  return checkBoundaries(files.filter((f): f is SourceFile => f !== null), config.boundaries);
}

/** Line counts for the diff's post-image files; `read` defaults to the working tree. */
export async function lineCountsFor(
  root: string,
  diff: ParsedDiff,
  read: (p: PosixPath) => Promise<string | null> = (p) => readRepoFile(root, p),
): Promise<Map<string, number>> {
  const counts = await Promise.all(
    diff.files.map(async (f) => {
      const content = f.status === 'deleted' ? null : await read(f.path);
      return [f.path as string, content === null ? 0 : countLines(content)] as const;
    }),
  );
  return new Map(counts);
}
