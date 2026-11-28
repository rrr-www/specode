/**
 * Risk-tier evaluation: changed files → PR risk level (tier0/1/2).
 * Pure module. tier2 = highest scrutiny, tier0 = lowest.
 */

import picomatch from 'picomatch';
import { toPosixPath } from './types.js';
import type { PosixPath } from './types.js';
import type { RiskTiers } from './config.js';

export type RiskTier = 'tier0' | 'tier1' | 'tier2';

const TIER_ORDER: readonly RiskTier[] = ['tier2', 'tier1', 'tier0'];
const TIER_RANK: Record<RiskTier, number> = { tier0: 0, tier1: 1, tier2: 2 };

/** Files matching no configured pattern default to medium scrutiny. */
export const UNMATCHED_DEFAULT_TIER: RiskTier = 'tier1';

export interface FileTierMatch {
  readonly pattern: string;
  readonly tier: RiskTier;
}

export interface FileRisk {
  readonly file: PosixPath;
  readonly tier: RiskTier;
  /** First matching pattern per tier (evidence for the card). */
  readonly matches: readonly FileTierMatch[];
}

export interface RiskResult {
  /** Highest tier across all files; 'tier0' when there are no files. */
  readonly tier: RiskTier;
  readonly files: readonly FileRisk[];
}

function rank(tier: RiskTier): number {
  return TIER_RANK[tier];
}

/** Highest tier among `candidates` with a matching pattern (first hit per tier recorded), else null. */
function matchTiers(
  file: PosixPath,
  tiers: RiskTiers,
  into: FileTierMatch[],
  candidates: readonly RiskTier[] = TIER_ORDER,
  nocase = false,
): RiskTier | null {
  let tier: RiskTier | null = null;
  for (const candidate of candidates) {
    const hit = tiers[candidate].find((p) => picomatch.isMatch(file, p, { dot: true, nocase }));
    if (hit === undefined) continue;
    if (!into.some((m) => m.pattern === hit && m.tier === candidate)) into.push({ pattern: hit, tier: candidate });
    if (tier === null || rank(candidate) > rank(tier)) tier = candidate;
  }
  return tier;
}

/**
 * Tier of one path: its case-sensitive rating (unmatched → default), raised —
 * never lowered — by a pattern that matches only when letter case is ignored.
 * `SRC/domain/a.ts` is the tier2 file `src/domain/a.ts` on a case-insensitive
 * filesystem, so it must not fall through to the default tier.
 */
function tierOf(file: PosixPath, tiers: RiskTiers, into: FileTierMatch[]): RiskTier {
  const exact = matchTiers(file, tiers, into) ?? UNMATCHED_DEFAULT_TIER;
  const higher = TIER_ORDER.filter((t) => rank(t) > rank(exact));
  return matchTiers(file, tiers, into, higher, true) ?? exact;
}

/** Tier of a single path on its own (no rename inheritance). */
export function fileTier(file: PosixPath, tiers: RiskTiers): RiskTier {
  return tierOf(file, tiers, []);
}

function topTier(results: readonly FileRisk[]): RiskResult {
  const top = results.reduce<RiskTier>(
    (acc, f) => (rank(f.tier) > rank(acc) ? f.tier : acc),
    'tier0',
  );
  return { tier: top, files: results };
}

/**
 * Evaluate the risk tier of a PR from its changed file list.
 * Deterministic: result does not depend on input ordering.
 */
export function evaluateRiskTier(files: readonly string[], tiers: RiskTiers): RiskResult {
  return evaluateRiskTierForChanges(files.map((path) => ({ path })), tiers);
}

export interface RiskChange {
  readonly path: string;
  /** Rename source: a move out of a tier2 glob is still a tier2 change. */
  readonly oldPath?: string | undefined;
}

/**
 * Risk tier over changes where renames carry their old path: each file is
 * rated by the higher of its old and new location (old-path matches first).
 */
export function evaluateRiskTierForChanges(changes: readonly RiskChange[], tiers: RiskTiers): RiskResult {
  const results: FileRisk[] = [];
  for (const c of changes) {
    const file = toPosixPath(c.path);
    const matches: FileTierMatch[] = [];
    const old = c.oldPath === undefined ? null : tierOf(toPosixPath(c.oldPath), tiers, matches);
    const tier = tierOf(file, tiers, matches);
    results.push({ file, tier: old !== null && rank(old) > rank(tier) ? old : tier, matches });
  }
  return topTier(results);
}

/** Compare two risk results for order-invariance tests. */
export function riskResultKey(result: RiskResult): string {
  const parts = result.files.map(
    (f) => `${f.file}|${f.tier}|${f.matches.map((m) => `${m.tier}:${m.pattern}`).join(',')}`,
  );
  return `${result.tier}::${[...parts].sort().join(';')}`;
}
