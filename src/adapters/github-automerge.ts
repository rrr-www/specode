/**
 * Auto-merge reservation state and disarm (GraphQL). Every field the disarm
 * decision reads — the live head SHA and the arm timestamp — is Zod-validated
 * before it is compared (AGENTS §1: external input is never trusted raw).
 */

import { z } from 'zod/v3';
import { GithubApiError } from './github-http.js';
import type { FetchFn } from './github-http.js';
import { parseCommitSha } from '../domain/sha-discipline.js';
import type { CommitSha } from '../domain/sha-discipline.js';
import { errorsShape, graphql } from './github-threads.js';

interface AutoMergeCtx {
  readonly owner: string;
  readonly repo: string;
  readonly prNumber: number;
  readonly token: string;
}

const STATE_QUERY =
  'query($owner:String!,$repo:String!,$pr:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$pr){id headRefOid autoMergeRequest{enabledAt}}}}';

const DISABLE_MUTATION =
  'mutation($pr:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$pr}){pullRequest{id}}}';

const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)));
const sha = z.string().refine((s) => parseCommitSha(s) !== null);

const stateBodySchema = z.object({
  ...errorsShape,
  data: z
    .object({
      repository: z
        .object({
          pullRequest: z
            .object({ id: z.string().min(1), headRefOid: sha, autoMergeRequest: z.object({ enabledAt: isoDate }).nullable() })
            .nullable(),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});

const disableBodySchema = z.object({
  ...errorsShape,
  data: z
    .object({
      disablePullRequestAutoMerge: z
        .object({ pullRequest: z.object({ id: z.string() }).nullable() })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});

export interface AutoMergeReservation {
  /** GraphQL node id — the disable mutation wants this, not the PR number. */
  readonly id: string;
  /** Head SHA the PR reports right now. */
  readonly headRefOid: CommitSha;
  /** `autoMergeRequest.enabledAt`, or null when auto-merge is not armed. */
  readonly armedAt: string | null;
}

/** Live auto-merge reservation of the PR; a missing PR throws `not_found`. */
export async function getAutoMergeReservation(
  ctx: AutoMergeCtx,
  fetchFn: FetchFn = (u, i) => fetch(u, i),
): Promise<AutoMergeReservation> {
  const variables = { owner: ctx.owner, repo: ctx.repo, pr: ctx.prNumber };
  const body = await graphql(ctx, { query: STATE_QUERY, variables }, stateBodySchema, 'automerge state', fetchFn);
  const pr = body.data?.repository?.pullRequest;
  if (pr === undefined || pr === null) {
    const why = `pull request ${ctx.owner}/${ctx.repo}#${ctx.prNumber} not found`;
    throw new GithubApiError(200, `automerge state failed: GRAPHQL_NOT_FOUND: ${why}`, 'not_found', 'GRAPHQL_NOT_FOUND');
  }
  const headRefOid = parseCommitSha(pr.headRefOid);
  if (headRefOid === null) {
    throw new GithubApiError(200, 'malformed automerge state: headRefOid is not a commit SHA', 'malformed');
  }
  return { id: pr.id, headRefOid, armedAt: pr.autoMergeRequest?.enabledAt ?? null };
}

/**
 * Disarm auto-merge by node id. Not re-sent after an ambiguous failure: a
 * second send could land after the state already changed (idempotent: false).
 */
export async function disableAutoMerge(
  ctx: AutoMergeCtx,
  pullRequestId: string,
  fetchFn: FetchFn = (u, i) => fetch(u, i),
): Promise<void> {
  const document = { query: DISABLE_MUTATION, variables: { pr: pullRequestId } };
  await graphql(ctx, document, disableBodySchema, 'automerge disable', fetchFn, { idempotent: false });
}
