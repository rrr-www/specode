/**
 * Circuit-breaker memory of `specode remediate` (`.specode/remediate.json`)
 * and the violations the loop reports about itself. The state file is only
 * ever read and written as a regular file below the specode root; a
 * present-but-unusable one (corrupt, oversized, symlink) is never reset.
 */

import { join } from 'node:path';
import { parseRemediationState } from '../../domain/remediation.js';
import type { RemediationAttempt, RemediationState } from '../../domain/remediation.js';
import { haltCoversSignature, haltFor } from '../../domain/remediation-halt.js';
import type { HaltReason, RemediationHalt } from '../../domain/remediation-halt.js';
import type { FallbackReason } from '../../adapters/llm-transport.js';
import { isAncestorOfHead } from '../../adapters/git-merge-base.js';
import { readStateFileCompat } from '../../adapters/state-file.js';
import type { Violation } from '../../domain/types.js';
import { toPosixPath } from '../../domain/types.js';
import { saveStateJson } from './state-store.js';

export const REMEDIATE_FILE = join('.specode', 'remediate.json');

export interface LoadedState {
  /** null = file present but unreadable / invalid / not a regular file (fail closed, never reset). */
  readonly state: RemediationState | null;
  /** The file the result was read from — `.specode/` or its codespec-era `.codespec/` twin. */
  readonly path: string;
}

export function loadState(root: string): LoadedState {
  const { path, read: r } = readStateFileCompat(root, REMEDIATE_FILE);
  if (r.kind === 'missing') return { state: { version: 1, attempts: [] }, path };
  return { state: r.kind === 'file' ? parseRemediationState(r.content) : null, path };
}

/** Every write without `halt` drops an earlier halt record: the loop moved on. */
export function writeState(root: string, attempts: readonly RemediationAttempt[], halt?: RemediationHalt): void {
  const state: RemediationState = { version: 1, attempts: [...attempts], ...(halt !== undefined ? { halt } : {}) };
  saveStateJson(root, REMEDIATE_FILE, state);
}

/**
 * True when the recorded halt is about what is being checked now: the same
 * violation signature, on one of `shas` or on a commit HEAD descends from
 * (the workflow commits the state file on top of the commit the loop ran on).
 * A halt from another branch or a rewritten history never applies.
 */
export async function haltApplies(
  cwd: string,
  halt: RemediationHalt | undefined,
  shas: readonly (string | null)[],
  currentSignature: string,
): Promise<boolean> {
  if (!haltCoversSignature(halt, currentSignature)) return false;
  return shas.includes(halt.sha) || (await isAncestorOfHead(cwd, halt.sha));
}

/**
 * Store a halt for HEAD unless the state already says the same: a record of
 * the same signature and reason, on HEAD or on a commit HEAD descends from
 * (the `haltApplies` rule), is kept and the file is left untouched. The
 * workflow pushes a changed state file and the push re-runs the loop, so
 * rewriting the record for every new HEAD would push forever.
 */
export async function recordHalt(
  cwd: string,
  root: string,
  loaded: RemediationState,
  attempts: readonly RemediationAttempt[],
  at: { sha: string; signature: string; reason: HaltReason },
): Promise<void> {
  const onHistory = await haltApplies(cwd, loaded.halt, [at.sha], at.signature);
  const halt = haltFor(loaded.halt, at.sha, at.signature, new Date().toISOString(), { reason: at.reason, previousOnHistory: onHistory });
  if (halt !== loaded.halt || attempts !== loaded.attempts) writeState(root, attempts, halt);
}

const NOT_CALLED: ReadonlySet<FallbackReason> = new Set<FallbackReason>([
  'missing_api_key',
  'provider_mismatch',
  'invalid_config',
  'input_cap_exceeded',
  'run_budget_exceeded',
]);

/**
 * True when the fallback happened before any request left the machine — no
 * attempt was made. Everything else (http_error, timeout, invalid_response,
 * output_truncated) was a real, billed call and consumes an attempt.
 */
export function llmWasNotCalled(reason: FallbackReason): boolean {
  return NOT_CALLED.has(reason);
}

/** A `llm.*` cap in specode.yaml refused the call before it was sent. */
export function llmCapHit(reason: FallbackReason): boolean {
  return reason === 'input_cap_exceeded' || reason === 'run_budget_exceeded';
}

export function stuckViolation(why: string): Violation {
  return {
    code: 'REMEDIATION_STUCK',
    message: 'Auto-remediation stopped and needs a human',
    why,
    fix: 'Fix the remaining violations manually — the loop will not retry this signature.',
  };
}

/** Names the state file actually read, so recovery deletes the corrupt file — not its new-name twin. */
export function invalidStateViolation(path: string): Violation {
  const rel = toPosixPath(path);
  return {
    code: 'REMEDIATION_STUCK',
    file: rel,
    // File-level finding: anchored at the first line of the file.
    line: 1,
    message: 'Remediation state file is present but invalid — refusing to run the loop',
    why: 'The state file is the circuit breaker’s memory; treating a corrupt, oversized or symlinked one as empty would grant fresh LLM attempts (fail open).',
    fix: `Fix the remaining violations manually, then delete ${rel} once a human has reviewed it.`,
  };
}

/** Every remaining violation sits where no edit could be accepted: the LLM is not called at all. */
export const NOTHING_EDITABLE: Violation = {
  code: 'REMEDIATION_STUCK',
  message: 'Auto-remediation cannot fix the remaining violations and needs a human',
  why: 'Every remaining violation is on a file auto-remediation may neither show to the model nor edit (spec, governance, .specode/ state, symlink) or has no file at all — no edit could be accepted, so the LLM was not called and no attempt was consumed.',
  fix: 'Fix the remaining violations manually; for an intended spec change run `specode lock --reason "<why>"`.',
};
