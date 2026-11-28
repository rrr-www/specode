/**
 * Merge-queue scope of a `spec-change-approved` approval. A queue run has no
 * pull request of its own, yet the approval is a label on ONE pull request.
 * GitHub names each merge group `gh-readonly-queue/<base>/pr-<n>-<sha>`:
 * pull request <n> applied on top of commit <sha>, which is the group's
 * `base_sha` (the queue entry before it, or the target branch). The diff
 * `base_sha...head_sha` is therefore exactly that pull request, and its label
 * may acknowledge exactly that diff. Any other range can hold the changes of
 * another, unapproved pull request, so no label is applied to it. Pure module.
 */

const QUEUE_REF_RE = /^(?:refs\/heads\/)?gh-readonly-queue\/.+\/pr-([1-9]\d{0,9})-([0-9a-f]{40}|[0-9a-f]{64})$/;

export interface QueueScopeInput {
  /** `merge_group.head_ref` from the event (null when absent). */
  readonly headRef: string | null;
  /** `merge_group.base_sha` from the event. */
  readonly eventBaseSha: string;
  /** The base the run diffs against (`--base`, else the event's base SHA). */
  readonly baseRef: string | null;
}

export type QueueScope =
  /** The diff is pull request `pr` alone: its label may acknowledge it. */
  | { readonly pr: number }
  /** No single pull request owns the diff; `reason` says why (for the warning). */
  | { readonly pr: null; readonly reason: string };

/** Which pull request's approval, if any, covers the diff of a merge-queue run. */
export function queueApprovalScope(i: QueueScopeInput): QueueScope {
  if (i.baseRef !== i.eventBaseSha) {
    return { pr: null, reason: 'the diff base is not the merge group base SHA, so the diff can include other pull requests' };
  }
  const m = i.headRef === null ? null : QUEUE_REF_RE.exec(i.headRef);
  if (m?.[1] === undefined) {
    return { pr: null, reason: 'the merge group ref does not name a pull request (expected gh-readonly-queue/<base>/pr-<n>-<sha>)' };
  }
  if (m[2] !== i.eventBaseSha) {
    return { pr: null, reason: 'the merge group ref was not built on the merge group base SHA' };
  }
  return { pr: Number.parseInt(m[1], 10) };
}
