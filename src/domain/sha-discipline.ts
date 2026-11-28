/**
 * SHA discipline: binds check results and evidence artifacts to the exact
 * commit they were produced against. Pure module.
 *
 * Two SHAs are compared:
 * - `headSha`      — the commit the checks actually ran on (checkout HEAD);
 * - `certifiedSha` — the commit the report/card claims to certify
 *                    (in CI: `pull_request.head.sha`; locally: HEAD itself).
 * A previously posted card is only ever *superseded* by a fresh result; it
 * is "stale" when judged on its own against a newer head (`cardStaleness`).
 */

import type { Violation } from './types.js';

declare const commitShaBrand: unique symbol;

/** A lowercase hex git object id: 40 chars (SHA-1) or 64 chars (SHA-256). */
export type CommitSha = string & { readonly [commitShaBrand]: 'CommitSha' };

export function parseCommitSha(raw: string): CommitSha | null {
  const s = raw.trim().toLowerCase();
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s) ? (s as CommitSha) : null;
}

/** All-zeros SHA used as a placeholder when HEAD is unavailable (e.g. unborn repo). */
export const EMPTY_COMMIT_SHA: CommitSha = '0000000000000000000000000000000000000000' as CommitSha;

export function shortSha(sha: CommitSha): string {
  return sha.slice(0, 7);
}

export interface ShaDisciplineInput {
  /** Commit the checks actually ran against (checkout HEAD). */
  readonly headSha: CommitSha;
  /** Commit being certified; null when unknown (never reads as verified). */
  readonly certifiedSha: CommitSha | null;
  /** SHA embedded in the previously posted Decision Card comment, if any. */
  readonly existingCardSha: CommitSha | null;
  /**
   * Parents of `headSha`. GitHub's default PR checkout is the synthetic
   * merge commit `refs/pull/N/merge` (parents: [base, PR head]); checks on it
   * cover the PR head merged into base, so a certified SHA that is a
   * non-first parent of a merge commit is accepted.
   */
  readonly headParents?: readonly CommitSha[];
}

/** 'unverified': no certified SHA to compare against (e.g. unborn repo). */
export type ShaStatus = 'verified' | 'unverified' | 'mismatch';

export interface ShaDisciplineResult {
  readonly status: ShaStatus;
  readonly violations: readonly Violation[];
  /** True when verified through a merge-ref checkout (see `headParents`). */
  readonly viaMergeCommit?: boolean;
  /** SHA of an older card this result replaces (informational). */
  readonly supersedes?: CommitSha;
}

function mergeCovers(input: ShaDisciplineInput, certified: CommitSha): boolean {
  const parents = input.headParents ?? [];
  return parents.length >= 2 && parents.slice(1).includes(certified);
}

/**
 * Verify that the checked commit is the certified commit.
 * - certifiedSha null                        → 'unverified' (no violation)
 * - checked === certified (or merge of it)   → 'verified'
 * - otherwise                                → SHA_MISMATCH violation
 */
export function verifyShaDiscipline(input: ShaDisciplineInput): ShaDisciplineResult {
  const cert = input.certifiedSha;
  if (cert === null) return { status: 'unverified', violations: [] };
  const supersedes =
    input.existingCardSha !== null && input.existingCardSha !== cert
      ? { supersedes: input.existingCardSha }
      : {};
  if (cert === input.headSha) return { status: 'verified', violations: [], ...supersedes };
  if (mergeCovers(input, cert)) {
    return { status: 'verified', violations: [], viaMergeCommit: true, ...supersedes };
  }
  return {
    status: 'mismatch',
    violations: [
      {
        code: 'SHA_MISMATCH',
        message: `Checked commit ${shortSha(input.headSha)} is not the commit under review (${shortSha(cert)}); nothing is certified`,
        why: 'Only the exact commit under review can be certified; results for another commit can hide later changes, so this run certifies nothing.',
        fix: 'Check out the PR head (or its merge ref) and re-run `specode ci` so the checked commit is the commit under review.',
      },
    ],
  };
}

/** An existing card is stale when it certifies a SHA other than the current head. */
export function cardStaleness(
  cardSha: CommitSha | null,
  currentSha: CommitSha,
): { readonly previousSha: CommitSha; readonly currentSha: CommitSha } | null {
  return cardSha !== null && cardSha !== currentSha ? { previousSha: cardSha, currentSha } : null;
}
