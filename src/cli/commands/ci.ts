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

import { runPipeline } from '../pipeline.js';
import type { PipelineResult } from '../pipeline.js';
import { hasLegacyArtifacts } from '../pipeline-io.js';
import { optString } from '../args.js';
import type { Locale } from '../../domain/locale.js';
import { loadAuditState } from './audit.js';
import { buildCardInput, loadRemediationState, resolveLlmSpec, unsafeRemediation } from './card.js';
import { cardVerdict, remediationSummary, renderDecisionCard } from '../../domain/decision-card.js';
import type { CardVerdict } from '../../domain/decision-card.js';
import { verifyShaDiscipline } from '../../domain/sha-discipline.js';
import type { CommitSha, ShaDisciplineResult } from '../../domain/sha-discipline.js';
import { attemptsForCommit, classifyCardState, loopStatus, readCardState, stampCardState } from '../../domain/card-notify.js';
import type { CardState } from '../../domain/card-notify.js';
import { violationSignature } from '../../domain/remediation.js';
import { tier0AutoMergeAllowed } from '../../domain/tier0-gate.js';
import type { RiskTier } from '../../domain/risk-tier.js';
import type { CardScan, FetchFn, PrContext } from '../../adapters/github.js';
import { getCommitParents } from '../../adapters/git-parents.js';
import { CliError, failureFromError } from '../errors.js';
import type { CommandOutcome } from '../errors.js';
import type { JsonWarning } from '../json-schema.js';
import { appendSummary, prContext, readMergeGroupEvent, readPrEvent, repoTarget, Warnings } from './ci-env.js';
import type { PrEvent } from './ci-env.js';
import type { RepoContext } from '../../adapters/github-status.js';
import { warnAutoRemediation, warnUnsafeState, writeOutputs } from './ci-output.js';
import { exitCodeFor } from './check.js';
import { haltApplies } from './remediate-state.js';
import { autoMergeDisarmEnabled, disarmStaleAutoMerge } from './ci-automerge.js';
import type { AutoMergeDisarmOutcome } from './ci-automerge.js';
import { queueApproval, warnQueueApproval } from './ci-queue.js';
import type { QueueApproval } from './ci-queue.js';
import { postCard, preparePr, reportErrorStatus, reportVerifyStatus } from './ci-publish.js';
import type { CommentAction, CommentStatus, CommitStatusResult, Posted } from './ci-publish.js';
import type { Violation } from '../../domain/types.js';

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
  readonly violations: readonly Violation[];
  readonly warnings: readonly JsonWarning[];
}

export interface CiDeps {
  readonly env?: Record<string, string | undefined>;
  readonly fetchFn?: FetchFn;
  /** Language of the Decision Card (detected once by the CLI; default English). */
  readonly locale?: Locale;
}

/** Swap in the CI-level SHA result (checked HEAD vs PR head) — violations follow. */
function withSha(p: PipelineResult, sha: ShaDisciplineResult): PipelineResult {
  const old = new Set<Violation>(p.sha.violations);
  return { ...p, sha, violations: [...p.violations.filter((v) => !old.has(v)), ...sha.violations] };
}

export async function cmdCi(
  options: Record<string, string | boolean | undefined>,
  deps: CiDeps = {},
): Promise<CommandOutcome<CiResult>> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const env = deps.env ?? process.env;
  const locale = deps.locale ?? 'en';
  const w = new Warnings(env);
  const pr = await readPrEvent(env);
  // A merge-queue run certifies the queue commit; it has no PR to comment on.
  const queue = pr === null ? await readMergeGroupEvent(env) : null;
  // An explicit --base always wins over the event's base SHA.
  const baseRef = optString(options, 'base') ?? pr?.baseSha ?? queue?.baseSha ?? null;
  const certifiedSha = pr?.headSha ?? queue?.headSha ?? null;

  const target = prContext(env, pr);
  // SPECODE_CI_COMMENT=off: verdict and step outputs only (a second workflow must not post a second card).
  const commentOff = (env['SPECODE_CI_COMMENT'] ?? env['CODESPEC_CI_COMMENT']) === 'off';
  if (pr !== null && 'missing' in target && !commentOff) {
    w.add('COMMENT_SKIPPED', `cannot post the Decision Card: ${target.missing}`, 'Posting needs GITHUB_REPOSITORY=owner/repo and GITHUB_TOKEN.', 'Pass `GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}` in the step env.');
  }
  const ctx = 'ctx' in target && !commentOff ? target.ctx : null;
  const statusCtx: RepoContext | null = ctx ?? (queue !== null && !commentOff ? repoTarget(env) : null);
  let allowSpecChange = options['allow-spec-change'] === true;
  let scan: CardScan | null = null;
  if (ctx !== null && certifiedSha !== null) {
    const prep = await preparePr(ctx, certifiedSha, deps.fetchFn, w, locale);
    allowSpecChange = allowSpecChange || prep.approved;
    scan = prep.scan;
  }
  // Merge queue: only the label of the one PR the merge group names, and only for that PR's diff.
  const queued = queue !== null && !commentOff && !allowSpecChange ? await queueApproval(queue, baseRef, env, deps.fetchFn) : null;
  allowSpecChange = allowSpecChange || queued?.approved === true;
  const queueWithoutContext = queue !== null && !commentOff && statusCtx === null;
  const run: CiRun = { options, cwd, env, w, pr, ctx, statusCtx, queueWithoutContext, queued, scan, baseRef, certifiedSha, allowSpecChange, commentOff, fetchFn: deps.fetchFn, locale };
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

interface CiRun {
  readonly options: Record<string, string | boolean | undefined>;
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly w: Warnings;
  readonly pr: PrEvent | null;
  readonly ctx: PrContext | null;
  readonly statusCtx: RepoContext | null;
  /** A merge-queue run that cannot post the status (no GITHUB_TOKEN / GITHUB_REPOSITORY). */
  readonly queueWithoutContext: boolean;
  /** Merge-queue approval lookup (null outside the queue, or when it was not needed). */
  readonly queued: QueueApproval | null;
  readonly scan: CardScan | null;
  readonly baseRef: string | null;
  readonly certifiedSha: CommitSha | null;
  readonly allowSpecChange: boolean;
  readonly commentOff: boolean;
  readonly fetchFn: FetchFn | undefined;
  readonly locale: Locale;
}

/** check → card → comment → outputs → commit status; throws before the status on any failure. */
async function verifyAndPublish(r: CiRun): Promise<CiResult> {
  const { options, cwd, env, w, pr, ctx, scan, baseRef, certifiedSha, allowSpecChange, commentOff } = r;
  // A stale auto-merge reservation is cleared first — before the pipeline can
  // fail early and skip it — inside the required job, so a merge can never
  // outrun the disarm. factory.tier0AutoMerge only gates NEW reservations; the
  // disarm flag alone decides whether an old one is checked and cleared.
  const autoMergeDisarm = autoMergeDisarmEnabled(env)
    ? pr !== null
      ? await disarmStaleAutoMerge({ env, pr, w, fetchFn: r.fetchFn })
      : 'skipped'
    : undefined;
  let pipeline = await runPipeline({
    cwd,
    configPath: optString(options, 'config'),
    baseRef: baseRef ?? undefined,
    allowSpecChange,
    boundaryAll: options['all'] === true,
  });
  warnQueueApproval(r.queued, pipeline.specLock?.violations ?? [], w);
  // Same violation set `specode remediate` fingerprints (before the CI-only SHA swap).
  const loopSignature = violationSignature(pipeline.violations.filter((v) => v.acknowledged !== true));
  if (certifiedSha !== null && pipeline.headSha !== null) {
    const sha = verifyShaDiscipline({
      headSha: pipeline.headSha,
      certifiedSha,
      existingCardSha: scan?.candidates[0]?.sha ?? null,
      headParents: await getCommitParents(cwd, pipeline.headSha),
    });
    pipeline = withSha(pipeline, sha);
  }

  const { spec } = await resolveLlmSpec(pipeline, env, options['no-llm'] === true);
  const shas = [certifiedSha, pipeline.headSha];
  const loaded = await loadRemediationState(pipeline.root);
  const { attempts, corrupt } = loaded;
  const audit = loadAuditState(pipeline.root);
  warnUnsafeState([...pipeline.unsafeStateFiles, ...unsafeRemediation(loaded), ...audit.unsafe], w);
  const input = {
    ...buildCardInput(pipeline, spec, {
      remediation: remediationSummary(attempts, shas),
      audit: audit.audit,
      ...(certifiedSha !== null ? { certifiedSha } : {}),
    }),
    locale: r.locale,
  };
  const verdict = cardVerdict(input);
  const prev = scan?.candidates[0];
  const prevState = prev === undefined ? null : readCardState(prev.body);
  const loop = loopStatus({
    auto: pipeline.config.remediation.auto,
    attempts,
    shas,
    currentSignature: loopSignature,
    maxAttempts: pipeline.config.remediation.maxAttempts,
    stateCorrupt: corrupt,
    previousFailedSameCommit:
      prev !== undefined && (prevState === 'in_progress' || prevState === 'needs_human') && shas.some((s) => s !== null && s === prev.sha),
    halted: await haltApplies(cwd, loaded.halt, shas, loopSignature),
  });
  const cardState = classifyCardState(verdict, loop === 'in_progress');
  if (pipeline.config.remediation.auto && !commentOff && verdict !== 'pass' && verdict !== 'stuck') {
    warnAutoRemediation(loop, attemptsForCommit(attempts, shas), w);
  }
  const markdown = stampCardState(renderDecisionCard(input), cardState);

  const posted: Posted = ctx !== null ? await postCard(ctx, markdown, cardState, scan, r.fetchFn, w) : { comment: 'skipped' };
  if (posted.comment !== 'created' && posted.comment !== 'updated') await appendSummary(env, markdown, w);

  const exitCode = exitCodeFor(pipeline);
  const autoMerge = tier0AutoMergeAllowed({
    enabled: pipeline.config.factory.tier0AutoMerge,
    pullRequest: pr !== null,
    riskTier: pipeline.risk.tier,
    verdict,
    exitCode,
    violations: pipeline.violations.length,
    filesChanged: pipeline.diff.files.length,
    filesOutsideRoot: pipeline.outsideRootPaths.length,
    certified: input.certifiedSha !== null,
  });
  const outputs = {
    ok: exitCode === 0,
    tier: pipeline.risk.tier,
    verdict,
    violations: pipeline.violations.length,
    automerge: autoMerge,
    // The disarm result is a step output too: the workflow's required check
    // fails a same-repository PR when this is missing or not a confirmed state.
    ...(autoMergeDisarm !== undefined ? { automerge_disarm: autoMergeDisarm } : {}),
  };
  await writeOutputs(env, outputs, w);
  if (r.queueWithoutContext && pipeline.config.ci.commitStatus && (env['SPECODE_CI_STATUS'] ?? env['CODESPEC_CI_STATUS']) !== 'off') {
    w.add('STATUS_SKIPPED', 'cannot post the `specode/verify` status on the merge-queue commit: GITHUB_TOKEN or GITHUB_REPOSITORY is missing', 'A required `specode/verify` check waits for this status; without it the queue entry stays pending.', 'Pass `GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}` in the step env of the merge-queue workflow.');
  }
  const commitStatus = await reportVerifyStatus(pipeline.config.ci.commitStatus, r.statusCtx, certifiedSha, {
    exitCode,
    certifiedSha: input.certifiedSha,
    verdict,
    tier: pipeline.risk.tier,
    // Acknowledged violations do not fail the gate, so they are not counted against it.
    violations: pipeline.violations.filter((v) => v.acknowledged !== true).length,
  }, env, r.fetchFn, w, hasLegacyArtifacts(pipeline.root));

  return {
    verdict,
    exitCode,
    comment: posted.comment,
    cardState,
    ...(posted.action !== undefined ? { commentAction: posted.action } : {}),
    baseRef,
    certifiedSha: input.certifiedSha,
    allowSpecChange,
    riskTier: pipeline.risk.tier,
    autoMerge,
    ...(autoMergeDisarm !== undefined ? { autoMergeDisarm } : {}),
    commitStatus,
    violations: pipeline.violations,
    warnings: w.list,
  };
}
