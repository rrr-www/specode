/**
 * Tier-0 auto-merge disarm — the pure rule over the live reservation state.
 * GitHub keeps an auto-merge armed when someone with write access pushes, so
 * a run disarms it before the new head is trusted — but only a *stale*
 * reservation: the PR head must still be the head this run was started for
 * AND the reservation must predate the event. Anything else is left alone:
 * a re-run of an old run must not clear a reservation a newer run armed,
 * whether for a newer head (`head_moved`) or for the same head (`fresh`),
 * because that run cannot put it back.
 */

import type { CommitSha } from './sha-discipline.js';

export type AutoMergeDisarmDecision = 'disarm' | 'unarmed' | 'head_moved' | 'fresh';

export interface AutoMergeDisarmInput {
  /** When the armed reservation was enabled (epoch ms); null = not armed. */
  readonly armedAtMs: number | null;
  /** Head SHA the PR has right now (the live API answer). */
  readonly headRefOid: CommitSha;
  /** Head SHA this run was started for (the event payload). */
  readonly eventHeadSha: CommitSha;
  /** `pull_request.updated_at` of the triggering event (epoch ms). */
  readonly eventAtMs: number;
}

export function autoMergeDisarmDecision(s: AutoMergeDisarmInput): AutoMergeDisarmDecision {
  if (s.armedAtMs === null) return 'unarmed';
  if (s.headRefOid !== s.eventHeadSha) return 'head_moved';
  if (s.armedAtMs >= s.eventAtMs) return 'fresh';
  return 'disarm';
}
