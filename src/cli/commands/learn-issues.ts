/**
 * `specode learn --open-issues`: file each new prevention proposal as a
 * GitHub issue. Repository from `--repo` or GITHUB_REPOSITORY, token from
 * GITHUB_TOKEN (never argv).
 */

import { MAX_ISSUE_PAGES, createIssue, listIssueBodies } from '../../adapters/github-issues.js';
import type { FetchFn } from '../../adapters/github.js';
import type { RepoContext } from '../../adapters/github-status.js';
import type { GapProposal } from '../../domain/learn.js';
import { LEARN_ISSUE_LABEL, newLearnIssues, readLearnIssueKey } from '../../domain/learn-issues.js';
import { plural } from '../../domain/plural.js';
import { CliError, failureFromError } from '../errors.js';

export interface LearnIssuesSummary {
  readonly opened: number;
  readonly alreadyFiled: number;
  readonly deferred: number;
}

type Env = Record<string, string | undefined>;

export function repoContext(repoFlag: string | undefined, env: Env): RepoContext {
  const token = env['GITHUB_TOKEN'];
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repoFlag ?? env['GITHUB_REPOSITORY'] ?? '');
  if (token === undefined || token === '' || m?.[1] === undefined || m[2] === undefined) {
    throw new CliError({
      code: 'GITHUB_CONTEXT_MISSING',
      message: 'cannot open issues: GITHUB_TOKEN and the repository (--repo <owner/repo> or GITHUB_REPOSITORY) are required',
      why: '`--open-issues` files each new proposal as a GitHub issue, which needs a token and a target repository.',
      fix: 'Export GITHUB_TOKEN (with `issues: write`) and pass --repo <owner/repo>, or run inside GitHub Actions.',
    });
  }
  return { owner: m[1], repo: m[2], token };
}

export async function fileLearnIssues(
  ctx: RepoContext,
  proposals: readonly GapProposal[],
  fetchFn: FetchFn | undefined,
  /** Specode root relative to the work-tree top ('' or `pkg/`): keeps packages' issues apart. */
  scope = '',
): Promise<LearnIssuesSummary> {
  const { bodies, complete } = await listIssueBodies(ctx, LEARN_ISSUE_LABEL, fetchFn);
  if (!complete) {
    // Unread older issues may already hold some proposals: filing now could duplicate them.
    throw new CliError({
      code: 'LEARN_ISSUES_SCAN_INCOMPLETE',
      message: `more than ${bodies.length} issues carry the \`${LEARN_ISSUE_LABEL}\` label; the older ones were not read, so no issue was opened`,
      why: 'A proposal counts as filed only when an issue carrying the label holds its marker, so every such issue must be read; removing the label would get the proposal filed again.',
      fix: `Keep the \`${LEARN_ISSUE_LABEL}\` label on every issue; delete obsolete ones (repository admins can delete issues) until fewer than ${MAX_ISSUE_PAGES * 100} remain, then re-run \`specode learn --open-issues\`.`,
    });
  }
  const filed = new Set(bodies.flatMap((b) => {
    const k = readLearnIssueKey(b);
    return k === null ? [] : [k];
  }));
  const plan = newLearnIssues(proposals, filed, scope);
  let opened = 0;
  for (const issue of plan.issues) {
    let labels: readonly string[];
    try {
      labels = (await createIssue(ctx, issue, fetchFn)).labels;
    } catch (e) {
      throw stoppedAfter(e, opened);
    }
    opened += 1;
    if (!labels.includes(LEARN_ISSUE_LABEL)) {
      // Without the label the next run cannot find this issue and would file it again.
      throw new CliError({
        code: 'LEARN_ISSUE_LABEL_DROPPED',
        message: `GitHub opened issue "${issue.title}" without the \`${LEARN_ISSUE_LABEL}\` label (${plural(opened, 'issue')} opened in this run)`,
        why: 'Issues are found again by that label; one without it would be filed again by the next run.',
        fix: `Create the \`${LEARN_ISSUE_LABEL}\` label, add it to the issue just opened, and give the token \`issues: write\`.`,
      });
    }
  }
  return { opened, alreadyFiled: plan.alreadyFiled, deferred: plan.deferred };
}

/** The failure with how many issues this run had already opened (they exist even though it stopped). */
function stoppedAfter(e: unknown, opened: number): unknown {
  const f = failureFromError(e);
  if (f === null || opened === 0) return e;
  return new CliError({ ...f, message: `${f.message} (${plural(opened, 'issue')} ${opened === 1 ? 'was' : 'were'} opened before it stopped)` });
}
