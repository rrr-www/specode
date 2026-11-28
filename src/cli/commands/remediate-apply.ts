/**
 * All-or-nothing application of remediation edits. Every file's new content
 * is computed first (exact, unique anchors only — see applyTextEdits) and
 * every target is checked for writability before the first write; if a write
 * still fails midway, the files already written get their original content
 * back. A half-applied patch would change the violation signature while the
 * failing run keeps being retried.
 */

import { accessSync, constants, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { applyTextEdits } from '../../domain/remediation.js';
import type { TextEdit } from '../../domain/remediation.js';
import { readRepoFileNoFollow, writeRepoFileNoFollow } from '../../adapters/repo-file.js';

export type ApplyResult =
  | { readonly ok: true; readonly applied: number }
  /** Nothing is left changed. `file` is the root-relative path that could not be written. */
  | { readonly ok: false; readonly file: string; readonly reason: string };

/** Overwrite an existing regular repo file; false when it is refused (symlink, outside the root). */
export type RepoFileWriter = (root: string, rel: string, content: string) => boolean;

interface Planned {
  readonly file: string;
  readonly original: string;
  readonly next: string;
  readonly applied: number;
}

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function unwritable(root: string, file: string): string | null {
  try {
    accessSync(join(realpathSync(root), file), constants.W_OK);
    return null;
  } catch (e) {
    return reasonOf(e);
  }
}

export function applyEditsAtomically(
  root: string,
  edits: readonly TextEdit[],
  write: RepoFileWriter = writeRepoFileNoFollow,
): ApplyResult {
  const byFile = new Map<string, TextEdit[]>();
  for (const e of edits) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);

  // 1. Plan in memory. Unreadable / symlinked files and missed anchors are skipped, never guessed at.
  const plan: Planned[] = [];
  for (const [file, fileEdits] of byFile) {
    const original = readRepoFileNoFollow(root, file);
    if (original === null) continue;
    const r = applyTextEdits(original, fileEdits);
    if (r.applied > 0) plan.push({ file, original, next: r.content, applied: r.applied });
  }

  // 2. Every target must be writable before anything is written.
  for (const p of plan) {
    const why = unwritable(root, p.file);
    if (why !== null) return { ok: false, file: p.file, reason: why };
  }

  // 3. Write; on a failure put the already-written files back.
  const done: Planned[] = [];
  for (const p of plan) {
    let failure: string | null = null;
    try {
      if (!write(root, p.file, p.next)) failure = 'the file is no longer a regular file inside the repository';
    } catch (e) {
      failure = reasonOf(e);
    }
    if (failure === null) {
      done.push(p);
      continue;
    }
    // The failed file itself may be half-written: restore it too.
    const unrestored = [...done, p].flatMap((d) => {
      try {
        return write(root, d.file, d.original) || d === p ? [] : [d.file];
      } catch {
        return d === p ? [] : [d.file];
      }
    });
    const tail = unrestored.length > 0 ? `; could not restore ${unrestored.join(', ')}` : '';
    return { ok: false, file: p.file, reason: `${failure}${tail}` };
  }
  return { ok: true, applied: plan.reduce((n, p) => n + p.applied, 0) };
}
