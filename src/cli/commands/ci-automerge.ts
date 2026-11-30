/**
 * Tier-0 auto-merge disarm inside `specode ci` (SPECODE_AUTOMERGE_DISARM=on —
 * independent of factory.tier0AutoMerge, which only gates NEW reservations;
 * a stale one must be cleared even after the feature is switched off).
 * The reservation state is read through the Zod-validated adapter, a pure
 * domain rule decides whether it is stale for this run, and only then is the
 * disable mutation sent. Every API failure is a coded warning plus a
 * machine-readable outcome — never hidden — but it never changes the verdict.
 * A pull request whose head repository is another repository gets a read-only
 * GITHUB_TOKEN and is skipped as 'fork' — a distinguishable outcome, not a
 * silent 'skipped'. The discriminator is `head.repo.full_name` against the
 * workflow repo (the same comparison the enable step's `if` uses): a PR
 * inside a repository that is itself a fork still gets a writable token.
 */

import { autoMergeDisarmDecision } from '../../domain/automerge-disarm.js';
import { disableAutoMerge, getAutoMergeReservation } from '../../adapters/github-automerge.js';
import type { AutoMergeReservation } from '../../adapters/github-automerge.js';
import { GithubApiError } from '../../adapters/github.js';
import type { FetchFn } from '../../adapters/github.js';
import { repoTarget } from './ci-env.js';
import type { PrEvent, Warnings } from './ci-env.js';

type Env = Record<string, string | undefined>;

export type AutoMergeDisarmOutcome =
  | 'disarmed'
  | 'unarmed'
  | 'head_moved'
  | 'fresh'
  | 'fork'
  | 'skipped'
  | 'forbidden'
  | 'failed';

/** Whether this run should try to disarm a stale auto-merge reservation. */
export function autoMergeDisarmEnabled(env: Env): boolean {
  return (env['SPECODE_AUTOMERGE_DISARM'] ?? env['CODESPEC_AUTOMERGE_DISARM']) === 'on';
}

/**
 * Disarm a stale auto-merge reservation for the run's own PR head.
 * Skips without a warning for read-only (fork) events; warns when the API is
 * unreachable, refused, or the event cannot date the reservation.
 */
export async function disarmStaleAutoMerge(input: {
  readonly env: Env;
  readonly pr: PrEvent;
  readonly w: Warnings;
  readonly fetchFn: FetchFn | undefined;
}): Promise<AutoMergeDisarmOutcome> {
  const { env, pr, w, fetchFn } = input;
  const repo = repoTarget(env);
  if (repo === null) {
    w.add(
      'AUTOMERGE_DISARM_SKIPPED',
      'cannot check the auto-merge reservation: GITHUB_TOKEN or GITHUB_REPOSITORY is missing',
      'A stale reservation cannot be judged or cleared without the API.',
      'Pass `GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}` in the step env.',
    );
    return 'skipped';
  }
  // A pull request from another repository gets a read-only GITHUB_TOKEN: no
  // auto-merge API call at all, so this required check can never go red on a
  // 403 there. Same comparison as the enable step's `if`: head.repo's
  // full_name against this repo — NOT head.repo.fork, which is also true for
  // a PR inside a repository that is itself a fork (writable token there).
  if (pr.headRepoFullName !== `${repo.owner}/${repo.repo}`) return 'fork';
  if (pr.updatedAt === null) {
    w.add(
      'AUTOMERGE_EVENT_INCOMPLETE',
      'the pull_request payload carries no updated_at',
      'The disarm only clears a reservation that predates the event, so the event time is required.',
      'Re-run on a current GitHub Actions pull_request event payload.',
    );
    return 'skipped';
  }
  const ctx = { owner: repo.owner, repo: repo.repo, token: repo.token, prNumber: pr.number };
  let state: AutoMergeReservation;
  try {
    state = await getAutoMergeReservation(ctx, fetchFn);
  } catch (e) {
    w.add(
      'AUTOMERGE_STATE_FAILED',
      `could not read the auto-merge reservation: ${e instanceof Error ? e.message : String(e)}`,
      'A stale reservation may still stand; the run could not confirm or clear it.',
      'Re-run the job; if it persists, check the token permissions.',
    );
    return e instanceof GithubApiError && e.kind === 'forbidden' ? 'forbidden' : 'failed';
  }
  const decision = autoMergeDisarmDecision({
    armedAtMs: state.armedAt === null ? null : Date.parse(state.armedAt),
    headRefOid: state.headRefOid,
    eventHeadSha: pr.headSha,
    eventAtMs: Date.parse(pr.updatedAt),
  });
  if (decision !== 'disarm') return decision;
  try {
    await disableAutoMerge(ctx, state.id, fetchFn);
    return 'disarmed';
  } catch (e) {
    const forbidden = e instanceof GithubApiError && e.kind === 'forbidden';
    w.add(
      forbidden ? 'AUTOMERGE_DISARM_FORBIDDEN' : 'AUTOMERGE_DISARM_FAILED',
      `could not disable auto-merge: ${e instanceof Error ? e.message : String(e)}`,
      'The stale reservation still stands; the merge may fire once required checks pass.',
      forbidden ? 'Give the job `pull-requests: write`, or disarm it manually.' : 'Re-run the job; if it persists, disarm it manually.',
    );
    return forbidden ? 'forbidden' : 'failed';
  }
}
