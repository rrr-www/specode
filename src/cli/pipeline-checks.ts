/**
 * The checks of the shared pipeline (pipeline.ts): risk tier, escape
 * hatches, boundary rules, spec separation, governance + spec lock, SHA
 * discipline, the card data (line counts, mutation source hashes) and the
 * evidence gate. Inputs come from pipeline-load.ts; the result is assembled
 * into a PipelineResult by runPipeline.
 */

import { isTestFilePath } from '../domain/change-insights.js';
import { evaluateRiskTierForChanges, fileTier } from '../domain/risk-tier.js';
import { checkSpecSeparation, specChangeSets } from '../domain/spec-separation.js';
import { detectEscapeHatches } from '../domain/escape-hatch.js';
import { detectSlop } from '../domain/slop.js';
import { checkGovernanceChanges } from '../domain/spec-lock.js';
import type { SpecLockResult } from '../domain/spec-lock.js';
import { verifyShaDiscipline } from '../domain/sha-discipline.js';
import type { ShaDisciplineResult } from '../domain/sha-discipline.js';
import { evaluateEvidenceGate } from '../domain/evidence.js';
import { extractAddedTestNames } from '../domain/decision-card.js';
import { uncoveredSpecPaths } from '../domain/gc.js';
import { analyzeSpecWeakening } from '../domain/spec-weakening.js';
import { toPosixPath } from '../domain/types.js';
import type { Violation } from '../domain/types.js';
import { buildSpecEntries, readRepoFile, verifyReportSources } from './pipeline-io.js';
import { collectBoundaryViolations, lineCountsFor } from './pipeline-diff.js';
import { checkDocLinkFiles } from './pipeline-doclinks.js';
import { configHintArg } from './config-hint.js';
import { specLockFor } from './pipeline-guards.js';
import type { PipelineInputs } from './pipeline-load.js';
import type { PipelineOptions, PipelineResult } from './pipeline.js';

/** Everything the checks compute, minus the fields copied from the inputs. */
export type PipelineChecks = Pick<
  PipelineResult,
  | 'risk'
  | 'escapeViolations'
  | 'slopViolations'
  | 'boundaryViolations'
  | 'evidenceViolations'
  | 'specSeparationViolations'
  | 'specLock'
  | 'manifest'
  | 'changedSpecFiles'
  | 'uncoveredSpecFiles'
  | 'addedTestNames'
  | 'specWeakening'
  | 'existingSpecFiles'
  | 'sha'
  | 'fileLineCounts'
  | 'mutationSourceMatches'
  | 'docLinkViolations'
  | 'docRefs'
> & { readonly violations: readonly Violation[] };

export async function evaluateChecks(inputs: PipelineInputs, opts: PipelineOptions): Promise<PipelineChecks> {
  const {
    config, root, governancePaths, withCard, isSpec, listing, diff, headSha,
    touchedPaths, postImage, specFiles, manifestState, mutationReport, evidence,
    specTexts, readPost,
  } = inputs;
  const ack = opts.allowSpecChange ?? false;

  const risk = evaluateRiskTierForChanges(
    diff.files.map((f) => ({ path: f.path, oldPath: f.oldPath })),
    config.riskTiers,
  );
  const escapeViolations = detectEscapeHatches(diff, {
    languages: config.escapeHatches.languages,
    rules: config.escapeHatches.rules,
  });
  const slopViolations = detectSlop(diff, {
    languages: config.slop.languages,
    rules: config.slop.rules,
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
  const governance = checkGovernanceChanges(touchedPaths, {
    allowSpecChange: ack,
    extraPaths: governancePaths,
  });
  // A mass spec update reads each changed file twice — once for the
  // post-image scans above, once to hash it for the lock — unless the
  // already-read worktree text is reused (never a `base...HEAD` text: the
  // lock certifies the working tree, not the commit).
  const current =
    manifestState.status === 'ok'
      ? await buildSpecEntries(root, specFiles, postImage === 'worktree' ? specTexts : undefined, manifestState.manifest)
      : [];
  const specLock: SpecLockResult | null = specLockFor(manifestState, current, governance, ack);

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
  // Malformed records are reported next to the gate's verdict on the valid
  // ones. `requiredWhen` rules fire on either side of a rename.
  const evidenceViolations = evaluateEvidenceGate(
    evidence,
    headSha,
    config.evidence,
    diff.files.flatMap((f) => (f.oldPath === undefined ? [f.path] : [f.path, f.oldPath])),
    undefined,
    configHintArg(opts.cwd, opts.configPath),
  );

  const docLink =
    config.docLinks === undefined
      ? { violations: [], links: [] }
      : await checkDocLinkFiles(root, config.docLinks.paths, listing.all);

  const violations: Violation[] = [
    ...(specLock?.violations ?? []),
    ...escapeViolations,
    ...slopViolations,
    ...boundaryViolations,
    ...evidenceViolations,
    ...specSeparationViolations,
    ...docLink.violations,
    ...sha.violations,
  ];
  return {
    risk,
    escapeViolations,
    slopViolations,
    boundaryViolations,
    evidenceViolations,
    specSeparationViolations,
    specLock,
    manifest: manifestState.status === 'ok' ? manifestState.manifest : null,
    changedSpecFiles,
    uncoveredSpecFiles,
    addedTestNames,
    specWeakening: analyzeSpecWeakening(diff.files, isSpec, specTexts),
    existingSpecFiles,
    sha,
    fileLineCounts,
    mutationSourceMatches,
    docLinkViolations: docLink.violations,
    docRefs: docLink.links,
    violations,
  };
}
