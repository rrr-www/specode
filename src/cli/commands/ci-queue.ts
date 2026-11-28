/**
 * Merge-queue runs of `specode ci`: carry the queued pull request's
 * `spec-change-approved` label into the queue diff. The label is read only
 * for the one pull request the merge group ref names, and only when the diff
 * is that pull request alone (domain/merge-queue.ts); every failure to read
 * it leaves the change unapproved (fail closed).
 */

import { getPrLabels, SPEC_CHANGE_LABEL } from '../../adapters/github.js';
import type { FetchFn } from '../../adapters/github.js';
import { queueApprovalScope } from '../../domain/merge-queue.js';
import type { Violation } from '../../domain/types.js';
import { repoTarget } from './ci-env.js';
import type { MergeGroupEvent, Warnings } from './ci-env.js';

export interface QueueApproval {
  readonly approved: boolean;
  /** Why no approval was seen (null when it was, or when the label is simply absent). */
  readonly unread: string | null;
}

export async function queueApproval(
  queue: MergeGroupEvent,
  baseRef: string | null,
  env: Record<string, string | undefined>,
  fetchFn: FetchFn | undefined,
): Promise<QueueApproval> {
  const scope = queueApprovalScope({ headRef: queue.headRef, eventBaseSha: queue.baseSha, baseRef });
  if (scope.pr === null) return { approved: false, unread: scope.reason };
  const target = repoTarget(env);
  if (target === null) return { approved: false, unread: 'GITHUB_TOKEN or GITHUB_REPOSITORY is missing, so the pull request labels were not read' };
  try {
    const labels = await getPrLabels({ ...target, prNumber: scope.pr }, fetchFn);
    return { approved: labels.includes(SPEC_CHANGE_LABEL), unread: null };
  } catch (e) {
    return { approved: false, unread: `the labels of #${scope.pr} could not be read (${e instanceof Error ? e.message : String(e)})` };
  }
}

/** Say why an unapproved spec change in the queue was not matched to an approval label. */
export function warnQueueApproval(approval: QueueApproval | null, specViolations: readonly Violation[], w: Warnings): void {
  if (approval === null || approval.unread === null || !specViolations.some((v) => v.acknowledged !== true)) return;
  w.add(
    'QUEUE_APPROVAL_UNREAD',
    `spec or governance changes in the merge queue are unapproved: ${approval.unread}`,
    'In the merge queue a `spec-change-approved` label is applied only to the diff of the one pull request the merge group names.',
    'Run `specode ci` on the `merge_group` event with GITHUB_TOKEN and without overriding `--base` (or pass `--allow-spec-change` after a human approved every pull request in the diff).',
  );
}
