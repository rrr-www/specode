/**
 * Diff scoping: `git diff` prints repo-top-relative paths, while the
 * specode root (the directory holding specode.yaml) may be a subdirectory.
 * Re-roots every path onto the specode root so spec globs, risk tiers, the
 * lock file and governance rules all see one coordinate system.
 * Pure module.
 */

import type { PosixPath } from './types.js';
import { gitPath } from './diff-parser.js';
import type { ChangedFile, ParsedDiff } from './diff-parser.js';

function segments(p: string): string[] {
  return p.split('/').filter((s) => s !== '');
}

/**
 * Path of a repo-top-relative `repoPath` as seen from the specode root at
 * `prefix` (git's `--show-prefix`, e.g. `packages/p/`). Paths outside the
 * root climb with `../`.
 */
export function relativeToRoot(repoPath: string, prefix: string): string {
  const pre = segments(prefix);
  if (pre.length === 0) return repoPath;
  const parts = repoPath.split('/');
  let common = 0;
  while (common < pre.length && common < parts.length - 1 && parts[common] === pre[common]) common += 1;
  return [...Array<string>(pre.length - common).fill('..'), ...parts.slice(common)].join('/');
}

function isInside(p: string): boolean {
  return !p.startsWith('../');
}

export interface ScopedDiff {
  /** Files inside the specode root, with root-relative paths (scanned). */
  readonly diff: ParsedDiff;
  /** Every new and old path the diff touched, root-relative (`../` = outside). */
  readonly touchedPaths: readonly PosixPath[];
}

export function scopeDiffToRoot(parsed: ParsedDiff, prefix: string): ScopedDiff {
  const files: ChangedFile[] = [];
  const touched: string[] = [];
  for (const f of parsed.files) {
    const path = relativeToRoot(f.path, prefix);
    const oldPath = f.oldPath === undefined ? undefined : relativeToRoot(f.oldPath, prefix);
    touched.push(path);
    if (oldPath !== undefined) touched.push(oldPath);
    if (isInside(path)) {
      files.push({ ...f, path: gitPath(path), ...(oldPath !== undefined ? { oldPath: gitPath(oldPath) } : {}) });
    } else if (oldPath !== undefined && isInside(oldPath)) {
      // Moved out of the root: from the root's point of view it is deleted.
      files.push({
        path: gitPath(oldPath),
        status: 'deleted',
        addedLines: [],
        removedLineCount: f.removedLineCount,
        isBinary: f.isBinary,
        hunkCount: f.hunkCount,
      });
    }
  }
  return { diff: { files }, touchedPaths: touched.map(gitPath) };
}
