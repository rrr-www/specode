/**
 * Issues API for `specode learn --open-issues`: list the issues of one
 * label (open and closed) and create new ones.
 */

import { z } from 'zod/v3';
import { getAllPages, ghFetch, httpErrorOf, readJson } from './github-http.js';
import type { FetchFn } from './github-http.js';
import type { RepoContext } from './github-status.js';

/** 50 pages × 100 = 5,000 issues: far more than the at most 50 proposals one learn run can produce. */
export const MAX_ISSUE_PAGES = 50;
const defaultFetch: FetchFn = (u, i) => fetch(u, i);

const issueListSchema = z.array(z.object({ number: z.number().int(), body: z.string().nullable().optional() }));
const issueCreatedSchema = z.object({
  number: z.number().int(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string().optional() })])).optional(),
});

/**
 * Bodies of the issues carrying `label`, open or closed (pull requests
 * included by the API). `complete` is false when the page cap stopped the
 * listing: older issues were not read.
 */
export async function listIssueBodies(
  ctx: RepoContext,
  label: string,
  fetchFn: FetchFn = defaultFetch,
): Promise<{ bodies: string[]; complete: boolean }> {
  const { items, complete } = await getAllPages(
    ctx,
    `/repos/${ctx.owner}/${ctx.repo}/issues?labels=${encodeURIComponent(label)}&state=all&per_page=100`,
    issueListSchema,
    'issues',
    fetchFn,
    MAX_ISSUE_PAGES,
  );
  return { bodies: items.map((i) => i.body ?? ''), complete };
}

/**
 * Create one issue and return the labels GitHub actually applied (it drops
 * labels the caller may not set instead of failing); throws a GithubApiError
 * when GitHub refuses.
 */
export async function createIssue(
  ctx: RepoContext,
  issue: { readonly title: string; readonly body: string; readonly labels: readonly string[] },
  fetchFn: FetchFn = defaultFetch,
): Promise<{ number: number; labels: string[] }> {
  const res = await ghFetch(
    ctx,
    `/repos/${ctx.owner}/${ctx.repo}/issues`,
    { method: 'POST', body: JSON.stringify({ title: issue.title, body: issue.body, labels: [...issue.labels] }) },
    fetchFn,
  );
  if (!res.ok) throw await httpErrorOf(res, 'create issue');
  const created = await readJson(res, issueCreatedSchema, 'created issue');
  const labels = (created.labels ?? []).flatMap((l) => (typeof l === 'string' ? [l] : l.name !== undefined ? [l.name] : []));
  return { number: created.number, labels };
}
