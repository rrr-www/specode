/**
 * Tier-0 auto-merge gate: the single deterministic boolean `specode ci`
 * publishes as the `automerge` step output. Pure module.
 */

import type { CardVerdict } from './decision-card.js';
import type { RiskTier } from './risk-tier.js';

export interface Tier0GateInput {
  /** `factory.tier0AutoMerge` from specode.yaml. */
  readonly enabled: boolean;
  /** The run is for a pull_request event. */
  readonly pullRequest: boolean;
  readonly riskTier: RiskTier;
  readonly verdict: CardVerdict;
  readonly exitCode: 0 | 1;
  /** Every reported violation, acknowledged ones included. */
  readonly violations: number;
  readonly filesChanged: number;
  /**
   * Paths the PR changes outside the specode root (a monorepo package's
   * config sees only its own package): none of the checks ran on them.
   */
  readonly filesOutsideRoot: number;
  /** The checked commit was verified against the PR head SHA. */
  readonly certified: boolean;
}

/**
 * True only when every condition holds. Observe mode keeps the exit code at 0
 * with violations present, so the count is checked on its own; an
 * acknowledged spec change still counts — it needed a human once already.
 * Auto-merge merges the WHOLE pull request, so a change outside the specode
 * root (unverified by this run) closes the gate as well.
 */
export function tier0AutoMergeAllowed(i: Tier0GateInput): boolean {
  return (
    i.enabled &&
    i.pullRequest &&
    i.certified &&
    i.riskTier === 'tier0' &&
    i.verdict === 'pass' &&
    i.exitCode === 0 &&
    i.violations === 0 &&
    i.filesChanged > 0 &&
    i.filesOutsideRoot === 0
  );
}
