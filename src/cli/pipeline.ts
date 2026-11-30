/**
 * Shared check pipeline: config → git diff → risk → escape hatches →
 * spec lock → SHA discipline → aggregated violations.
 * Every path is relative to the specode root (the config file's directory),
 * so running from a subdirectory or a monorepo package behaves as at the root.
 */

import picomatch from 'picomatch';
import { specGlobs } from '../domain/config.js';
import { isTestFilePath } from '../domain/change-insights.js';
import type { SpecodeConfig } from '../domain/config.js';
import type { ParsedDiff } from '../domain/diff-parser.js';
import { evaluateRiskTierForChanges, fileTier } from '../domain/risk-tier.js';
import { checkSpecSeparation, specChangeSets } from '../domain/spec-separation.js';
import type { RiskResult } from '../domain/risk-tier.js';
import { detectEscapeHatches } from '../domain/escape-hatch.js';
import type { BoundaryViolation } from '../domain/boundary.js';
import { checkGovernanceChanges } from '../domain/spec-lock.js';
import type { SpecLockManifest, SpecLockResult } from '../domain/spec-lock.js';
import { verifyShaDiscipline } from '../domain/sha-discipline.js';
import type { CommitSha, ShaDisciplineResult } from '../domain/sha-discipline.js';
import type { MutationReportFile } from '../domain/mutation.js';
import { evaluateEvidenceGate } from '../domain/evidence.js';
import type { EvidenceFile } from '../domain/evidence.js';
import { extractAddedTestNames } from '../domain/decision-card.js';
import { uncoveredSpecPaths } from '../domain/gc.js';
import { analyzeSpecWeakening } from '../domain/spec-weakening.js';
import { dialectForPath, languageOfDialect, toPosixPath } from '../domain/types.js';
import type { PosixPath, Violation } from '../domain/types.js';
import {
  buildSpecEntries,
  readRepoFile,
  listRepoFiles,
  loadEvidenceDetailed,
  loadManifestState,
  loadMutationReport,
  resolveSpecFiles,
  verifyReportSources,
} from './pipeline-io.js';
import type { ManifestState, UnsafeStateFile } from './pipeline-io.js';
import { loadConfigSources } from './config-sources.js';
import { readFilesAtHead } from '../adapters/git-cat-file.js';
import type { ConfigSources } from './config-sources.js';
import { collectBoundaryViolations, collectDiff, lineCountsFor } from './pipeline-diff.js';
import { configHintArg } from './config-hint.js';
import { assertBaseRef, specLockFor } from './pipeline-guards.js';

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

export function specMatcher(config: SpecodeConfig): (p: PosixPath) => boolean {
  const isSpec = picomatch([...specGlobs(config)], { dot: true });
  return (p) => isSpec(p);
}

export interface PipelineResult {
  readonly config: SpecodeConfig;
  /** Specode root (directory of the config file). */
  readonly root: string;
  readonly headSha: CommitSha | null;
  readonly diff: ParsedDiff;
  /** Paths the git diff touched outside the specode root (`../…`): changed, but not verified. */
  readonly outsideRootPaths: readonly PosixPath[];
  /**
   * Worktree paths under the root that differ from HEAD but are outside a
   * `base...HEAD` diff — what `--base` does not check. Empty for worktree
   * diffs (local check, `includeWorktree`).
   */
  readonly uncommittedPaths: readonly PosixPath[];
  readonly risk: RiskResult;
  readonly escapeViolations: readonly Violation[];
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
  readonly specWeakening?: ReturnType<typeof analyzeSpecWeakening>;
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
  assertBaseRef(opts.baseRef);
  const { config, root, governancePaths } = opts.sources ?? (await loadConfigSources(opts.cwd, opts.configPath));
  const withCard = opts.includeCardData !== false;
  const ack = opts.allowSpecChange ?? false;
  const isSpec = specMatcher(config);
  const escapeLanguages = config.escapeHatches.languages;
  // An untracked file's bytes matter only where its lines feed a check: the
  // escape-hatch scan (an enabled dialect) or the spec side. On the card
  // path every added line is rendered or analyzed, so everything is read.
  const untrackedContent = withCard
    ? undefined
    : (p: PosixPath): boolean => {
        if (isSpec(p)) return true;
        const dialect = dialectForPath(p);
        return dialect !== null && (escapeLanguages === 'auto' || escapeLanguages.includes(languageOfDialect(dialect)));
      };
  // git spawns: ls-files (shared by spec lock, untracked scan and --all
  // boundaries), rev-parse (prefix + HEAD), diff. Reads run concurrently.
  const listingP = listRepoFiles(root);
  const unsafeStateFiles: UnsafeStateFile[] = [];
  const [listing, collected, specFiles, manifestState, mutationReport, evidence] = await Promise.all([
    listingP,
    collectDiff(root, opts.baseRef, listingP.then((l) => l.untracked), {
      worktree: opts.includeWorktree === true,
      ...(untrackedContent !== undefined ? { untrackedContent } : {}),
    }),
    listingP.then((l) => resolveSpecFiles(root, config, l)),
    loadManifestState(root),
    withCard ? loadMutationReport(root, unsafeStateFiles) : Promise.resolve(null),
    withCard || config.evidence.required.length > 0 ? loadEvidenceDetailed(root, unsafeStateFiles) : Promise.resolve(null),
  ]);
  const { diff, headSha } = collected;
  // Read the side the diff's added-line numbers refer to: HEAD for a
  // `base...HEAD` diff (uncommitted edits would shift every line number and
  // corrupt the weakening scan and citation checks), the worktree otherwise.
  // The commit side is fetched in one `cat-file --batch` round trip instead
  // of one spawn per file; the map also dedupes the spec-text and line-count
  // consumers, so each HEAD blob is read once.
  const postPaths = new Set<string>();
  if (collected.postImage === 'commit') {
    for (const f of diff.files) {
      if (f.status === 'deleted') continue;
      if (withCard || isSpec(f.path) || (f.oldPath !== undefined && isSpec(f.oldPath))) postPaths.add(f.path as string);
    }
  }
  const headTexts = collected.postImage === 'commit' ? await readFilesAtHead(root, [...postPaths]) : undefined;
  const readPost =
    headTexts === undefined
      ? (p: PosixPath) => readRepoFile(root, p)
      : (p: PosixPath) => Promise.resolve(headTexts.get(p as string) ?? null);

  const risk = evaluateRiskTierForChanges(
    diff.files.map((f) => ({ path: f.path, oldPath: f.oldPath })),
    config.riskTiers,
  );
  const escapeViolations = detectEscapeHatches(diff, {
    languages: config.escapeHatches.languages,
    rules: config.escapeHatches.rules,
  });
  const boundaryViolations = await collectBoundaryViolations(
    root,
    config,
    diff,
    opts.boundaryAll === true,
    listing,
  );

  // A rename counts on BOTH sides: a spec moved out of specPaths is a spec
  // change anchored at its old path; its target is impl only when it carries
  // tier2 weight of its own (edited content at a tier2 path).
  const specChanges = specChangeSets(diff.files, isSpec, (p) => fileTier(p, config.riskTiers));
  const changedSpecFiles = specChanges.changedSpecFiles;
  // Only added or renamed paths can introduce a new spec-coverage hole: a
  // modified uncovered file was already uncovered before this diff.
  const uncoveredSpecFiles = uncoveredSpecPaths(
    config,
    diff.files.filter((f) => f.status === 'added' || f.status === 'renamed').map((f) => f.path),
  );
  // Changed spec files are read whole (skipped when deleted) from the diff's
  // post-image side: the weakening scan and the added-name extraction lex the
  // file, so a comment or string that began before the changed lines is still
  // seen correctly.
  const specTexts = new Map<string, string>();
  await Promise.all(
    diff.files
      .filter((f) => f.status !== 'deleted' && (isSpec(f.path) || (f.oldPath !== undefined && isSpec(f.oldPath))))
      .map(async (f) => {
        const text = await readPost(f.path);
        if (text !== null) specTexts.set(f.path as string, text);
      }),
  );
  const addedTestNames = extractAddedTestNames(diff.files.filter((f) => isSpec(f.path)), specTexts);
  const specSeparationViolations = checkSpecSeparation({
    policy: config.specSeparation,
    ...specChanges,
    risk,
    allowSpecChange: ack,
    governancePaths,
  });

  // Governance files can't be sha-locked (the manifest can't hash itself), so
  // a diff touching them — edit, delete, or either side of a rename — is a
  // violation by itself, gated by spec-change-approved. Only the real git
  // diff counts: a just-written (untracked) lock file is the expected local
  // flow, not a bypass.
  const governance = checkGovernanceChanges(collected.touchedPaths, {
    allowSpecChange: ack,
    extraPaths: governancePaths,
  });
  // A mass spec update reads each changed file twice — once for the
  // post-image scans above, once to hash it for the lock — unless the
  // already-read worktree text is reused (never a `base...HEAD` text: the
  // lock certifies the working tree, not the commit).
  const current =
    manifestState.status === 'ok'
      ? await buildSpecEntries(root, specFiles, collected.postImage === 'worktree' ? specTexts : undefined, manifestState.manifest)
      : [];
  const specLock = specLockFor(manifestState, current, governance, ack);

  // Locally the checks certify exactly the HEAD they ran on; `specode ci`
  // re-verifies against the PR head SHA from the event (and merge-ref
  // parents). No HEAD commit → nothing is certified: 'unverified'.
  const sha: ShaDisciplineResult =
    headSha === null
      ? { status: 'unverified', violations: [] }
      : verifyShaDiscipline({
          headSha,
          certifiedSha: headSha,
          existingCardSha: opts.existingCardSha ?? null,
        });

  // The card's "test found" badge needs files that exist, not the tracked
  // listing (a deleted-but-tracked spec stays listed) nor the diff (a test
  // file added in a commit can be deleted unstaged). Everything already
  // read — changed spec text and lock entries — is reused; leftovers are
  // probed only for card runs, where the badge is used.
  const changedTestPaths = diff.files
    .filter((f) => f.status !== 'deleted' && !isSpec(f.path) && isTestFilePath(f.path))
    .map((f) => f.path as string);
  const existingSpecFiles = new Set<string>([...specTexts.keys(), ...current.map((e) => e.path as string)]);
  if (withCard) {
    await Promise.all(
      [...specFiles.map((p) => p as string), ...changedTestPaths]
        .filter((p) => !existingSpecFiles.has(p))
        .map(async (p) => {
          if ((await readRepoFile(root, toPosixPath(p))) !== null) existingSpecFiles.add(p);
        }),
    );
  }
  const fileLineCounts = withCard ? await lineCountsFor(root, diff, readPost) : new Map<string, number>();
  // A suite-judge report may have snapshotted a dirty tree: only a recorded
  // source hash that still matches proves the survivor's code still exists.
  const mutationSourceMatches =
    withCard && mutationReport?.sources !== undefined
      ? await verifyReportSources(root, mutationReport.sources)
      : undefined;
  // Malformed records are reported next to the gate's verdict on the valid ones.
  const evidenceViolations = evaluateEvidenceGate(evidence, headSha, config.evidence, undefined, configHintArg(opts.cwd, opts.configPath));

  const violations: Violation[] = [
    ...(specLock?.violations ?? []),
    ...escapeViolations,
    ...boundaryViolations,
    ...evidenceViolations,
    ...specSeparationViolations,
    ...sha.violations,
  ];
  return {
    config,
    root,
    headSha,
    diff,
    outsideRootPaths: [...new Set(collected.touchedPaths.filter((p) => p.startsWith('../')))],
    uncommittedPaths: collected.uncommittedPaths,
    risk,
    escapeViolations,
    boundaryViolations,
    evidenceViolations,
    specSeparationViolations,
    specLock,
    manifest: manifestState.status === 'ok' ? manifestState.manifest : null,
    manifestState,
    mutationReport,
    mutationSourceMatches,
    evidence: evidence?.file ?? null,
    unsafeStateFiles,
    specFiles,
    changedSpecFiles,
    uncoveredSpecFiles,
    addedTestNames,
    specWeakening: analyzeSpecWeakening(diff.files, isSpec, specTexts),
    existingSpecFiles,
    sha,
    violations,
    durationMs: Date.now() - started,
    fileLineCounts,
  };
}
