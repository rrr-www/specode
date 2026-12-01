/**
 * Governance files: the harness's own contract. Pure module.
 */

import { comparePaths } from './types.js';
import type { PosixPath, Violation } from './types.js';
import type { SpecLockViolation } from './spec-lock.js';

// ---------- governance files ----------
//
// `specode.yaml`, the lock manifest, CI code, and CODEOWNERS are the harness's own
// contract: if a diff can edit them freely, every other check is forgeable.
// They cannot be covered by sha256 self-locking (the manifest cannot hash
// itself), so a change to any of them is a violation by itself — the
// `spec-change-approved` acknowledgment is the human gate.

// Legacy names stay protected: a mid-migration repo still answers to them,
// and their edit or deletion is the same kind of contract change.
const GOVERNANCE_FILES = new Set(['specode.yaml', '.specode.lock.json', 'codespec.yaml', '.codespec.lock.json']);
const GITATTRIBUTES = '.gitattributes';
// CI code (workflows, composite actions, a root action) and the code-owner
// rules that decide who must review: editing them changes what runs with the
// repository's secrets and who signs off on every other change.
const CI_DIRS = ['.github/workflows/', '.github/actions/'];
const CI_FILES = new Set(['action.yml', 'action.yaml', 'codeowners', '.github/codeowners', 'docs/codeowners']);

function isCiPath(s: string): boolean {
  return CI_FILES.has(s) || CI_DIRS.some((d) => s.startsWith(d));
}

/**
 * True when a specode-root-relative path is part of the harness contract:
 * specode.yaml, the lock, CI code (`.github/workflows/**`,
 * `.github/actions/**`, a root `action.yml`/`action.yaml`), CODEOWNERS
 * (`CODEOWNERS`, `.github/CODEOWNERS`, `docs/CODEOWNERS`), every
 * `.gitattributes` (it can hide files from the diff), and `extraPaths` (a
 * custom config file name and the config's local preset files). Paths
 * climbing out of the root (`../`) only count for ancestor `.gitattributes`,
 * CI code and CODEOWNERS — the ones that still govern this root.
 *
 * Letter case is ignored on both sides: on a case-insensitive filesystem
 * (macOS, Windows) `Specode.yaml` IS `specode.yaml`. On a case-sensitive one
 * this over-protects a differently-cased sibling file, which is the safe side.
 */
export function isGovernancePath(p: PosixPath, extraPaths: readonly string[] = []): boolean {
  const s = (p as string).toLowerCase();
  if (extraPaths.some((e) => e.toLowerCase() === s)) return true;
  const rest = s.replace(/^(?:\.\.\/)+/, '');
  if (rest !== s) return rest === GITATTRIBUTES || isCiPath(rest);
  return (
    GOVERNANCE_FILES.has(s) ||
    isCiPath(s) ||
    s === GITATTRIBUTES ||
    s.endsWith(`/${GITATTRIBUTES}`)
  );
}

const GOV_WHY =
  'specode.yaml, its preset files, .specode.lock.json, .gitattributes, CI workflows and actions, and CODEOWNERS are the harness contract — a PR that edits, renames or deletes them can silently weaken or forge every other check.';
const GOV_FIX =
  'Re-run with `--allow-spec-change` to acknowledge an intended governance change (CI derives the flag from the `spec-change-approved` label after human review).';

/**
 * Flag diffs that touch governance files. Deterministic: sorted by path.
 * With allowSpecChange the violations are marked acknowledged.
 */
export function checkGovernanceChanges(
  changedPaths: readonly PosixPath[],
  options: { allowSpecChange?: boolean; extraPaths?: readonly string[] } = {},
): SpecLockViolation[] {
  const ack = options.allowSpecChange === true;
  const extra = options.extraPaths ?? [];
  return [...new Set(changedPaths)]
    .filter((p) => isGovernancePath(p, extra))
    .map((path) => ({
      code: 'SPEC_LOCK_VIOLATION' as const,
      kind: 'governance' as const,
      file: path,
      // File-level finding: anchored at the first line of the file.
      line: 1,
      message: `Governance file changed: ${path as string}`,
      why: GOV_WHY,
      fix: GOV_FIX,
      ...(ack ? { acknowledged: true } : {}),
    }))
    .sort((a, b) => comparePaths(a.file as string, b.file as string));
}

/**
 * A lock file that exists but cannot be parsed must fail closed: treating it
 * as "no lock" would let a PR disable Spec Lock by corrupting one byte.
 * Never acknowledged — no label makes an unreadable lock trustworthy.
 */
export function invalidLockViolation(file: PosixPath, reason: string, line?: number): SpecLockViolation {
  return {
    code: 'SPEC_LOCK_VIOLATION',
    kind: 'invalid_lock',
    file,
    line: line ?? 1,
    message: `Spec lock manifest is invalid (${reason})`,
    why: 'An unreadable lock pins nothing: every spec file would go unverified while the check still looks green.',
    fix: `Regenerate ${file as string} with \`specode lock\`.`,
  };
}

/**
 * Governance violations protect the harness itself: a PR can edit its own
 * `mode`/`riskTiers`, so they block regardless of `mode` unless acknowledged.
 */
export function isGovernanceViolation(v: Violation): boolean {
  return 'kind' in v && (v.kind === 'governance' || v.kind === 'invalid_lock');
}
