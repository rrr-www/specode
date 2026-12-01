/**
 * Duplicate-added-block detection for the slop scan: normalized code lines
 * (masked, whitespace-collapsed) are pooled across the diff; any window of
 * WINDOW consecutive lines that appears twice is reported once per extra
 * occurrence. Pure module.
 */

import type { PosixPath } from './types.js';
import { comparePaths } from './types.js';

/** Lines a block must span to count as a duplicate. */
export const DUP_WINDOW = 6;

/** One maximal run of consecutive normalized code lines from one file. */
export interface DupRun {
  readonly file: PosixPath;
  readonly firstLine: number;
  readonly lines: readonly string[];
}

export interface DupHit {
  readonly file: PosixPath;
  readonly line: number;
  /** Total occurrences of the block across the diff (first + copies). */
  readonly count: number;
}

interface Pos {
  readonly file: PosixPath;
  readonly line: number;
}

/**
 * The first occurrence is treated as the original; every later position
 * reports, unless an already-reported range covers its start line in the
 * same file (an overlapping window of the same copy).
 */
export function findDuplicates(runs: readonly DupRun[]): DupHit[] {
  const byKey = new Map<string, Pos[]>();
  for (const run of runs) {
    for (let i = 0; i + DUP_WINDOW <= run.lines.length; i += 1) {
      const key = run.lines.slice(i, i + DUP_WINDOW).join('\n');
      const pos: Pos = { file: run.file, line: run.firstLine + i };
      const list = byKey.get(key);
      if (list === undefined) byKey.set(key, [pos]);
      else list.push(pos);
    }
  }
  const covered = new Map<string, { start: number; end: number }[]>();
  const out: DupHit[] = [];
  for (const positions of byKey.values()) {
    if (positions.length < 2) continue;
    for (const pos of positions.slice(1)) {
      const ranges = covered.get(pos.file) ?? [];
      if (ranges.some((r) => pos.line >= r.start && pos.line < r.end)) continue;
      ranges.push({ start: pos.line, end: pos.line + DUP_WINDOW });
      covered.set(pos.file, ranges);
      out.push({ file: pos.file, line: pos.line, count: positions.length });
    }
  }
  return out.sort((a, b) => comparePaths(a.file, b.file) || a.line - b.line);
}
