/**
 * `specode ci` — GitHub Actions entrypoint.
 * check → card → single PR comment (canonical writer) → job summary → exit code.
 * Silence Until Ready: the comment is created (which notifies) only when the
 * card turns `ready` or `needs_human`; while auto-remediation is in progress
 * an existing card is edited in place and no new one is posted.
 * Step outputs (`$GITHUB_OUTPUT`): ok, tier, verdict, violations, automerge —
 * plus automerge_disarm when SPECODE_AUTOMERGE_DISARM=on.
 * On a `merge_group` event it certifies the queue commit, posts no comment and
 * honors the queued PR's `spec-change-approved` label (see ci-queue.ts).
 * The verdict and exit code always come from the pipeline: every GitHub or
 * summary failure after that point degrades to a coded warning.
 */

import { optString } from '../args.js';
import type { Locale } from '../../domain/locale.js';
import type { CardVerdict } from '../../domain/decision-card.js';
import type { CommitSha } from '../../domain/sha-discipline.js';
import type { CardState } from '../../domain/card-notify.js';
import type { RiskTier } from '../../domain/risk-tier.js';
import type { FetchFn } from '../../adapters/github.js';
import { CliError, failureFromError } from '../errors.js';
import type { CommandOutcome } from '../errors.js';
import type { JsonWarning } from '../json-schema.js';
import { prContext, readMergeGroupEvent, readPrEvent, repoTarget, Warnings } from './ci-env.js';
import { loadConfigSources } from '../pipeline.js';
import { forgeFromEnv, resolveForge } from '../../domain/forge.js';
import type { Forge } from '../../domain/forge.js';
import type { RepoContext } from '../../adapters/github-status.js';
import type { AutoMergeDisarmOutcome } from './ci-automerge.js';
import { queueApproval } from './ci-queue.js';
import { preparePr, reportErrorStatus } from './ci-publish.js';
import type { CommentAction, CommentStatus, CommitStatusResult } from './ci-publish.js';
import type { Violation } from '../../domain/types.js';
import { verifyAndPublish } from './ci-verify.js';
import type { CiRun } from './ci-verify.js';

export type { CommentAction, CommentStatus } from './ci-publish.js';

export interface CiResult {
  readonly verdict: CardVerdict;
  readonly exitCode: 0 | 1;
  readonly comment: CommentStatus;
  /** Notification state of the card (Silence Until Ready). */
  readonly cardState: CardState;
  /** Set when the comment step ran to completion (absent on failure or when posting is unavailable). */
  readonly commentAction?: CommentAction;
  readonly baseRef: string | null;
  readonly certifiedSha: CommitSha | null;
  readonly allowSpecChange: boolean;
  readonly riskTier: RiskTier;
  /** Tier-0 auto-merge gate (the `automerge` step output). */
  readonly autoMerge: boolean;
  /** Stale-reservation disarm (SPECODE_AUTOMERGE_DISARM=on); absent when the flag is off. */
  readonly autoMergeDisarm?: AutoMergeDisarmOutcome;
  /** The `specode/verify` commit status on the PR head. */
  readonly commitStatus: CommitStatusResult;
  /** The Decision Card markdown when forge is `none` (no comment is posted — the card travels with the job log). */
  readonly markdown?: string;
  readonly violations: readonly Violation[];
  readonly warnings: readonly JsonWarning[];
}

export interface CiDeps {
  readonly env?: Record<string, string | undefined>;
  readonly fetchFn?: FetchFn;
  /** Language of the Decision Card (detected once by the CLI; default English). */
  readonly locale?: Locale;
}

export async function cmdCi(
  options: Record<string, string | boolean | undefined>,
  deps: CiDeps = {},
): Promise<CommandOutcome<CiResult>> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const env = deps.env ?? process.env;
  const locale = deps.locale ?? 'en';
  const w = new Warnings(env);

  // Resolve the forge before any GitHub wiring: forge:none never touches
  // the GitHub env or API — the Decision Card goes to stdout instead of a
  // comment, so any CI system can gate on the exit code.
  const envForge = forgeFromEnv(env);
  let configured: Forge = 'github';
  try {
    configured = (await loadConfigSources(cwd, optString(options, 'config'))).config.forge;
  } catch {
    // A config that fails to load is reported by the pipeline path below;
    // the env's forge intent applies either way.
  }
  const resolved = resolveForge(configured, envForge);
  const forge: Forge = resolved.forge;
  if (resolved.warning !== undefined) w.add(resolved.warning.code, resolved.warning.message, resolved.warning.why, resolved.warning.fix);

  // forge:none disables publishing, not the security context: on GitHub
  // Actions the event payload still supplies base/head SHAs, so a PR-controlled
  // config cannot empty the diff. Outside GitHub no GitHub env is read.
  const readGitHubEvent = forge === 'github' || env['GITHUB_ACTIONS'] === 'true';
  const pr = readGitHubEvent ? await readPrEvent(env) : null;
  // A merge-queue run certifies the queue commit; it has no PR to comment on.
  const queue = readGitHubEvent && pr === null ? await readMergeGroupEvent(env) : null;
  // An explicit --base always wins over the event's base SHA.
  const baseRef = optString(options, 'base') ?? pr?.baseSha ?? queue?.baseSha ?? null;
  const certifiedSha = pr?.headSha ?? queue?.headSha ?? null;

  const target = prContext(env, pr);
  // SPECODE_CI_COMMENT=off: verdict and step outputs only (a second workflow must not post a second card).
  const commentOff = forge === 'none' || (env['SPECODE_CI_COMMENT'] ?? env['CODESPEC_CI_COMMENT']) === 'off';
  if (pr !== null && 'missing' in target && !commentOff) {
    w.add('COMMENT_SKIPPED', `cannot post the Decision Card: ${target.missing}`, 'Posting needs GITHUB_REPOSITORY=owner/repo and GITHUB_TOKEN.', 'Pass `GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}` in the step env.');
  }
  const ctx = 'ctx' in target && !commentOff ? target.ctx : null;
  const statusCtx: RepoContext | null = ctx ?? (queue !== null && !commentOff ? repoTarget(env) : null);
  let allowSpecChange = options['allow-spec-change'] === true;
  let scan: CiRun['scan'] = null;
  if (ctx !== null && certifiedSha !== null) {
    const prep = await preparePr(ctx, certifiedSha, deps.fetchFn, w, locale);
    allowSpecChange = allowSpecChange || prep.approved;
    scan = prep.scan;
  }
  // Merge queue: only the label of the one PR the merge group names, and only for that PR's diff.
  const queued = queue !== null && !commentOff && !allowSpecChange ? await queueApproval(queue, baseRef, env, deps.fetchFn) : null;
  allowSpecChange = allowSpecChange || queued?.approved === true;
  const queueWithoutContext = queue !== null && !commentOff && statusCtx === null;
  const run: CiRun = { options, cwd, env, w, pr, ctx, statusCtx, queueWithoutContext, queued, scan, baseRef, certifiedSha, allowSpecChange, commentOff, forge, fetchFn: deps.fetchFn, locale };
  try {
    return { result: await verifyAndPublish(run) };
  } catch (e) {
    // Every way out before a verdict posts `error`, so a required check never waits forever.
    const f = failureFromError(e, true);
    const configPath = optString(options, 'config');
    await reportErrorStatus({ cwd, configPath, code: f?.code ?? 'CI_FAILED' }, statusCtx, certifiedSha, env, deps.fetchFn, w);
    if (f !== null) throw new CliError(f);
    throw e;
  }
}
