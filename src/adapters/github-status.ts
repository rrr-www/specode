/**
 * Commit statuses API: `POST /repos/{owner}/{repo}/statuses/{sha}`. A status
 * of the same context replaces the previous one, so re-sending is safe.
 */

import type { VerifyStatus } from '../domain/verify-status.js';
import { VERIFY_STATUS_CONTEXT } from '../domain/verify-status.js';
import type { CommitSha } from '../domain/sha-discipline.js';
import { ghFetch, httpErrorOf } from './github-http.js';
import type { FetchFn } from './github-http.js';

export interface RepoContext {
  readonly owner: string;
  readonly repo: string;
  readonly token: string;
}

const defaultFetch: FetchFn = (u, i) => fetch(u, i);

/**
 * Post `specode/verify` on `sha`. 'forbidden' when the token lacks
 * `statuses: write` (or a fork PR's read-only token); throws a
 * GithubApiError on every other failure.
 */
export async function postVerifyStatus(
  ctx: RepoContext,
  sha: CommitSha,
  status: VerifyStatus,
  targetUrl: string | null,
  fetchFn: FetchFn = defaultFetch,
  context: string = VERIFY_STATUS_CONTEXT,
): Promise<'posted' | 'forbidden'> {
  const body = {
    state: status.state,
    context,
    description: status.description,
    ...(targetUrl !== null ? { target_url: targetUrl } : {}),
  };
  const res = await ghFetch(
    ctx,
    `/repos/${ctx.owner}/${ctx.repo}/statuses/${sha}`,
    { method: 'POST', body: JSON.stringify(body) },
    fetchFn,
    { idempotent: true },
  );
  if (res.ok) return 'posted';
  const err = await httpErrorOf(res, 'post commit status');
  if (err.kind === 'forbidden') return 'forbidden';
  throw err;
}
