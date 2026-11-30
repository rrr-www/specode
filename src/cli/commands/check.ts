/**
 * `specode check` — full deterministic verification over the diff.
 * Exit codes: 0 pass (or mode=observe) / 1 violations (enforce) / 2 error.
 */

import { runPipeline, LOCK_FILE } from '../pipeline.js';
import { optString } from '../args.js';
import { errorOutcome } from '../errors.js';
import { sanitize } from '../formatter.js';
import type { CliIssue } from '../errors.js';
import type { PipelineResult } from '../pipeline.js';
import type { SpecodeConfig } from '../../domain/config.js';
import { isGovernanceViolation } from '../../domain/spec-lock.js';
import type { Violation } from '../../domain/types.js';
import { printUnsafeState } from './state-store.js';

export interface CheckResult {
  readonly pipeline: PipelineResult;
  /** Suggested process exit code. */
  readonly exitCode: 0 | 1;
}

export function exitCodeFor(result: {
  violations: readonly Violation[];
  config: { mode: SpecodeConfig['mode'] };
}): 0 | 1 {
  const active = result.violations.filter((v) => v.acknowledged !== true);
  if (active.length === 0) return 0;
  // A PR controls its own specode.yaml: `mode`/`riskTiers` edits must never
  // defuse the governance violation that flags the edit itself.
  if (active.some(isGovernanceViolation)) return 1;
  return result.config.mode === 'enforce' ? 1 : 0;
}

export async function cmdCheck(
  options: Record<string, string | boolean | undefined>,
): Promise<{
  result?: CheckResult;
  error?: string;
  /** Machine code of a coded pipeline error (e.g. BASE_REF_EMPTY). */
  code?: string;
  issues?: readonly CliIssue[];
  gitError?: string;
}> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  try {
    const pipeline = await runPipeline({
      cwd,
      configPath: optString(options, 'config'),
      baseRef: optString(options, 'base'),
      allowSpecChange: options['allow-spec-change'] === true,
      boundaryAll: options['all'] === true,
      // Card-only data (line counts, mutation report) stays off the fast path.
      includeCardData: false,
    });
    // An invalid lock is a blocking violation already; only a truly absent
    // lock gets the "run specode lock" hint.
    if (pipeline.specFiles.length > 0 && pipeline.manifestState.status === 'absent') {
      process.stderr.write(
        `warning: ${pipeline.specFiles.length} spec file(s) match specPaths but ${LOCK_FILE} is missing — run \`specode lock\` to pin them.\n`,
      );
    }
    for (const p of pipeline.uncoveredSpecFiles) {
      process.stderr.write(
        `warning: ${sanitize(p)} looks like a spec file but is not covered by specPaths — cover it in specode.yaml or move it under a covered path.\n`,
      );
    }
    printUnsafeState(pipeline.unsafeStateFiles);
    return { result: { pipeline, exitCode: exitCodeFor(pipeline) } };
  } catch (e) {
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
