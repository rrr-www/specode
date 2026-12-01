/**
 * Auto-remediation domain: attempt bookkeeping with a hard circuit breaker
 * (cap + identical-signature detection), spec-path scope filtering for LLM
 * edits, and atomic exact-match patch application. Pure module — no I/O.
 */

import { z } from 'zod/v3';
import { toPosixPath } from './types.js';
import type { PosixPath, Violation } from './types.js';
import { isGovernancePath } from './spec-lock.js';
import { remediationHaltSchema } from './remediation-halt.js';

export { auditFileSchema, auditFindingSchema, parseAuditFile } from './audit.js';
export type { AuditFile, AuditFinding } from './audit.js';

export const remediationAttemptSchema = z
  .object({
    // SHA-1 (40) or SHA-256 (64) object ids, as in sha-discipline's parseCommitSha.
    sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
    signature: z.string().min(1),
    // `rejected`: protected path in the patch, nothing applied. `not_applied`: no edit matched.
    outcome: z.enum(['applied', 'no_fix', 'stuck', 'rejected', 'not_applied']),
    at: z.string().min(1),
  })
  .strict();

export type RemediationAttempt = z.infer<typeof remediationAttemptSchema>;

/** Bound on persisted attempts; appendAttempt keeps the newest ones. */
export const MAX_STATE_ATTEMPTS = 50;

export const remediationStateSchema = z
  .object({
    version: z.literal(1),
    attempts: z.array(remediationAttemptSchema).max(MAX_STATE_ATTEMPTS),
    halt: remediationHaltSchema.optional(),
  })
  .strict();

export type RemediationState = z.infer<typeof remediationStateSchema>;

export const EMPTY_STATE: RemediationState = { version: 1, attempts: [] };

/** Parse `.specode/remediate.json`; null on malformed input. */
export function parseRemediationState(text: string): RemediationState | null {
  try {
    const res = remediationStateSchema.safeParse(JSON.parse(text));
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

/** Append without unbounded growth: a repeated `stuck` is not re-appended; the newest MAX_STATE_ATTEMPTS stay. */
export function appendAttempt(
  attempts: readonly RemediationAttempt[],
  next: RemediationAttempt,
): readonly RemediationAttempt[] {
  const last = attempts[attempts.length - 1];
  if (next.outcome === 'stuck' && last?.outcome === 'stuck') return attempts;
  return [...attempts, next].slice(-MAX_STATE_ATTEMPTS);
}

/** Collapse whitespace and line references so pure line shifts compare equal. */
function normalizeText(s: string): string {
  return s
    .replace(/\blines?\s+\d+/gi, 'line #')
    .replace(/:\d+(?::\d+)?\b/g, ':#')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Two independent 32-bit FNV-1a passes → 16 hex chars. Deterministic, pure. */
function hash64(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 13);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return `${hex(a)}${hex(b)}`;
}

/**
 * Deterministic, order-independent fingerprint of the violation set. Keyed on
 * code + file + normalised message + normalised snippet (NOT the line), with
 * multiplicity, so a fixer that only shifts lines cannot reset the breaker
 * while distinct errors at the same location stay distinct.
 */
export function violationSignature(violations: readonly Violation[]): string {
  const keys = violations
    .map((v) => [v.code, v.file ?? '', normalizeText(v.message), normalizeText(v.snippet ?? '')].join('\u0000'))
    .sort();
  return `v2:${keys.length}:${hash64(keys.join('\u0001'))}`;
}

export type RemediationDecision = 'fix' | 'stuck';

/**
 * Circuit breaker: `stuck` when the attempt cap is reached, or when the
 * previous attempt already saw this exact signature (the same error twice in
 * a row — escalate to a human instead of paying for another LLM call).
 */
export function decideNext(
  attempts: readonly RemediationAttempt[],
  currentSignature: string,
  maxAttempts: number,
): RemediationDecision {
  if (attempts.length >= maxAttempts) return 'stuck';
  const last = attempts[attempts.length - 1];
  if (last !== undefined && last.signature === currentSignature) return 'stuck';
  return 'fix';
}

export interface TextEdit {
  readonly file: string;
  readonly find: string;
  readonly replace: string;
}

/**
 * Normalize an LLM-proposed edit path; null when unsafe (absolute, `..`, or
 * inside `.git`). Runs BEFORE scope checks so `a/../specode.yaml` cannot slip past them.
 */
function normalizeEditPath(file: string): PosixPath | null {
  const p = toPosixPath(file) as string;
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return null;
  const segs = p.split('/').filter((s) => s !== '' && s !== '.');
  if (segs.length === 0 || segs.some((s) => s === '..' || s.toLowerCase() === '.git')) return null;
  return toPosixPath(segs.join('/'));
}

/**
 * Comparison form of a path: lower-cased, with trailing whitespace and dots
 * stripped per segment. Case-insensitive filesystems treat `SPECODE.YAML` as
 * `specode.yaml`, and some also drop trailing spaces/dots, so
 * `.specode.lock.json ` must not slip past as a different file.
 */
function comparisonForm(p: string): string {
  const segs = p.toLowerCase().split('/');
  return segs.map((seg) => seg.replace(/[\s.]+$/, '') || seg).join('/');
}

/**
 * Paths auto-remediation may never touch, matched on their comparison form:
 * the governance files (plus `extraPaths`: a custom config file name and the
 * config's local presets), every `.gitattributes` (it can disable
 * diffs/filters), and specode's own `.specode/` state (it holds the
 * circuit-breaker memory).
 */
export function isProtectedRemediationPath(p: PosixPath, extraPaths: readonly string[] = []): boolean {
  const form = comparisonForm(p as string);
  return (
    isGovernancePath(toPosixPath(form), extraPaths.map(comparisonForm)) ||
    form === '.gitattributes' ||
    form.endsWith('/.gitattributes') ||
    form === '.specode' ||
    form.startsWith('.specode/')
  );
}

/** Spec or protected path (any case/trailing-space alias): never shown to the LLM, never edited. */
export function isFrozenForRemediation(
  p: PosixPath,
  isSpec: (p: PosixPath) => boolean,
  extraPaths: readonly string[] = [],
): boolean {
  const aliases = [(p as string).toLowerCase(), comparisonForm(p as string)];
  return isSpec(p) || aliases.some((a) => isSpec(toPosixPath(a))) || isProtectedRemediationPath(p, extraPaths);
}

export interface FilterEditsOptions {
  /** Repo-relative paths the LLM was shown — edits may only touch these. */
  readonly allowedPaths?: ReadonlySet<string>;
  /** Root-relative governance files beyond the defaults (custom config name, presets). */
  readonly governancePaths?: readonly string[];
}

/** Split edits by scope. ANY rejection must reject the whole patch (apply nothing) — see cmdRemediate. */
export function filterRemediableEdits(
  edits: readonly TextEdit[],
  isSpec: (p: PosixPath) => boolean,
  options: FilterEditsOptions = {},
): { readonly allowed: readonly TextEdit[]; readonly rejected: readonly Violation[] } {
  const allowed: TextEdit[] = [];
  const rejected: Violation[] = [];
  const reject = (p: PosixPath, message: string, why: string, fix: string) =>
    // File-level finding: anchored at the first line of the file.
    rejected.push({ code: 'REMEDIATION_SCOPE_VIOLATION', file: p, line: 1, message, why, fix });
  for (const e of edits) {
    const p = normalizeEditPath(e.file);
    if (p === null) {
      reject(
        toPosixPath(e.file),
        `Remediation edit path escapes the repository: ${e.file}`,
        'Edit paths are confined to files inside the repo — traversal, absolute, and .git paths indicate a poisoned response.',
        'Do not apply this edit; investigate why the model proposed an out-of-repo path.',
      );
      continue;
    }
    if (isFrozenForRemediation(p, isSpec, options.governancePaths)) {
      reject(
        p,
        `Remediation edit targets protected file ${e.file}`,
        'Spec files, the spec lock, config and its presets, CI workflows, .gitattributes, and .specode/ state are the contract — auto-remediation may never rewrite them, so the whole patch is rejected.',
        'Fix the spec change manually, then run `specode lock --reason "<why>"`.',
      );
      continue;
    }
    if (options.allowedPaths !== undefined && !options.allowedPaths.has(p as string)) {
      reject(
        p,
        `Remediation edit targets ${e.file}, which had no violation in scope`,
        'The model may only edit files it was shown — anything else is out of contract or hallucinated.',
        'Do not apply this edit; re-run `specode remediate` or fix the file manually.',
      );
      continue;
    }
    allowed.push({ ...e, file: p as string });
  }
  return { allowed, rejected };
}

/**
 * Apply exact-match edits sequentially. An edit applies only when `find`
 * occurs exactly once — absent or ambiguous anchors (overlapping occurrences
 * included: `aa` in `aaa`) are skipped, never guessed at.
 */
export function applyTextEdits(
  content: string,
  edits: readonly TextEdit[],
): { readonly content: string; readonly applied: number; readonly skipped: number } {
  let out = content;
  let applied = 0;
  let skipped = 0;
  for (const e of edits) {
    const first = out.indexOf(e.find);
    if (first < 0 || out.indexOf(e.find, first + 1) >= 0) {
      skipped++;
      continue;
    }
    out = `${out.slice(0, first)}${e.replace}${out.slice(first + e.find.length)}`;
    applied++;
  }
  return { content: out, applied, skipped };
}
