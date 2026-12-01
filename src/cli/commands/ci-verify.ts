/**
 * The `specode ci` verify-and-publish sequence: pipeline run → SHA
 * discipline → Decision Card → single PR comment → step outputs →
 * `specode/verify` commit status. Called by cmdCi after the event
 * wiring in ci.ts; throws before the status is reported on any failure.
 */

import { runPipeline } from '../pipeline.js';
import type { PipelineResult } from '../pipeline.js';
import { hasLegacyArtifacts } from '../pipeline-io.js';
import { optString } from '../args.js';
import type { Locale } from '../../domain/locale.js';
import { loadAuditState } from './audit.js';
import { buildCardInput, loadRemediationState, resolveLlmSpec, unsafeRemediation } from './card.js';
import { cardVerdict, remediationSummary, renderDecisionCard } from '../../domain/decision-card.js';
import { verifyShaDiscipline } from '../../domain/sha-discipline.js';
import type { CommitSha, ShaDisciplineResult } from '../../domain/sha-discipline.js';
import { attemptsForCommit, classifyCardState, loopStatus, readCardState, stampCardState } from '../../domain/card-notify.js';
import { violationSignature } from '../../domain/remediation.js';
import { tier0AutoMergeAllowed } from '../../domain/tier0-gate.js';
import type { CardScan, FetchFn, PrContext } from '../../adapters/github.js';
import { getCommitParents } from '../../adapters/git-parents.js';
import { appendSummary, Warnings } from './ci-env.js';
import type { PrEvent } from './ci-env.js';
import type { RepoContext } from '../../adapters/github-status.js';
import { warnAutoRemediation, warnUnsafeState, writeOutputs } from './ci-output.js';
import { exitCodeFor } from './check.js';
import { haltApplies } from './remediate-state.js';
import { autoMergeDisarmEnabled, disarmStaleAutoMerge } from './ci-automerge.js';
import { warnQueueApproval } from './ci-queue.js';
import type { QueueApproval } from './ci-queue.js';
import { postCard, reportVerifyStatus } from './ci-publish.js';
import type { Posted } from './ci-publish.js';
import type { Violation } from '../../domain/types.js';
import type { CiResult } from './ci.js';
import type { Forge } from '../../domain/forge.js';

export interface CiRun {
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
  /** The forge `ci` publishes to; `none` sends the Decision Card to stdout. */
  readonly forge: Forge;
  readonly fetchFn: FetchFn | undefined;
  readonly locale: Locale;
}

/** Swap in the CI-level SHA result (checked HEAD vs PR head) — violations follow. */
function withSha(p: PipelineResult, sha: ShaDisciplineResult): PipelineResult {
  const old = new Set<Violation>(p.sha.violations);
  return { ...p, sha, violations: [...p.violations.filter((v) => !old.has(v)), ...sha.violations] };
}

/** check → card → comment → outputs → commit status; throws before the status on any failure. */
export async function verifyAndPublish(r: CiRun): Promise<CiResult> {
  const { options, cwd, env, w, pr, ctx, scan, baseRef, certifiedSha, allowSpecChange, commentOff } = r;
  // A stale auto-merge reservation is cleared first — before the pipeline can
  // fail early and skip it — inside the required job, so a merge can never
  // outrun the disarm. factory.tier0AutoMerge only gates NEW reservations; the
  // disarm flag alone decides whether an old one is checked and cleared.
  const autoMergeDisarm = autoMergeDisarmEnabled(env) && r.forge === 'github'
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
  if (r.forge !== 'none' && posted.comment !== 'created' && posted.comment !== 'updated') await appendSummary(env, markdown, w);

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
  if (r.forge !== 'none') await writeOutputs(env, outputs, w);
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
    // forge:none posts no comment — the card travels with the job log (stdout / --json).
    ...(r.forge === 'none' ? { markdown } : {}),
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
