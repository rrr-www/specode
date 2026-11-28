/**
 * Halt record of the auto-remediation loop: the loop stopped for a commit
 * and violation signature WITHOUT calling the LLM, either because no
 * remaining violation sits on a file it may edit (spec, governance, state
 * files) — `nothing_editable` — or because the `llm.*` caps in specode.yaml
 * refused the call before any request was sent — `budget_exhausted`.
 * It is not an attempt: the circuit breaker never counts it, so it grants
 * and consumes no LLM call. It exists so `specode ci` can tell "the loop
 * has nothing left to try" from "the loop has not run yet" and notify a
 * human instead of withholding the failing card. Pure module.
 */

import { z } from 'zod/v3';

export const HALT_REASONS = ['nothing_editable', 'budget_exhausted'] as const;
export type HaltReason = (typeof HALT_REASONS)[number];

export const remediationHaltSchema = z
  .object({
    /** HEAD the loop ran on (SHA-1 or SHA-256 object id). */
    sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
    /** `violationSignature` of the violations that were left. */
    signature: z.string().min(1),
    // Additive: files written before `budget_exhausted` existed stay valid.
    reason: z.enum(HALT_REASONS),
    at: z.string().min(1),
  })
  .strict();

export type RemediationHalt = z.infer<typeof remediationHaltSchema>;

export interface HaltOptions {
  /** Why the loop stopped (default `nothing_editable`). */
  readonly reason?: HaltReason;
  /**
   * The previous record's commit is HEAD or an ancestor of it (the caller
   * asks git). The workflow commits the state file on top of the commit the
   * loop ran on, so a re-run on that pushed commit must keep the record:
   * rewriting it for the new HEAD would be pushed again, forever.
   */
  readonly previousOnHistory?: boolean;
}

/**
 * The halt to store for `sha` + `signature`: the previous record when it
 * stopped for the same violations and reason on this commit or on one HEAD
 * descends from (a re-run does not rewrite it), else a new one stamped `at`.
 */
export function haltFor(
  previous: RemediationHalt | undefined,
  sha: string,
  signature: string,
  at: string,
  options: HaltOptions = {},
): RemediationHalt {
  const reason = options.reason ?? 'nothing_editable';
  if (
    previous !== undefined &&
    previous.signature === signature &&
    previous.reason === reason &&
    (previous.sha === sha || options.previousOnHistory === true)
  ) {
    return previous;
  }
  return { sha, signature, reason, at };
}

/**
 * True when `halt` describes the violations being checked now. A different
 * signature means the violation set changed since the loop stopped, so the
 * record says nothing about it (the caller also binds it to the commit).
 */
export function haltCoversSignature(halt: RemediationHalt | undefined, currentSignature: string): halt is RemediationHalt {
  return halt !== undefined && halt.signature === currentSignature;
}
