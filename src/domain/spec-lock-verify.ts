/**
 * Spec Lock verification: compare a locked manifest against current
 * spec-file entries and report tampering. Manifest shape and serialization
 * live in spec-lock.ts. Pure module.
 */

import { toPosixPath } from './types.js';
import type { PosixPath, Violation } from './types.js';
import type { SpecFileEntry, SpecLockManifest } from './spec-lock.js';

export type SpecLockViolationKind =
  | 'modified'
  | 'deleted'
  | 'test_count_decreased'
  | 'governance'
  | 'invalid_lock';

export interface SpecLockViolation extends Violation {
  readonly code: 'SPEC_LOCK_VIOLATION';
  readonly kind: SpecLockViolationKind;
  readonly file: PosixPath;
}

export interface SpecLockResult {
  readonly violations: readonly SpecLockViolation[];
  /** Spec files present now but absent from the lock (informational). */
  readonly addedSpecFiles: readonly PosixPath[];
  /** True when violations were explicitly acknowledged (spec-change-approved). */
  readonly acknowledged: boolean;
}

const WHY =
  'Spec files are the contract: silent edits erode the link between code and spec. An intended spec change needs a re-lock (`specode lock --reason "<why>"`) acknowledged with `--allow-spec-change` (CI derives the flag from the `spec-change-approved` label).';

const OR_RELOCK =
  ' — or, for an intended spec change, re-lock with `specode lock --reason "<why>"` and re-run with --allow-spec-change.';

function mkViolation(
  kind: SpecLockViolationKind,
  path: PosixPath,
  message: string,
  fix: string,
  acknowledged: boolean,
): SpecLockViolation {
  return {
    code: 'SPEC_LOCK_VIOLATION',
    kind,
    file: path,
    // File-level finding: anchored at the first line of the file.
    line: 1,
    message,
    why: WHY,
    fix,
    ...(acknowledged ? { acknowledged: true } : {}),
  };
}

/**
 * Compare the locked manifest against current spec-file entries.
 * Added spec files are reported (not violations). With allowSpecChange the
 * violations are returned but marked acknowledged.
 */
export function verifySpecLock(
  manifest: SpecLockManifest,
  current: readonly SpecFileEntry[],
  options: { allowSpecChange?: boolean } = {},
): SpecLockResult {
  const ack = options.allowSpecChange === true;
  const violations: SpecLockViolation[] = [];
  const currentByPath = new Map<string, SpecFileEntry>(current.map((e) => [toPosixPath(e.path) as string, e]));
  const manifestPaths = new Set(Object.keys(manifest.files));

  for (const [pathStr, locked] of Object.entries(manifest.files)) {
    const path = toPosixPath(pathStr);
    const cur = currentByPath.get(pathStr);
    const fixRestore = `Restore ${pathStr} to its locked content${OR_RELOCK}`;
    if (cur === undefined) {
      violations.push(
        mkViolation('deleted', path, `Locked spec file was deleted: ${pathStr}`, fixRestore, ack),
      );
      continue;
    }
    if (cur.sha256 !== locked.sha256) {
      violations.push(
        mkViolation(
          'modified',
          path,
          `Locked spec file changed: ${pathStr} (content hash mismatch)`,
          fixRestore,
          ack,
        ),
      );
    }
    // Same hash = same content: a different count then only reflects how
    // tests are counted (the counter improves between versions), not a
    // removed test, so the counts are compared for changed files only.
    if (
      cur.sha256 !== locked.sha256 &&
      locked.testCount !== undefined &&
      cur.testCount !== undefined &&
      cur.testCount < locked.testCount
    ) {
      violations.push(
        mkViolation(
          'test_count_decreased',
          path,
          `Test count in ${pathStr} dropped ${locked.testCount} → ${cur.testCount}`,
          `Restore the removed or skipped test cases in ${pathStr}${OR_RELOCK}`,
          ack,
        ),
      );
    }
  }
  const addedSpecFiles = current
    .map((e) => toPosixPath(e.path))
    .filter((p) => !manifestPaths.has(p as string))
    .sort();
  return { violations, addedSpecFiles, acknowledged: ack };
}
