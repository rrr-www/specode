/**
 * Silence Until Ready writer for the Decision Card comment.
 * GitHub notifies on a new comment, never on an edit — so the single card is
 * edited in place while nothing new needs a human, and deleted-then-created
 * when it turns `ready` or `needs_human`. At most one card exists at any
 * point: the old one is removed before the one (never re-sent) create POST,
 * and a card that cannot be removed is overwritten instead of left outdated.
 */

import { planCardComment, readCardState } from '../domain/card-notify.js';
import type { CardState, PreviousCard } from '../domain/card-notify.js';
import { createCard, DEFAULT_BOT_LOGIN, deleteComment, scanCardComments, updateCommentBody } from './github.js';
import type { CardComment, CardScan, PrContext } from './github.js';
import { GithubApiError } from './github-http.js';
import type { FetchFn, GithubErrorKind } from './github-http.js';

const defaultFetch: FetchFn = (u, i) => fetch(u, i);

/** Something the caller should warn about although the card itself is in place. */
export type PublishNote =
  /** A state change could not delete the old card; it was overwritten in place (no notification). */
  | { readonly code: 'delete_failed'; readonly kind: GithubErrorKind; readonly message: string }
  /** `count` older cards of ours could not be removed and still show outdated content. */
  | { readonly code: 'duplicates_left'; readonly count: number }
  /** The card was posted as `actual`, but cards are looked up by `expected`. */
  | { readonly code: 'author_mismatch'; readonly expected: string; readonly actual: string };

export type PublishResult =
  | { readonly status: 'created' | 'updated' | 'recreated'; readonly id: number; readonly notes?: readonly PublishNote[] }
  /** In progress and no card yet: nothing is posted. */
  | { readonly status: 'suppressed' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'rate_limited' }
  | { readonly status: 'skipped'; readonly reason: 'scan_incomplete' }
  /**
   * At least one old card was deleted, and the new content is on no card.
   * `step: 'create'`: the POST failed. `step: 'overwrite'`: another old card
   * could be neither deleted nor overwritten (no POST was sent).
   * `remaining`: our outdated cards still on the PR (0 = the PR has no card).
   */
  | {
      readonly status: 'recreate_failed';
      readonly kind: GithubErrorKind;
      readonly message: string;
      readonly step: 'overwrite' | 'create';
      readonly remaining: number;
    };

const withNotes = (notes: readonly PublishNote[]): { notes?: readonly PublishNote[] } => (notes.length > 0 ? { notes } : {});

/** DELETE `extras` (older duplicates); returns how many are left. Stops at the first failing call. */
async function removeDuplicates(ctx: PrContext, extras: readonly CardComment[], fetchFn: FetchFn): Promise<number> {
  let left = extras.length;
  for (const c of extras) {
    try {
      if (await deleteComment(ctx, c.id, fetchFn)) left--;
    } catch (e) {
      if (!(e instanceof GithubApiError)) throw e;
      break;
    }
  }
  return left;
}

/**
 * Publish `markdown` (already stamped with `state`) as the PR's single card.
 * - the previous state is read from our first card comment (author + marker line);
 * - `recreate`: every one of our cards is deleted, then one POST. A card whose
 *   DELETE is refused (403) or fails (5xx, network) is overwritten instead and
 *   no POST is sent; only when that overwrite fails too is it an error;
 * - in-place update: the first card that accepts the PATCH is kept, our other
 *   cards are deleted (a failure there is a note, never an error);
 * - an incomplete scan never deletes or creates — an existing card is edited;
 * - `in_progress` never creates a comment.
 */
export async function publishDecisionCard(
  ctx: PrContext,
  markdown: string,
  state: CardState,
  fetchFn: FetchFn = defaultFetch,
  scan?: CardScan,
): Promise<PublishResult> {
  const removed = new Set<number>();
  let total = 0;
  let step: 'overwrite' | 'create' = 'overwrite';
  try {
    const found = scan ?? (await scanCardComments(ctx, fetchFn));
    total = found.candidates.length;
    const first = found.candidates[0];
    const previous: PreviousCard = first === undefined ? 'none' : (readCardState(first.body) ?? 'unknown');
    const notes: PublishNote[] = [];
    /** Cards whose DELETE was already refused or failed: not tried again. */
    const stuck = new Set<number>();
    let deleteError: GithubApiError | undefined;
    if (planCardComment(previous, state) === 'recreate' && found.complete) {
      for (const c of found.candidates) {
        try {
          if (await deleteComment(ctx, c.id, fetchFn)) removed.add(c.id);
          else stuck.add(c.id);
        } catch (e) {
          if (!(e instanceof GithubApiError)) throw e;
          deleteError = e;
          stuck.add(c.id);
          break; // the API is failing: overwrite what is left instead
        }
      }
    }
    const left = found.candidates.filter((c) => !removed.has(c.id));
    for (const c of left) {
      if (!(await updateCommentBody(ctx, c.id, markdown, fetchFn))) continue;
      if (deleteError !== undefined) notes.push({ code: 'delete_failed', kind: deleteError.kind, message: deleteError.message });
      const others = left.filter((o) => o.id !== c.id);
      const extras = found.complete ? others.filter((o) => !stuck.has(o.id)) : [];
      const count = found.complete ? others.length - extras.length + (await removeDuplicates(ctx, extras, fetchFn)) : 0;
      if (count > 0) notes.push({ code: 'duplicates_left', count });
      return { status: 'updated', id: c.id, ...withNotes(notes) };
    }
    if (deleteError !== undefined) throw deleteError; // nothing overwritten, outcome of the DELETE unknown: never POST
    if (state === 'in_progress') return { status: 'suppressed' };
    if (!found.complete) return { status: 'skipped', reason: 'scan_incomplete' };
    step = 'create';
    // Every card seen before the POST (deleted or refused) is excluded from its confirmation re-scan.
    const created = await createCard(ctx, markdown, fetchFn, new Set(found.candidates.map((c) => c.id)));
    const expected = ctx.botLogin ?? DEFAULT_BOT_LOGIN;
    if (created.author !== undefined && created.author.toLowerCase() !== expected.toLowerCase()) {
      notes.push({ code: 'author_mismatch', expected, actual: created.author });
    }
    return { status: removed.size > 0 ? 'recreated' : 'created', id: created.id, ...withNotes(notes) };
  } catch (e) {
    if (!(e instanceof GithubApiError)) throw e;
    if (removed.size > 0) {
      return { status: 'recreate_failed', kind: e.kind, message: e.message, step, remaining: total - removed.size };
    }
    if (e.kind === 'forbidden') return { status: 'forbidden' };
    if (e.kind === 'rate_limited') return { status: 'rate_limited' };
    throw e;
  }
}
