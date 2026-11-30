/**
 * Review-thread GraphQL operations (cursor-paginated).
 */

import { z } from 'zod/v3';
import { normalizeAuthorLogin } from '../domain/bot-threads.js';
import { GithubApiError, ghFetch, httpErrorOf, readJson } from './github-http.js';
import type { FetchFn, GithubErrorKind } from './github-http.js';

const MAX_THREAD_PAGES = 20;

interface ThreadCtx {
  readonly owner: string;
  readonly repo: string;
  readonly prNumber: number;
  readonly token: string;
}

const THREADS_QUERY = `query($owner:String!,$repo:String!,$pr:Int!,$after:String){
  repository(owner:$owner,name:$repo){
    pullRequest(number:$pr){
      reviewThreads(first:100,after:$after){
        nodes{id isResolved isOutdated comments(first:1){nodes{author{__typename login}}}}
        pageInfo{hasNextPage endCursor}
      }
    }
  }
}`;

const RESOLVE_MUTATION = `mutation($threadId:ID!){
  resolveReviewThread(input:{threadId:$threadId}){thread{id}}
}`;

/** GraphQL reports failures as HTTP 200 + `errors` — never ignore them. */
export const errorsShape = {
  errors: z.array(z.object({ type: z.string().optional(), message: z.string().optional() })).optional(),
};

const authorSchema = z.object({ __typename: z.string().optional(), login: z.string().optional() }).nullable();

const threadNodeSchema = z.object({
  id: z.string(),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  comments: z.object({ nodes: z.array(z.object({ author: authorSchema.optional() })).optional() }).optional(),
});

const reviewThreadsSchema = z.object({
  nodes: z.array(threadNodeSchema).optional(),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable().optional() }).optional(),
});
const pullRequestSchema = z.object({ reviewThreads: reviewThreadsSchema.optional() }).nullable().optional();
const repositorySchema = z.object({ pullRequest: pullRequestSchema }).nullable().optional();

const threadsBodySchema = z.object({
  ...errorsShape,
  data: z.object({ repository: repositorySchema }).nullable().optional(),
});

type ThreadsBody = z.infer<typeof threadsBodySchema>;

const resolveBodySchema = z.object({
  ...errorsShape,
  data: z
    .object({ resolveReviewThread: z.object({ thread: z.object({ id: z.string() }).optional() }).nullable().optional() })
    .nullable()
    .optional(),
});

const ERROR_KINDS: Readonly<Record<string, GithubErrorKind>> = {
  FORBIDDEN: 'forbidden',
  RATE_LIMITED: 'rate_limited',
  NOT_FOUND: 'not_found',
};

/**
 * POST a GraphQL document and validate the answer; `errors` throw.
 * Documents are re-sent after an ambiguous failure unless `idempotent: false`
 * (a mutation the server may already have applied is never re-sent blindly).
 */
export async function graphql<S extends z.ZodType<z.infer<z.ZodObject<typeof errorsShape>>>>(
  ctx: ThreadCtx,
  document: { readonly query: string; readonly variables: Record<string, unknown> },
  schema: S,
  what: string,
  fetchFn: FetchFn,
  opts: { readonly idempotent?: boolean } = {},
): Promise<z.infer<S>> {
  const res = await ghFetch(ctx, '/graphql', { method: 'POST', body: JSON.stringify(document) }, fetchFn, {
    idempotent: opts.idempotent ?? true,
  });
  if (!res.ok) throw await httpErrorOf(res, what);
  const body = await readJson(res, schema, `${what} response`);
  const first = body.errors?.[0];
  if (first !== undefined) {
    const type = /^[A-Z][A-Z0-9_]*$/.test(first.type ?? '') ? (first.type ?? '') : '';
    const code = type === '' ? 'GRAPHQL_ERROR' : `GRAPHQL_${type}`;
    const detail = (first.message ?? 'no message').slice(0, 200);
    throw new GithubApiError(res.status, `${what} failed: ${code}: ${detail}`, ERROR_KINDS[type] ?? 'graphql', code);
  }
  return body;
}

export interface ReviewThreadNode {
  readonly id: string;
  readonly isResolved: boolean;
  readonly isOutdated: boolean;
  /** REST-style login: Bot actors always carry the `[bot]` suffix. */
  readonly authorLogin: string | null;
}

export interface ReviewThreadScan {
  readonly threads: ReviewThreadNode[];
  /** False when the page cap (2,000 threads) stopped the walk early. */
  readonly complete: boolean;
}

/**
 * Review threads on the PR (cursor pagination, capped at 2,000) plus whether
 * the walk reached the end. GraphQL `errors` and a missing PR throw.
 */
export async function scanReviewThreads(ctx: ThreadCtx, fetchFn: FetchFn = (u, i) => fetch(u, i)): Promise<ReviewThreadScan> {
  const threads: ReviewThreadNode[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_THREAD_PAGES; page++) {
    const variables = { owner: ctx.owner, repo: ctx.repo, pr: ctx.prNumber, after };
    const body: ThreadsBody = await graphql(ctx, { query: THREADS_QUERY, variables }, threadsBodySchema, 'graphql threads', fetchFn);
    const found = body.data?.repository?.pullRequest?.reviewThreads;
    if (found === undefined) {
      const why = `pull request ${ctx.owner}/${ctx.repo}#${ctx.prNumber} not found`;
      throw new GithubApiError(200, `graphql threads failed: GRAPHQL_NOT_FOUND: ${why}`, 'not_found', 'GRAPHQL_NOT_FOUND');
    }
    for (const n of found.nodes ?? []) {
      const author = n.comments?.nodes?.[0]?.author;
      threads.push({
        id: n.id,
        isResolved: n.isResolved,
        isOutdated: n.isOutdated,
        authorLogin: normalizeAuthorLogin(author?.__typename, author?.login),
      });
    }
    const info = found.pageInfo;
    if (info?.hasNextPage !== true) return { threads, complete: true };
    if (info.endCursor === undefined || info.endCursor === null) break; // more pages, no cursor
    after = info.endCursor;
  }
  return { threads, complete: false };
}

/**
 * All review threads on the PR. Prefer scanReviewThreads when acting on the
 * result: this drops the `complete` flag of a walk cut off at the page cap.
 */
export async function listReviewThreads(ctx: ThreadCtx, fetchFn: FetchFn = (u, i) => fetch(u, i)): Promise<ReviewThreadNode[]> {
  return (await scanReviewThreads(ctx, fetchFn)).threads;
}

/** Resolve a review thread by id (idempotent); true on success, GraphQL `errors` throw. */
export async function resolveReviewThread(
  ctx: ThreadCtx,
  threadId: string,
  fetchFn: FetchFn = (u, i) => fetch(u, i),
): Promise<boolean> {
  const document = { query: RESOLVE_MUTATION, variables: { threadId } };
  const body = await graphql(ctx, document, resolveBodySchema, 'graphql resolve', fetchFn);
  return body.data?.resolveReviewThread?.thread?.id === threadId;
}
