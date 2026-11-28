/**
 * Changed-file model of a parsed diff and the step that turns the header
 * facts collected for one file block into a `ChangedFile`. Pure module.
 */

import { dialectForPath } from './types.js';
import type { PosixPath } from './types.js';
import { gitPath } from './git-path.js';

export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface AddedLine {
  readonly lineNumber: number;
  readonly content: string;
}

/**
 * Removed lines kept per file (only the Decision Card insights read them):
 * deleting a huge generated file must not hold all of its text in memory.
 */
export const MAX_REMOVED_LINES = 5000;

/**
 * Hunk heading git prints after `@@ … @@` (the nearest preceding line that
 * looks like a definition), with the first old / new line the hunk changes.
 * `-U0` diffs carry no context lines: the heading is the only view of what
 * encloses a change (e.g. an open multi-line `export { … }`).
 */
export interface HunkHeading {
  readonly firstOld?: number;
  readonly firstNew?: number;
  readonly text: string;
}

export interface ChangedFile {
  readonly path: PosixPath;
  readonly oldPath?: PosixPath;
  readonly status: ChangeStatus;
  readonly addedLines: readonly AddedLine[];
  readonly removedLineCount: number;
  /**
   * Removed lines with their OLD-file line numbers (optional: hand-built
   * files in tests and older callers may omit it; treat absent as none).
   */
  readonly removedLines?: readonly AddedLine[];
  /** True when more than MAX_REMOVED_LINES lines were removed and only the first ones were kept. */
  readonly removedLinesTruncated?: boolean;
  /** Non-empty hunk headings, at most MAX_REMOVED_LINES (optional like `removedLines`). */
  readonly hunkHeadings?: readonly HunkHeading[];
  readonly isBinary: boolean;
  readonly hunkCount: number;
}

export interface ParsedDiff {
  readonly files: readonly ChangedFile[];
}

/**
 * Content read as text (`git diff --text`, an untracked file) can be a
 * genuinely binary blob. For a file no scanner understands, NUL-bearing
 * content is dropped and the file marked binary; a scanned source file
 * (TypeScript, JavaScript, Python) keeps every line (a NUL in a comment must
 * not hide the rest of the file from the escape-hatch scan).
 */
export function neutralizeBinaryContent(f: ChangedFile): ChangedFile {
  if (f.isBinary || dialectForPath(f.path) !== null) return f;
  if (!f.addedLines.some((l) => l.content.includes('\0'))) {
    // Removed NUL-bearing content is dropped too, without changing how the file is classified.
    return (f.removedLines ?? []).some((l) => l.content.includes('\0')) ? { ...f, removedLines: [] } : f;
  }
  return { ...f, isBinary: true, addedLines: [], removedLines: [] };
}

export interface MutableFile {
  oldPathRaw: string | null;
  newPathRaw: string | null;
  /** `diff --git` path when both sides agree (certain), else null. */
  gitLineExact: string | null;
  /** `diff --git` b-side guess when the sides differ. */
  gitLinePath: string | null;
  binaryPath: string | null;
  renameFrom: string | null;
  renameTo: string | null;
  copyTo: string | null;
  sawNewFileMode: boolean;
  sawDeletedFileMode: boolean;
  isBinary: boolean;
  addedLines: AddedLine[];
  removedLines: AddedLine[];
  removedLinesTruncated: boolean;
  hunkHeadings: HunkHeading[];
  removedLineCount: number;
  hunkCount: number;
}

export function newMutableFile(): MutableFile {
  return {
    oldPathRaw: null,
    newPathRaw: null,
    gitLineExact: null,
    gitLinePath: null,
    binaryPath: null,
    renameFrom: null,
    renameTo: null,
    copyTo: null,
    sawNewFileMode: false,
    sawDeletedFileMode: false,
    isBinary: false,
    addedLines: [],
    removedLines: [],
    removedLinesTruncated: false,
    hunkHeadings: [],
    removedLineCount: 0,
    hunkCount: 0,
  };
}

export function finalize(f: MutableFile): ChangedFile | null {
  // Header-less blocks: `copy to` and an agreeing git line are exact; the
  // `Binary files` line and a differing git line are best-effort splits.
  // A binary line naming only /dev/null still voids the block.
  const exact = f.binaryPath === '/dev/null' ? null : f.gitLineExact;
  const fallback = f.copyTo ?? exact ?? f.binaryPath ?? f.gitLinePath;
  let status: ChangeStatus;
  let path: string;
  let oldPath: string | undefined;
  if (f.renameFrom !== null || f.renameTo !== null) {
    status = 'renamed';
    path = f.renameTo ?? f.newPathRaw ?? f.renameFrom ?? '';
    oldPath = f.renameFrom ?? f.oldPathRaw ?? undefined;
  } else if (f.sawDeletedFileMode || f.newPathRaw === '/dev/null') {
    status = 'deleted';
    path = f.oldPathRaw ?? fallback ?? '';
  } else if (f.sawNewFileMode || f.oldPathRaw === '/dev/null') {
    status = 'added';
    path = f.newPathRaw ?? fallback ?? '';
  } else {
    status = 'modified';
    path = f.newPathRaw ?? f.oldPathRaw ?? fallback ?? '';
  }
  if (path === '' || path === '/dev/null') return null;
  return neutralizeBinaryContent({
    path: gitPath(path),
    ...(oldPath !== undefined && oldPath !== '' && oldPath !== '/dev/null'
      ? { oldPath: gitPath(oldPath) }
      : {}),
    status,
    addedLines: f.addedLines,
    removedLineCount: f.removedLineCount,
    removedLines: f.removedLines,
    ...(f.removedLinesTruncated ? { removedLinesTruncated: true } : {}),
    ...(f.hunkHeadings.length > 0 ? { hunkHeadings: f.hunkHeadings } : {}),
    isBinary: f.isBinary,
    hunkCount: f.hunkCount,
  });
}
