/**
 * Shared check pipeline: config → git diff → risk → escape hatches →
 * spec lock → SHA discipline → aggregated violations.
 * Every path is relative to the specode root (the config file's directory),
 * so running from a subdirectory or a monorepo package behaves as at the root.
 * Input loading lives in pipeline-load.ts, the checks in pipeline-checks.ts.
 */

import type { SpecodeConfig } from '../domain/config.js';
import type { ParsedDiff } from '../domain/diff-parser.js';
import type { RiskResult } from '../domain/risk-tier.js';
import type { BoundaryViolation } from '../domain/boundary.js';
import type { SpecLockManifest, SpecLockResult } from '../domain/spec-lock.js';
import type { CommitSha, ShaDisciplineResult } from '../domain/sha-discipline.js';
import type { MutationReportFile } from '../domain/mutation.js';
import type { EvidenceFile } from '../domain/evidence.js';
import type { SpecWeakeningReport } from '../domain/spec-weakening.js';
import type { DocLinkViolation, DocRef } from '../domain/doc-link.js';
import type { PosixPath, Violation } from '../domain/types.js';
import type { ManifestState, UnsafeStateFile } from './pipeline-io.js';
import type { ConfigSources } from './config-sources.js';
import { loadPipelineInputs } from './pipeline-load.js';
import { evaluateChecks } from './pipeline-checks.js';

export {
  CONFIG_FILE,
  EVIDENCE_FILE,
  LEGACY_CONFIG_FILE,
  LEGACY_LOCK_FILE,
  LOCK_FILE,
  MUTATION_REPORT_FILE,
  PipelineError,
  buildSpecEntries,
  listRepoFiles,
  loadEvidence,
  loadManifest,
  loadManifestState,
  loadMutationReport,
  readStateText,
  resolveSpecFiles,
  writeTextFile,
} from './pipeline-io.js';
export type { ManifestState, UnsafeStateFile } from './pipeline-io.js';
export { loadConfig, loadConfigSources } from './config-sources.js';
export type { ConfigSources } from './config-sources.js';
export { specMatcher } from './pipeline-load.js';

export interface PipelineResult {
  readonly config: SpecodeConfig;
  /** Specode root (directory of the config file). */
  readonly root: string;
  readonly headSha: CommitSha | null;
  readonly diff: ParsedDiff;
  /** Paths the git diff touched outside the specode root (`../…`): changed, but not verified. */
  readonly outsideRootPaths: readonly PosixPath[];
  readonly risk: RiskResult;
  readonly escapeViolations: readonly Violation[];
  /** SLOP violations (empty unless `slop.rules` is configured — opt-in). */
  readonly slopViolations: readonly Violation[];
  readonly boundaryViolations: readonly BoundaryViolation[];
  readonly evidenceViolations: readonly Violation[];
  /** SPEC_IMPL_COUPLED (empty unless `specSeparation: tier2`). */
  readonly specSeparationViolations: readonly Violation[];
  readonly specLock: SpecLockResult | null;
  readonly manifest: SpecLockManifest | null;
  readonly manifestState: ManifestState;
  readonly mutationReport: MutationReportFile | null;
  /** Mutated sources still matching the report's recorded hashes (undefined unless the report records sources). */
  readonly mutationSourceMatches: ReadonlySet<string> | undefined;
  readonly evidence: EvidenceFile | null;
  /** `.specode` state files that were refused, not read (symlink / special file): treated as invalid. */
  readonly unsafeStateFiles: readonly UnsafeStateFile[];
  readonly specFiles: readonly PosixPath[];
  readonly changedSpecFiles: readonly PosixPath[];
  /** Spec-looking paths added or renamed in the diff that specPaths does not cover (advisory, never a violation). */
  readonly uncoveredSpecFiles: readonly PosixPath[];
  readonly addedTestNames: readonly string[];
  /** Advisory spec-weakening signals; null when no spec file changed (optional for hand-built results). */
  readonly specWeakening?: SpecWeakeningReport | null;
  /** DOC_LINK violations (empty unless `docLinks` is configured; optional for hand-built results). */
  readonly docLinkViolations?: readonly DocLinkViolation[];
  /** Verified doc→code references for the advisory card section (optional for hand-built results). */
  readonly docRefs?: readonly DocRef[];
  readonly sha: ShaDisciplineResult;
  readonly violations: readonly Violation[];
  readonly durationMs: number;
  readonly fileLineCounts: ReadonlyMap<string, number>;
  /** Spec files verified to exist on disk (the tracked listing alone can include deleted-but-staged paths). */
  readonly existingSpecFiles: ReadonlySet<string>;
}

export interface PipelineOptions {
  readonly cwd: string;
  readonly configPath?: string | undefined;
  readonly baseRef?: string | undefined;
  /**
   * With `baseRef`: diff the merge base against the WORKING TREE (committed +
   * uncommitted + untracked) instead of `base...HEAD`. For `remediate`, whose
   * re-check must see the edits it just applied. No effect without `baseRef`.
   */
  readonly includeWorktree?: boolean | undefined;
  readonly allowSpecChange?: boolean | undefined;
  /** Config already loaded by the caller (read once: no second, possibly different, read). */
  readonly sources?: ConfigSources | undefined;
  /** Scan all governed files for boundary rules (default: changed only). */
  readonly boundaryAll?: boolean | undefined;
  /** For CI: SHA the card was previously posted for (stale detection). */
  readonly existingCardSha?: CommitSha | null | undefined;
  /**
   * Load what only the Decision Card needs (line counts, mutation report,
   * evidence records). Default true; `check` turns it off for its budget.
   * Evidence is still loaded when `evidence.required` is non-empty.
   */
  readonly includeCardData?: boolean | undefined;
}

export async function runPipeline(opts: PipelineOptions): Promise<PipelineResult> {
  const started = Date.now();
  const inputs = await loadPipelineInputs(opts);
  const checks = await evaluateChecks(inputs, opts);
  return {
    config: inputs.config,
    root: inputs.root,
    headSha: inputs.headSha,
    diff: inputs.diff,
    outsideRootPaths: [...new Set(inputs.touchedPaths.filter((p) => p.startsWith('../')))],
    ...checks,
    manifestState: inputs.manifestState,
    mutationReport: inputs.mutationReport,
    evidence: inputs.evidence?.file ?? null,
    unsafeStateFiles: inputs.unsafeStateFiles,
    specFiles: inputs.specFiles,
    durationMs: Date.now() - started,
  };
}
