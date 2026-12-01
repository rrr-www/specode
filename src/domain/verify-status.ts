/**
 * The `specode/verify` commit status (SHA discipline on GitHub): what
 * `specode ci` reports on the PR head commit. `success` only when the gate
 * passes (exit code 0) for a commit certified against that head; anything
 * else is `failure`. Pure module.
 */

import type { CardVerdict } from './decision-card.js';
import { LEGACY_VERIFY_STATUS_CONTEXT } from './legacy.js';
import { plural } from './plural.js';
import type { RiskTier } from './risk-tier.js';
import type { CommitSha } from './sha-discipline.js';

/** Status context name — mark it required in branch protection. */
export const VERIFY_STATUS_CONTEXT = 'specode/verify';

/**
 * Contexts to post, newest first. A repo that still carries codespec-era
 * files may require `codespec/verify` in branch protection — the legacy
 * context is posted alongside so a passing run is not left waiting on the
 * old name. Once the migration is done, only the specode context posts.
 */
export function statusContexts(hasLegacyArtifacts: boolean): readonly string[] {
  return hasLegacyArtifacts
    ? [VERIFY_STATUS_CONTEXT, LEGACY_VERIFY_STATUS_CONTEXT]
    : [VERIFY_STATUS_CONTEXT];
}

/** GitHub truncates nothing: a longer description is rejected (422). */
const MAX_DESCRIPTION = 140;

export interface VerifyStatusInput {
  readonly exitCode: 0 | 1;
  /** null when the checked commit is not certified against the PR head. */
  readonly certifiedSha: CommitSha | null;
  readonly verdict: CardVerdict;
  readonly tier: RiskTier;
  readonly violations: number;
}

export interface VerifyStatus {
  readonly state: 'success' | 'failure' | 'error';
  readonly description: string;
}

export function verifyStatusFor(i: VerifyStatusInput): VerifyStatus {
  const ok = i.exitCode === 0 && i.certifiedSha !== null;
  const detail =
    i.violations > 0
      ? `${plural(i.violations, 'violation')}${i.verdict === 'observe' ? ' (not enforced)' : ''}`
      : i.certifiedSha !== null
        ? `certified ${i.certifiedSha.slice(0, 8)}`
        : 'commit not certified';
  const description = `${i.verdict.toUpperCase()} · ${i.tier} · ${detail}`.slice(0, MAX_DESCRIPTION);
  return { state: ok ? 'success' : 'failure', description };
}

/** Status for a run that stopped before a verdict (config, git or execution error). */
export function verifyErrorStatus(code: string): VerifyStatus {
  return { state: 'error', description: `ERROR · ${code} — specode ci could not verify this commit`.slice(0, MAX_DESCRIPTION) };
}
