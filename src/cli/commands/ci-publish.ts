/**
 * The GitHub publishing steps of `specode ci`: the Decision Card comment
 * and the `specode/verify` commit status. Neither ever changes the verdict:
 * every failure is a coded warning.
 */

import { publishDecisionCard } from '../../adapters/github-card.js';
import { postVerifyStatus } from '../../adapters/github-status.js';
import { getPrLabels, scanCardComments, updateCommentBody, SPEC_CHANGE_LABEL } from '../../adapters/github.js';
import type { CardScan, FetchFn, PrContext } from '../../adapters/github.js';
import type { RepoContext } from '../../adapters/github-status.js';
import { markCardStale } from '../../domain/decision-card.js';
import type { Locale } from '../../domain/locale.js';
import { cardStaleness } from '../../domain/sha-discipline.js';
import type { CardState } from '../../domain/card-notify.js';
import type { CommitSha } from '../../domain/sha-discipline.js';
import type { VerifyStatusInput } from '../../domain/verify-status.js';
import { VERIFY_STATUS_CONTEXT, statusContexts, verifyErrorStatus, verifyStatusFor } from '../../domain/verify-status.js';
import type { VerifyStatus } from '../../domain/verify-status.js';
import { loadConfigSources } from '../pipeline.js';
import { hasLegacyArtifacts } from '../pipeline-io.js';
import type { Warnings } from './ci-env.js';
import { warnPublish } from './ci-output.js';

export type CommitStatusResult = 'posted' | 'forbidden' | 'failed' | 'skipped';

type Env = Record<string, string | undefined>;

/** How the single card comment was handled; `created` and `recreated` notify, the others are silent. */
export type CommentAction = 'created' | 'updated' | 'recreated' | 'suppressed';
export type CommentStatus = 'created' | 'updated' | 'forbidden' | 'rate_limited' | 'failed' | 'skipped';


const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Labels + existing-card scan; the previous card is marked stale before re-verification. */
export async function preparePr(
  ctx: PrContext,
  certifiedSha: CommitSha,
  fetchFn: FetchFn | undefined,
  w: Warnings,
  locale?: Locale,
): Promise<{ approved: boolean; scan: CardScan | null }> {
  let approved = false;
  try {
    approved = (await getPrLabels(ctx, fetchFn)).includes(SPEC_CHANGE_LABEL);
  } catch (e) {
    w.add('GITHUB_LABELS_UNAVAILABLE', `could not read PR labels (${msg(e)})`, 'Without labels a `spec-change-approved` approval cannot be seen.', 'Grant the workflow `issues: read` (or write) and re-run.');
  }
  let scan: CardScan | null = null;
  try {
    scan = await scanCardComments(ctx, fetchFn);
    const prev = scan.candidates[0];
    if (prev !== undefined && cardStaleness(prev.sha, certifiedSha) !== null) {
      await updateCommentBody(ctx, prev.id, markCardStale(prev.body, certifiedSha, locale), fetchFn);
    }
  } catch (e) {
    w.add('CARD_LOOKUP_FAILED', `could not read existing PR comments (${msg(e)})`, 'The previous Decision Card could not be found or marked stale.', 'Grant the workflow `issues: write` and re-run.');
  }
  return { approved, scan };
}

export interface Posted {
  readonly comment: CommentStatus;
  readonly action?: CommentAction;
}

export async function postCard(
  ctx: PrContext,
  markdown: string,
  state: CardState,
  scan: CardScan | null,
  fetchFn: FetchFn | undefined,
  w: Warnings,
): Promise<Posted> {
  try {
    const r = await publishDecisionCard(ctx, markdown, state, fetchFn, scan ?? undefined);
    warnPublish(r, w);
    if (r.status === 'created' || r.status === 'updated') return { comment: r.status, action: r.status };
    if (r.status === 'recreated') return { comment: 'created', action: 'recreated' };
    if (r.status === 'suppressed') return { comment: 'skipped', action: 'suppressed' };
    if (r.status === 'recreate_failed') return { comment: 'failed' };
    return { comment: r.status };
  } catch (e) {
    w.add('COMMENT_POST_FAILED', `could not post the Decision Card (${msg(e)})`, 'The GitHub API call failed after retries.', 'Read the card in the job summary; check GITHUB_TOKEN permissions and re-run.');
    return { comment: 'failed' };
  }
}


/** Link to this workflow run, when GitHub Actions provides the parts. */
export function runUrl(env: Env): string | null {
  const server = env['GITHUB_SERVER_URL'];
  const repo = env['GITHUB_REPOSITORY'];
  const run = env['GITHUB_RUN_ID'];
  if (server === undefined || repo === undefined || run === undefined || !/^\d+$/.test(run)) return null;
  if (!/^https:\/\/[^\s/]+$/.test(server) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return `${server}/${repo}/actions/runs/${run}`;
}

/**
 * Post the status on the PR head when `ci.commitStatus` is on; `skipped`
 * when it is off, without a PR context, or with SPECODE_CI_STATUS=off.
 */
export async function reportVerifyStatus(
  enabled: boolean,
  ctx: RepoContext | null,
  prHead: CommitSha | null,
  input: VerifyStatusInput,
  env: Env,
  fetchFn: FetchFn | undefined,
  w: Warnings,
  legacy: boolean = false,
): Promise<CommitStatusResult> {
  if (!enabled || ctx === null || prHead === null || (env['SPECODE_CI_STATUS'] ?? env['CODESPEC_CI_STATUS']) === 'off') return 'skipped';
  return sendStatus(ctx, prHead, verifyStatusFor(input), env, fetchFn, w, legacy);
}

/**
 * The run failed before a verdict: post `error` so a required check shows
 * the failure instead of waiting. Only when the config still loads and opts
 * in — an invalid config cannot say whether it did, and the check then stays
 * pending (the merge is blocked either way).
 */
export async function reportErrorStatus(
  cfg: { readonly cwd: string; readonly configPath: string | undefined; readonly code: string },
  ctx: RepoContext | null,
  prHead: CommitSha | null,
  env: Env,
  fetchFn: FetchFn | undefined,
  w: Warnings,
): Promise<CommitStatusResult> {
  if (ctx === null || prHead === null || (env['SPECODE_CI_STATUS'] ?? env['CODESPEC_CI_STATUS']) === 'off') return 'skipped';
  let enabled = false;
  let root = cfg.cwd;
  try {
    // The config's own directory, like the verdict path: a --config under a
    // subdirectory must not hide the legacy artifacts branch protection sees.
    const src = await loadConfigSources(cfg.cwd, cfg.configPath);
    enabled = src.config.ci.commitStatus;
    root = src.root;
  } catch {
    return 'skipped';
  }
  if (!enabled) return 'skipped';
  return sendStatus(ctx, prHead, verifyErrorStatus(cfg.code), env, fetchFn, w, hasLegacyArtifacts(root));
}

async function sendStatus(
  ctx: RepoContext,
  prHead: CommitSha,
  status: VerifyStatus,
  env: Env,
  fetchFn: FetchFn | undefined,
  w: Warnings,
  legacy: boolean,
): Promise<CommitStatusResult> {
  // The primary context decides the result; a legacy context still required
  // by branch protection is posted best-effort (its failure only warns).
  const postOne = async (context: string): Promise<CommitStatusResult> => {
    try {
      const r = await postVerifyStatus(ctx, prHead, status, runUrl(env), fetchFn, context);
      if (r === 'forbidden') {
        w.add(
          'STATUS_FORBIDDEN',
          `GitHub refused the \`${context}\` commit status (403)`,
          'The token cannot write commit statuses (missing `statuses: write`, or a fork PR).',
          'Add `statuses: write` to the workflow `permissions:` (or set `ci.commitStatus: false`).',
        );
      }
      return r;
    } catch (e) {
      w.add(
        'STATUS_POST_FAILED',
        `could not post the \`${context}\` commit status (${e instanceof Error ? e.message : String(e)})`,
        'The GitHub API call failed; a required check stays pending.',
        'Re-run the workflow.',
      );
      return 'failed';
    }
  };
  const contexts = statusContexts(legacy);
  const primary = await postOne(contexts[0] ?? VERIFY_STATUS_CONTEXT);
  for (const extra of contexts.slice(1)) await postOne(extra);
  return primary;
}
