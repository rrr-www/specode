/**
 * Forced-text pass of the diff. The pinned `git diff` runs without `--text`,
 * so git prints one summary line for whatever it treats as binary: a real
 * asset, but also a source file with a `-diff` / `binary` attribute or a NUL
 * byte near its start. The files a scanner reads must never be hidden that
 * way: they are diffed again by name as text and their entries replaced.
 * Every other binary keeps its summary entry (name, status, rename source),
 * so a large asset costs a few bytes of diff output. Pure module.
 */

import { dialectForPath } from './types.js';
import type { ChangedFile, ParsedDiff } from './diff-file.js';

/** True for a file the source scanners read, reported by git as binary. */
function hiddenSource(f: ChangedFile): boolean {
  return f.isBinary && (dialectForPath(f.path) !== null || (f.oldPath !== undefined && dialectForPath(f.oldPath) !== null));
}

/**
 * Work-tree-top relative paths to diff again as text: each hidden source
 * file, with its rename source so the rename is detected again. Sorted, unique.
 */
export function pathsNeedingText(parsed: ParsedDiff): string[] {
  const paths = new Set<string>();
  for (const f of parsed.files) {
    if (!hiddenSource(f)) continue;
    paths.add(f.path);
    if (f.oldPath !== undefined) paths.add(f.oldPath);
  }
  return [...paths].sort();
}

/**
 * `pathsNeedingText` packed into batches of at most `perCall` paths (one git
 * call each) such that a rename's source and destination — and any rename
 * chain or swap sharing a path — land in the SAME batch: git only detects a
 * rename when both sides are in one invocation; split, it reports an add and
 * a delete. A connected group larger than `perCall` (a rename chain that
 * long) is the only thing ever split. Deterministic: sorted paths, groups in
 * order of their first path.
 */
export function textPathBatches(parsed: ParsedDiff, perCall: number): string[][] {
  const groupOf = new Map<string, Set<string>>();
  for (const f of parsed.files) {
    if (!hiddenSource(f)) continue;
    const members = f.oldPath !== undefined ? [f.path as string, f.oldPath as string] : [f.path as string];
    const merged = new Set<string>(members);
    for (const m of members) for (const p of groupOf.get(m) ?? []) merged.add(p);
    for (const p of merged) groupOf.set(p, merged);
  }
  const groups = [...new Set(groupOf.values())].map((g) => [...g].sort()).sort((a, b) => ((a[0] ?? '') < (b[0] ?? '') ? -1 : 1));
  const size = Math.max(1, Math.floor(perCall));
  const batches: string[][] = [];
  let current: string[] = [];
  for (const g of groups) {
    if (current.length > 0 && current.length + g.length > size) {
      batches.push(current);
      current = [];
    }
    for (let i = 0; i < g.length; i += size) {
      const chunk = g.slice(i, i + size);
      if (current.length + chunk.length > size) {
        batches.push(current);
        current = [];
      }
      current.push(...chunk);
    }
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * `parsed` with every hidden source file replaced by its entry in `forced`
 * (the parsed forced-text diff of `pathsNeedingText`). A file `forced` does
 * not list (e.g. a mode-only change) keeps its summary entry; entries of
 * `forced` for other paths are ignored. File order is unchanged.
 */
export function mergeForcedText(parsed: ParsedDiff, forced: ParsedDiff): ParsedDiff {
  const byPath = new Map(forced.files.map((f) => [f.path as string, f]));
  return { files: parsed.files.map((f) => (hiddenSource(f) ? (byPath.get(f.path) ?? f) : f)) };
}
