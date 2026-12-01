/**
 * `specode card` — render the Decision Card (deterministic; LLM optional).
 */

import { resolve } from 'node:path';
import picomatch from 'picomatch';
import { runPipeline, specMatcher, writeTextFile } from '../pipeline.js';
import { optString } from '../args.js';
import type { Locale } from '../../domain/locale.js';
import type { PipelineResult, UnsafeStateFile } from '../pipeline.js';
import { generateReverseSpec, LlmBudget, prioritizeFilesForLlm } from '../../adapters/llm.js';
import { readStateFileCompat } from '../../adapters/state-file.js';
import {
  cardVerdict,
  remediationSummary,
  renderDecisionCard,
  verifyCitations,
} from '../../domain/decision-card.js';
import type { CardVerdict, DecisionCardInput, LlmReverseSpec, RemediationSummary } from '../../domain/decision-card.js';
import type { AuditFile } from '../../domain/audit.js';
import { analyzeChanges, isTestFilePath } from '../../domain/change-insights.js';
import { linkTests } from '../../domain/spec-test-link.js';
import type { TestLinkContext } from '../../domain/spec-test-link.js';
import { parseRemediationState } from '../../domain/remediation.js';
import type { RemediationAttempt } from '../../domain/remediation.js';
import type { RemediationHalt } from '../../domain/remediation-halt.js';
import { EMPTY_COMMIT_SHA } from '../../domain/sha-discipline.js';
import type { CommitSha } from '../../domain/sha-discipline.js';
import { toPosixPath } from '../../domain/types.js';
import type { PosixPath, Violation } from '../../domain/types.js';
import type { ChangedFile } from '../../domain/diff-parser.js';
import { CliError } from '../errors.js';
import type { CommandOutcome } from '../errors.js';
import { exitCodeFor } from './check.js';
import { loadAuditState } from './audit.js';
import { REMEDIATE_FILE } from './remediate.js';
import { printUnsafeState } from './state-store.js';

export interface CardResult {
  readonly markdown: string;
  readonly verdict: CardVerdict;
  readonly headSha: string | null;
  readonly llm: 'llm' | 'fallback' | 'disabled';
  readonly exitCode: 0 | 1;
  readonly violations: readonly Violation[];
  readonly outputPath?: string;
}

export interface CardExtras {
  /** Commit being certified (CI: PR head). Defaults to the checked HEAD. */
  readonly certifiedSha?: CommitSha | null;
  readonly remediation?: RemediationSummary | null;
  /** `.specode/audit.json` (null when not run); omitted = no audit row. */
  readonly audit?: AuditFile | null;
}

export function buildCardInput(
  pipeline: PipelineResult,
  llmSpec: LlmReverseSpec | null,
  extras: CardExtras = {},
): DecisionCardInput {
  const certifiedSha = extras.certifiedSha !== undefined ? extras.certifiedSha : pipeline.headSha;
  return {
    headSha: certifiedSha ?? pipeline.headSha ?? EMPTY_COMMIT_SHA,
    // Only a verified SHA certifies: on a mismatch (observe mode exits 0) the PR head was not checked.
    certifiedSha: pipeline.sha.status === 'verified' ? certifiedSha : null,
    mode: pipeline.config.mode,
    risk: pipeline.risk,
    specLock: pipeline.specLock ?? { violations: [], addedSpecFiles: [], acknowledged: false },
    escapeHatchViolations: pipeline.escapeViolations,
    boundaryViolations: pipeline.boundaryViolations,
    mutationReport: pipeline.mutationReport,
    ...(pipeline.mutationSourceMatches !== undefined ? { mutationSourceMatches: pipeline.mutationSourceMatches } : {}),
    evidenceRecords: pipeline.evidence?.records ?? [],
    evidenceViolations: pipeline.evidenceViolations,
    ...(pipeline.config.specSeparation === 'tier2' ? { specSeparationViolations: pipeline.specSeparationViolations } : {}),
    sha: pipeline.sha,
    changedFiles: pipeline.diff.files as readonly ChangedFile[],
    changedSpecFiles: pipeline.changedSpecFiles,
    addedTestNames: pipeline.addedTestNames,
    llmSpec,
    durationMs: pipeline.durationMs,
    remediation: extras.remediation ?? null,
    specWeakening: pipeline.specWeakening ?? null,
    ...(pipeline.docRefs === undefined ? {} : { docRefs: pipeline.docRefs }),
    insights: analyzeChanges(pipeline.diff.files as readonly ChangedFile[], specMatcher(pipeline.config)),
    ...(extras.audit !== undefined ? { audit: extras.audit, checkedSha: pipeline.headSha } : {}),
  };
}

export interface LoadedRemediation {
  readonly attempts: readonly RemediationAttempt[];
  /** The file exists but is not a valid state file (attempts are then empty). */
  readonly corrupt: boolean;
  /** Why the file was refused, not read (symlink, special file); it then counts as corrupt. */
  readonly unsafe?: string;
  /** The loop's record that nothing it may edit was left (see domain/remediation-halt.ts). */
  readonly halt?: RemediationHalt;
}

/**
 * `<root>/.specode/remediate.json`: its attempts, and whether an existing
 * file was unusable. Read without following symlinks, like `remediate` does.
 */
export async function loadRemediationState(root: string): Promise<LoadedRemediation> {
  const { read: r } = readStateFileCompat(root, REMEDIATE_FILE);
  if (r.kind === 'missing') return { attempts: [], corrupt: false };
  if (r.kind === 'unsafe') return { attempts: [], corrupt: true, unsafe: r.reason };
  const state = parseRemediationState(r.content);
  return { attempts: state?.attempts ?? [], corrupt: state === null, ...(state?.halt !== undefined ? { halt: state.halt } : {}) };
}

/** The refused state file as a reportable entry (none when it was read or is absent). */
export function unsafeRemediation(state: LoadedRemediation): UnsafeStateFile[] {
  return state.unsafe === undefined ? [] : [{ path: toPosixPath(REMEDIATE_FILE), reason: state.unsafe }];
}

/** Attempts recorded in `<root>/.specode/remediate.json`; empty when absent or invalid. */
export async function loadRemediationAttempts(root: string): Promise<readonly RemediationAttempt[]> {
  return (await loadRemediationState(root)).attempts;
}

/** Remediation breaker state for the given commits, from `<root>/.specode/remediate.json`. */
export async function loadRemediationSummary(
  root: string,
  shas: readonly (CommitSha | null)[],
): Promise<RemediationSummary | null> {
  return remediationSummary(await loadRemediationAttempts(root), shas);
}

/** Decide whether to call the LLM and map the outcome to LlmReverseSpec. */
export async function resolveLlmSpec(
  pipeline: PipelineResult,
  env: Record<string, string | undefined>,
  noLlm: boolean,
): Promise<{ spec: LlmReverseSpec | null; mode: 'llm' | 'fallback' | 'disabled' }> {
  if (noLlm || !pipeline.config.decisionCard.llm) return { spec: null, mode: 'disabled' };
  const files = pipeline.diff.files.map((f) => f.path);
  const isSpec = picomatch([...pipeline.config.specPaths], { dot: true });
  const tier2Set = new Set(
    pipeline.risk.files.filter((f) => f.tier === 'tier2').map((f) => f.file as string),
  );
  const picked = prioritizeFilesForLlm(
    files,
    isSpec,
    (p: PosixPath) => tier2Set.has(p as string),
    pipeline.config.decisionCard.maxFilesForLlm,
  );
  const pickedSet = new Set(picked.map((p) => p as string));
  const diffText = pipeline.diff.files
    .filter((f) => pickedSet.has(f.path as string))
    .map(renderFileDiff)
    .join('\n');
  const res = await generateReverseSpec(
    { diffText, changedFiles: files, specGlobs: pipeline.config.specPaths },
    env,
    { budget: new LlmBudget(pipeline.config.llm) },
  );
  if (res.status === 'fallback') return { spec: null, mode: 'fallback' };
  const verified = verifyCitations(res.spec.items, pipeline.fileLineCounts);
  return { spec: { ...res.spec, items: linkTests(verified, testLinkContext(pipeline)) }, mode: 'llm' };
}

/**
 * What a `testRef` may resolve to: the resolved spec files plus test files
 * present in the diff; line counts from the diff, else from the lock manifest.
 */
export function testLinkContext(pipeline: PipelineResult): TestLinkContext {
  const isSpec = specMatcher(pipeline.config);
  const changedTests = pipeline.diff.files
    .filter((f) => f.status !== 'deleted' && (isSpec(f.path) || isTestFilePath(f.path)))
    .map((f) => f.path as string);
  const lineCounts = new Map<string, number>(
    Object.entries(pipeline.manifest?.files ?? {}).map(([path, e]) => [toPosixPath(path) as string, e.lines]),
  );
  for (const [path, n] of pipeline.fileLineCounts) lineCounts.set(path, n);
  return {
    isSpecPath: isSpec,
    knownSpecFiles: new Set([...pipeline.existingSpecFiles, ...changedTests.filter((p) => pipeline.existingSpecFiles.has(p))]),
    lineCounts,
    addedTestNames: pipeline.addedTestNames,
  };
}

function renderFileDiff(f: ChangedFile): string {
  const lines = f.addedLines.map((l) => `+${l.lineNumber}: ${l.content}`);
  return [`--- ${f.oldPath ?? f.path} (${f.status})`, `+++ ${f.path}`, ...lines].join('\n');
}

/** Config and git failures are thrown and mapped to coded errors by the dispatcher. */
export async function cmdCard(
  options: Record<string, string | boolean | undefined>,
  env: Record<string, string | undefined> = process.env,
  locale: Locale = 'en',
): Promise<CommandOutcome<CardResult>> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const pipeline = await runPipeline({
    cwd,
    configPath: optString(options, 'config'),
    baseRef: optString(options, 'base'),
    allowSpecChange: options['allow-spec-change'] === true,
  });
  const { spec, mode: llmMode } = await resolveLlmSpec(pipeline, env, options['no-llm'] === true);
  const state = await loadRemediationState(pipeline.root);
  const audit = loadAuditState(pipeline.root);
  printUnsafeState([...pipeline.unsafeStateFiles, ...unsafeRemediation(state), ...audit.unsafe]);
  const input = {
    ...buildCardInput(pipeline, spec, {
      remediation: remediationSummary(state.attempts, [pipeline.headSha]),
      audit: audit.audit,
    }),
    locale,
  };
  const markdown = renderDecisionCard(input);
  const output = optString(options, 'output');
  if (output !== undefined) {
    try {
      await writeTextFile(resolve(cwd, output), markdown);
    } catch (e) {
      throw new CliError({
        code: 'OUTPUT_WRITE_FAILED',
        message: `could not write the card to ${output}: ${e instanceof Error ? e.message : String(e)}`,
        why: 'The -o/--output path is not a writable file.',
        fix: 'Pass a file path in an existing, writable directory to -o.',
        file: output.replace(/\\/g, '/'),
      });
    }
  }
  return {
    result: {
      markdown,
      verdict: cardVerdict(input),
      headSha: pipeline.headSha,
      llm: llmMode,
      exitCode: exitCodeFor(pipeline),
      violations: pipeline.violations,
      ...(output !== undefined ? { outputPath: output } : {}),
    },
  };
}
