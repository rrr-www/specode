/**
 * Source snapshots for `specode mutate`: exact bytes + strict UTF-8 text of
 * each file a picked mutant touches, and the check that the baseline run did
 * not rewrite them before mutants are applied in place.
 */

import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Mutant } from '../../domain/mutation.js';
import type { SourceSnapshot } from './mutate-exec.js';

// ignoreBOM: keep a leading BOM in the text, so a mutated file is written back with it.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Exact bytes + strict UTF-8 text; null for symlinks, unreadable or non-UTF-8 files. */
export function snapshot(abs: string): SourceSnapshot | null {
  try {
    // Never write through symlinks — mutants are applied in-place, so a
    // symlinked target would clobber a file outside the worktree.
    if (lstatSync(abs).isSymbolicLink()) return null;
    const bytes = readFileSync(abs);
    return { bytes, text: UTF8.decode(bytes) };
  } catch {
    // Non-UTF-8 content cannot round-trip through a string mutant: skip it.
    return null;
  }
}

/**
 * First source a picked mutant will be applied to whose bytes on disk are no
 * longer the snapshot (missing counts as changed). Files without a picked
 * mutant are never written or restored, so the suite may rewrite them.
 */
export function firstChangedSource(
  root: string,
  sources: ReadonlyMap<string, SourceSnapshot>,
  picked: readonly Mutant[],
): string | undefined {
  const mutated = new Set(picked.map((m) => m.file as string));
  for (const [path, snap] of sources) {
    if (!mutated.has(path)) continue;
    let now: Buffer | null;
    try {
      now = readFileSync(join(root, path));
    } catch {
      now = null;
    }
    if (now === null || !now.equals(snap.bytes)) return path;
  }
  return undefined;
}
