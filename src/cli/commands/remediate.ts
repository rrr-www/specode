/**
 * `specode remediate` — bounded auto-remediation loop (deep path).
 * Each iteration re-runs the pipeline, asks the LLM for exact-match edits,
 * and applies them only when the WHOLE patch is in scope. The circuit breaker
 * (`maxAttempts` cap, or the same violation signature twice in a row)
 * escalates as REMEDIATION_STUCK. A present-but-invalid state file fails
 * closed. Every LLM call shares one per-run budget from `specode.yaml`.
 * Files and state live under the specode root (the config's directory), and
 * governance files (config, presets, lock, CI) are never shown to the LLM.
 * With `--base` every check in the loop diffs the merge base against the
 * WORKING TREE, so the re-check sees the edits just applied. Once the LLM
 * returned a patch, the attempt is recorded on every path out of the
 * iteration (see remediate-apply.ts for the all-or-nothing write).
 */

import { loadConfigSources, runPipeline, specMatcher } from '../pipeline.js';
import { optString } from '../args.js';
import { errorOutcome } from '../errors.js';
import type { CliIssue } from '../errors.js';
import {
  appendAttempt,
  decideNext,
  filterRemediableEdits,
  isFrozenForRemediation,
  violationSignature,
} from '../../domain/remediation.js';
import type { RemediationAttempt } from '../../domain/remediation.js';
import { generateFixes } from '../../adapters/llm-remediation.js';
import type { FixRequest, LlmFixResult } from '../../adapters/llm-remediation.js';
import { LlmBudget } from '../../adapters/llm-transport.js';
import type { FallbackReason, LlmCallOptions } from '../../adapters/llm-transport.js';
import { readRepoFileNoFollow } from '../../adapters/repo-file.js';
import { auditHints } from '../../domain/audit.js';
import { EMPTY_COMMIT_SHA } from '../../domain/sha-discipline.js';
import type { Violation } from '../../domain/types.js';
import { codedFailure } from './coded-error.js';
import { changedSinceHead, loadAuditState } from './audit.js';
import { applyEditsAtomically } from './remediate-apply.js';
import { printUnsafeState } from './state-store.js';
import type { RepoFileWriter } from './remediate-apply.js';
import {
  NOTHING_EDITABLE,
  invalidStateViolation,
  llmCapHit,
  llmWasNotCalled,
  loadState,
  recordHalt,
  stuckViolation,
  writeState,
} from './remediate-state.js';

export { REMEDIATE_FILE, llmWasNotCalled } from './remediate-state.js';

export interface RemediateResult {
  readonly status: 'clean' | 'stuck' | 'open';
  readonly exitCode: 0 | 1;
  readonly attempts: readonly RemediationAttempt[];
  readonly violations: readonly Violation[];
  readonly editsApplied: number;
  /** Why the LLM produced no patch this run (e.g. run_budget_exceeded). */
  readonly llmFallbackReason?: FallbackReason;
  /** Detail for a cap denial, e.g. which `llm.*` limit was hit. */
  readonly llmFallbackDetail?: string;
}

type Fixer = (req: FixRequest, env: Record<string, string | undefined>, options?: LlmCallOptions) => Promise<LlmFixResult>;

export interface RemediateDeps {
  generateFixesImpl?: Fixer;
  env?: Record<string, string | undefined>;
  /** Test seam for the patch writer (default: no-follow overwrite of a regular repo file). */
  writeFileImpl?: RepoFileWriter;
}

export async function cmdRemediate(
  options: Record<string, string | boolean | undefined>,
  deps: RemediateDeps = {},
): Promise<{
  result?: RemediateResult;
  error?: string;
  /** Machine code of a coded failure (BASE_REF_EMPTY, REMEDIATION_APPLY_FAILED, STATE_FILE_UNSAFE, …). */
  code?: string;
  issues?: readonly CliIssue[];
  /** GitError code (REF_NOT_FOUND, …) — rendered with the same Why/Fix as `check`. */
  gitError?: string;
}> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const configPath = optString(options, 'config');
  const env = deps.env ?? process.env;
  const fixer: Fixer = deps.generateFixesImpl ?? generateFixes;
  const allowSpecChange = options['allow-spec-change'] === true;
  let editsApplied = 0;

  try {
    // Every pipeline path is relative to the specode root, not `cwd`.
    const { root, governancePaths } = await loadConfigSources(cwd, configPath);
    const { state: loaded, path: statePath } = loadState(root);
    let attempts: readonly RemediationAttempt[] = loaded?.attempts ?? [];
    let budget: LlmBudget | undefined;
    // Read once: the audit is about the commit, not about the edits this loop applies.
    const audit = loadAuditState(root);
    printUnsafeState(audit.unsafe);

    for (;;) {
      // Merge base → working tree: committed, uncommitted and untracked changes alike.
      // Same acknowledgment as `ci` (the `spec-change-approved` label), so both see the same active set.
      const pipeline = await runPipeline({ cwd, configPath, baseRef: optString(options, 'base'), includeWorktree: true, allowSpecChange });
      const { maxAttempts, maxEditsPerRun } = pipeline.config.remediation;
      const isSpec = specMatcher(pipeline.config);
      const active = pipeline.violations.filter((v) => v.acknowledged !== true);
      const headSha = pipeline.headSha ?? EMPTY_COMMIT_SHA;

      if (active.length === 0) {
        // An invalid state file stays as it is for a human — never reset it.
        if (loaded !== null) writeState(root, []);
        return { result: { status: 'clean', exitCode: 0, attempts: [], violations: [], editsApplied } };
      }
      if (loaded === null) {
        // Fail closed: keep the invalid file for a human, make no LLM call.
        return { result: { status: 'stuck', exitCode: 1, attempts: [], violations: [invalidStateViolation(statePath), ...active], editsApplied } };
      }

      const signature = violationSignature(active);
      let recorded = false;
      const record = (outcome: RemediationAttempt['outcome']): void => {
        recorded = true;
        attempts = appendAttempt(attempts, { sha: headSha, signature, outcome, at: new Date().toISOString() });
        writeState(root, attempts);
      };
      const open = (
        violations: readonly Violation[],
        extra: { llmFallbackReason?: FallbackReason; llmFallbackDetail?: string } = {},
      ): { result: RemediateResult } => ({
        result: { status: 'open' as const, exitCode: 1 as const, attempts, violations, editsApplied, ...extra },
      });

      if (decideNext(attempts, signature, maxAttempts) === 'stuck') {
        record('stuck');
        const stuck = stuckViolation(
          'The attempt cap was reached or the same violation signature repeated — automated fixes are not converging.',
        );
        return { result: { status: 'stuck', exitCode: 1, attempts, violations: [stuck, ...active], editsApplied } };
      }

      // Spec and governance files are never sent to the LLM, so they are never on the edit allow-list.
      const shown = active.flatMap((v) => (v.file !== undefined && !isFrozenForRemediation(v.file, isSpec, governancePaths) ? [v.file as string] : []));
      // Never read through symlinks: their target could be outside the repo.
      const contents = [...new Set(shown)].flatMap((p) => {
        const content = readRepoFileNoFollow(root, p);
        return content === null ? [] : [{ path: p, content }];
      });
      if (contents.length === 0) {
        // No file may be shown, so no edit could pass the allow-list: do not pay for a call and
        // leave the breaker's attempts untouched. The halt record tells `ci` the loop has ended.
        await recordHalt(cwd, root, loaded, attempts, { sha: headSha, signature, reason: 'nothing_editable' });
        return { result: { status: 'stuck', exitCode: 1, attempts, violations: [NOTHING_EDITABLE, ...active], editsApplied } };
      }

      budget ??= new LlmBudget(pipeline.config.llm);
      const res = await fixer(
        {
          violations: [
            ...active.map((v) => ({
              code: v.code,
              ...(v.file !== undefined ? { file: v.file as string } : {}),
              ...(v.line !== undefined ? { line: v.line } : {}),
              message: v.message,
              fix: v.fix,
            })),
            // Lines are those of the audited HEAD: none for a file changed since (incl. by an earlier iteration).
            ...auditHints(audit.audit, headSha, new Set(contents.map((c) => c.path)), audit.audit === null ? new Set() : await changedSinceHead(root)),
          ],
          files: contents,
        },
        env,
        { budget },
      );

      if (res.status !== 'ok') {
        // No request was sent (no key, bad config, budget denial): nothing was
        // tried, so the breaker's attempt count and signature history stay untouched.
        if (!llmWasNotCalled(res.reason)) record('no_fix');
        const detail = budget.lastDenial;
        const capHit = llmCapHit(res.reason);
        // The caps stopped the loop before it changed anything this run: record a halt (not an
        // attempt) so `ci` notifies a human. After an applied fix the pushed fix re-runs the loop.
        if (capHit && editsApplied === 0) await recordHalt(cwd, root, loaded, attempts, { sha: headSha, signature, reason: 'budget_exhausted' });
        return open(active, {
          llmFallbackReason: res.reason,
          ...(capHit && detail !== undefined ? { llmFallbackDetail: detail } : {}),
        });
      }
      // The call was made (and billed): from here on EVERY way out of this
      // iteration records one attempt, so a failing step cannot be retried forever.
      try {
        if (res.edits.length === 0) {
          record('no_fix');
          return open(active);
        }

        // Scope-check the WHOLE patch (not just the capped prefix); one
        // out-of-scope edit rejects all of it — no partial application.
        const { allowed, rejected } = filterRemediableEdits(res.edits, isSpec, {
          // The model may only touch files it was actually sent (a file left out for size was never shown).
          allowedPaths: new Set(res.sentFiles ?? contents.map((c) => c.path)),
          governancePaths,
        });
        if (rejected.length > 0) {
          record('rejected');
          return open([...active, ...rejected]);
        }

        const outcome = applyEditsAtomically(root, allowed.slice(0, maxEditsPerRun), deps.writeFileImpl);
        if (!outcome.ok) {
          record('not_applied');
          return codedFailure(
            'REMEDIATION_APPLY_FAILED',
            `could not write ${outcome.file} (${outcome.reason}); the patch was rolled back and the attempt was recorded`,
            `${outcome.file}:1`,
            'A patch is applied to all of its files or to none; the LLM call already happened, so it counts as an attempt and the same violations will not trigger another call.',
            `Make ${outcome.file} writable by the current user (or fix the violations manually), then re-run \`specode remediate\`.`,
          );
        }
        editsApplied += outcome.applied;
        if (outcome.applied === 0) {
          // Every anchor missed (or the file was skipped): no progress.
          record('not_applied');
          return open(active);
        }
        record('applied');
        // Loop: re-run the pipeline against the patched tree.
      } catch (e) {
        if (!recorded) record('not_applied');
        throw e;
      }
    }
  } catch (e) {
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
