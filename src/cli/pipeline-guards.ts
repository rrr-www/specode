/**
 * Pipeline guards: the `--base` sanity check and the Spec Lock result
 * (absent lock → governance only; invalid lock → fail closed).
 */

import { invalidLockViolation, verifySpecLock } from '../domain/spec-lock.js';
import type { SpecFileEntry, SpecLockResult, SpecLockViolation } from '../domain/spec-lock.js';
import { gitPath } from '../domain/diff-parser.js';
import { LOCK_FILE, PipelineError } from './pipeline-io.js';
import type { ManifestState } from './pipeline-io.js';

/** Spec Lock result: absent lock → governance only; invalid lock → fail closed. */
export function specLockFor(
  manifestState: ManifestState,
  current: readonly SpecFileEntry[],
  governance: readonly SpecLockViolation[],
  ack: boolean,
): SpecLockResult | null {
  if (manifestState.status === 'ok') {
    const res = verifySpecLock(manifestState.manifest, current, { allowSpecChange: ack });
    return { ...res, violations: [...res.violations, ...governance] };
  }
  const invalid =
    manifestState.status === 'invalid'
      ? [invalidLockViolation(gitPath(LOCK_FILE), manifestState.reason, manifestState.line)]
      : [];
  if (invalid.length === 0 && governance.length === 0) return null;
  return { violations: [...invalid, ...governance], addedSpecFiles: [], acknowledged: ack };
}

export function assertBaseRef(baseRef: string | undefined): void {
  if (baseRef === undefined || baseRef.trim() !== '') return;
  throw new PipelineError('--base was given an empty value', [
    {
      path: '--base',
      message: 'An empty base ref would silently fall back to the working-tree diff.',
      fix: 'Pass a branch, tag or commit, e.g. `--base origin/main`.',
    },
  ], 'BASE_REF_EMPTY');
}
