/**
 * GitHub operations for the Decision Card and review threads.
 * Canonical writer: a PR gets at most one Decision Card comment, authored
 * by our own identity and always overwritten in place. Fork-PR 403s and
 * rate limits degrade to typed results; every other failure is a typed
 * GithubApiError the caller can degrade on.
 */

import { z } from 'zod/v3';
import { extractCardSha } from '../domain/decision-card.js';
import type { CommitSha } from '../domain/sha-discipline.js';
import { GithubApiError, getAllPages, ghFetch, httpErrorOf, readJson } from './github-http.js';
import type { FetchFn, GithubErrorKind } from './github-http.js';

export { GithubApiError } from './github-http.js';
export type { FetchFn, GithubErrorKind } from './github-http.js';

/** The identity `GITHUB_TOKEN` posts as in GitHub Actions. */
export const DEFAULT_BOT_LOGIN = 'github-actions[bot]';
/** 30 pages × 100 = 3,000 comments before the scan stops (and refuses to post). */
const MAX_COMMENT_PAGES = 30;
const MAX_LABEL_PAGES = 10;

export interface PrContext {
  readonly owner: string;
  readonly repo: string;
  readonly prNumber: number;
  readonly token: string;
  /** Login our card comments are authored by (default `github-actions[bot]`). */
  readonly botLogin?: string;
}

const defaultFetch: FetchFn = (u, i) => fetch(u, i);

const issueCommentListSchema = z.array(
  z.object({
    id: z.number().int(),
    body: z.string().optional(),
    user: z.object({ login: z.string().optional() }).nullable().optional(),
  }),
);
/** `user` is advisory (author check): anything that is not a plain GitHub login reads as absent. */
const commentCreatedSchema = z.object({
  id: z.number().int(),
  user: z.object({ login: z.string().regex(/^[A-Za-z0-9-]{1,100}(?:\[bot\])?$/) }).optional().catch(undefined),
});
/**
 * A Decision Card starts with its marker line — nothing before it, nothing
 * after it on that line. A comment that merely contains the marker (a quoted
 * PR title, a pasted card) is not a card, whoever wrote it.
 */
// Codespec-era cards keep matching: an upgraded repo updates its old card in
// place instead of posting a duplicate next to it.
const CARD_HEAD_RE = /^<!--\s*(?:specode|codespec):decision-card:v1\s+sha:[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?\s*-->[ \t]*(?:\r?\n|$)/;
const labelListSchema = z.array(z.object({ name: z.string().optional() }));

export interface CardComment {
  readonly id: number;
  readonly body: string;
  readonly sha: CommitSha | null;
}

export interface CardScan {
  /** Our own marker comments, oldest first. */
  readonly candidates: readonly CardComment[];
  /** False when the page cap stopped the scan before the last comment. */
  readonly complete: boolean;
}

/**
 * Collect our own Decision Card comments: authored by the configured identity
 * (a human or another bot can post the marker text to prime a fake card) and
 * starting with the marker line. Previous state, SHA, PATCH and DELETE all
 * work on this one list; the SHA is read from that first line only.
 */
export async function scanCardComments(ctx: PrContext, fetchFn: FetchFn = defaultFetch): Promise<CardScan> {
  const me = (ctx.botLogin ?? DEFAULT_BOT_LOGIN).toLowerCase();
  const { items, complete } = await getAllPages(
    ctx,
    `/repos/${ctx.owner}/${ctx.repo}/issues/${ctx.prNumber}/comments?per_page=100`,
    issueCommentListSchema,
    'comments',
    fetchFn,
    MAX_COMMENT_PAGES,
  );
  const candidates = items.flatMap((c) => {
    const head = c.user?.login?.toLowerCase() === me ? CARD_HEAD_RE.exec(c.body ?? '')?.[0] : undefined;
    return head === undefined ? [] : [{ id: c.id, body: c.body ?? '', sha: extractCardSha(head) }];
  });
  return { candidates, complete };
}

/** Our existing card (first candidate), or null. */
export async function findExistingCard(
  ctx: PrContext,
  fetchFn: FetchFn = defaultFetch,
): Promise<(CardComment & { readonly complete: boolean }) | null> {
  const scan = await scanCardComments(ctx, fetchFn);
  const first = scan.candidates[0];
  return first === undefined ? null : { ...first, complete: scan.complete };
}

/** SHA embedded in the previously posted card; null when none or forbidden. */
export async function getExistingCardSha(ctx: PrContext, fetchFn: FetchFn = defaultFetch): Promise<CommitSha | null> {
  try {
    return (await findExistingCard(ctx, fetchFn))?.sha ?? null;
  } catch (e) {
    if (e instanceof GithubApiError && e.kind === 'forbidden') return null;
    throw e;
  }
}

/** PATCH a comment body; false when GitHub refuses (403/404), throws otherwise. */
export async function updateCommentBody(
  ctx: PrContext,
  id: number,
  body: string,
  fetchFn: FetchFn = defaultFetch,
): Promise<boolean> {
  const res = await ghFetch(
    ctx,
    `/repos/${ctx.owner}/${ctx.repo}/issues/comments/${id}`,
    { method: 'PATCH', body: JSON.stringify({ body }) },
    fetchFn,
  );
  if (res.ok) return true;
  const err = await httpErrorOf(res, 'update comment');
  if (err.kind === 'forbidden' || err.kind === 'not_found') return false;
  throw err;
}

/**
 * DELETE a comment. True when it is gone (2xx, or 404: already deleted);
 * false when GitHub refuses (403) and the comment therefore still exists;
 * throws on every other failure, where the outcome is unknown.
 */
export async function deleteComment(ctx: PrContext, id: number, fetchFn: FetchFn = defaultFetch): Promise<boolean> {
  const res = await ghFetch(ctx, `/repos/${ctx.owner}/${ctx.repo}/issues/comments/${id}`, { method: 'DELETE' }, fetchFn);
  if (res.ok) return true;
  const err = await httpErrorOf(res, 'delete comment');
  if (err.kind === 'not_found') return true;
  if (err.kind === 'forbidden') return false;
  throw err;
}

export type UpsertResult =
  | { readonly status: 'created' | 'updated'; readonly id: number }
  | { readonly status: 'forbidden' }
  | { readonly status: 'rate_limited' }
  | { readonly status: 'skipped'; readonly reason: 'scan_incomplete' };

/** Create failures after which the comment may exist anyway. */
const AMBIGUOUS_CREATE: ReadonlySet<GithubErrorKind> = new Set(['server', 'network', 'timeout', 'malformed']);

const sameBody = (a: string, b: string): boolean => {
  const norm = (t: string): string => t.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trimEnd();
  return norm(a) === norm(b);
};

/**
 * POST the card once — a comment-create is not idempotent, so it is never
 * re-sent after a 5xx / network error. When the outcome is unknown the PR
 * is re-scanned: a card that landed is adopted, otherwise the error stands.
 * Only a card whose id is not in `known` (every id seen before the POST, deleted
 * or refused) AND whose body equals `markdown` (modulo CRLF / trailing blanks)
 * can be this POST's — another run's card that appeared meanwhile is not.
 * `author` is the login GitHub reports for the new comment, when it says so.
 */
export async function createCard(
  ctx: PrContext,
  markdown: string,
  fetchFn: FetchFn,
  known: ReadonlySet<number> = new Set(),
): Promise<{ readonly status: 'created'; readonly id: number; readonly author?: string }> {
  try {
    const res = await ghFetch(
      ctx,
      `/repos/${ctx.owner}/${ctx.repo}/issues/${ctx.prNumber}/comments`,
      { method: 'POST', body: JSON.stringify({ body: markdown }) },
      fetchFn,
    );
    if (!res.ok) throw await httpErrorOf(res, 'create comment');
    const body = await readJson(res, commentCreatedSchema, 'comment-create response');
    return { status: 'created', id: body.id, ...(body.user !== undefined ? { author: body.user.login } : {}) };
  } catch (e) {
    if (!(e instanceof GithubApiError) || !AMBIGUOUS_CREATE.has(e.kind)) throw e;
    const ours = (c: CardComment): boolean => !known.has(c.id) && sameBody(c.body, markdown);
    const landed = await scanCardComments(ctx, fetchFn).then((s) => s.candidates.find(ours), () => undefined);
    if (landed === undefined) throw e;
    return { status: 'created', id: landed.id };
  }
}

/**
 * Post or overwrite the single canonical Decision Card comment.
 * - candidates are PATCHed in order; a refused PATCH falls through;
 * - nothing found but the scan hit its cap → 'skipped' (never a silent duplicate);
 * - the create POST is sent at most once (see createCard);
 * - 403 (fork PR) → 'forbidden'; 429 / exhausted rate limit → 'rate_limited'.
 */
export async function upsertDecisionCardComment(
  ctx: PrContext,
  markdown: string,
  fetchFn: FetchFn = defaultFetch,
  scan?: CardScan,
): Promise<UpsertResult> {
  try {
    const found = scan ?? (await scanCardComments(ctx, fetchFn));
    for (const c of found.candidates) {
      if (await updateCommentBody(ctx, c.id, markdown, fetchFn)) return { status: 'updated', id: c.id };
    }
    if (!found.complete) return { status: 'skipped', reason: 'scan_incomplete' };
    const known = new Set(found.candidates.map((c) => c.id));
    return { status: 'created', id: (await createCard(ctx, markdown, fetchFn, known)).id };
  } catch (e) {
    if (e instanceof GithubApiError && e.kind === 'forbidden') return { status: 'forbidden' };
    if (e instanceof GithubApiError && e.kind === 'rate_limited') return { status: 'rate_limited' };
    throw e;
  }
}

/**
 * PR label names — used to detect `spec-change-approved`.
 * Fail-closed in both failure modes: an HTTP error answer (403/404/429/5xx
 * after retries) yields [] — no approval visible — while a transport or
 * body failure (network, timeout, malformed) throws a typed GithubApiError
 * that the caller must likewise treat as "no approval" (and may warn about).
 */
export async function getPrLabels(ctx: PrContext, fetchFn: FetchFn = defaultFetch): Promise<string[]> {
  try {
    const { items } = await getAllPages(
      ctx,
      `/repos/${ctx.owner}/${ctx.repo}/issues/${ctx.prNumber}/labels?per_page=100`,
      labelListSchema,
      'labels',
      fetchFn,
      MAX_LABEL_PAGES,
    );
    return items.map((l) => l.name ?? '').filter((n) => n.length > 0);
  } catch (e) {
    if (e instanceof GithubApiError && e.status >= 400) return []; // GitHub answered with an HTTP error
    throw e;
  }
}

export const SPEC_CHANGE_LABEL = 'spec-change-approved';

export { listReviewThreads, resolveReviewThread, scanReviewThreads } from './github-threads.js';
export type { ReviewThreadNode, ReviewThreadScan } from './github-threads.js';
