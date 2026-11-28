/**
 * Diff-scoped mutation testing domain: mutant types, deterministic scoring,
 * and the persisted `.specode/mutation.json` report schema. Generation
 * lives in `mutation-generators.ts` (re-exported here as the public API).
 * Pure module — no I/O.
 */

import { z } from 'zod/v3';
import type { PosixPath } from './types.js';
import { parseCommitSha } from './sha-discipline.js';

export { generateMutants, applyMutant, selectMutants } from './mutation-generators.js';

export type MutantKind = 'comparison' | 'logical' | 'boolean' | 'boundary' | 'return_delete' | 'arithmetic';

/**
 * Which command judged the mutants: `suite` = `mutation.testCommand`,
 * `spec` = `mutation.specCommand` (locked spec tests only).
 */
export type MutationJudge = 'suite' | 'spec';

/**
 * How a `spec`-judged run related to the locked spec files: `locked-files`
 * when the command was rewritten to execute exactly them, `command` when an
 * arbitrary specCommand ran as-is and its scope could not be verified —
 * such a run is never recorded as judged by locked specs only.
 */
export type SpecScope = 'locked-files' | 'command';

export interface Mutant {
  readonly id: string;
  readonly file: PosixPath;
  /** 1-based line number. */
  readonly line: number;
  /** Column offsets inside the line (`end` exclusive). */
  readonly start: number;
  readonly end: number;
  readonly original: string;
  readonly replacement: string;
  readonly kind: MutantKind;
  readonly description: string;
}

/**
 * - `killed`: the test command exited non-zero on the mutant.
 * - `survived`: the test command exited 0 on the mutant.
 * - `timeout`: the per-mutant timeout fired. Counted as DETECTED: the
 *   baseline run finished within the same timeout, so a mutant that makes
 *   the suite hang (e.g. an infinite loop) was observably caught by it.
 * - `skipped`: never run because the total time budget ran out. Excluded
 *   from the score denominator — a slow suite must not cap the score.
 * - `invalid`: the run proves nothing (spawn failure, killed by a signal,
 *   output overflow). Excluded from the denominator, and any invalid run
 *   fails the gate (fail-closed: an unevaluable mutant is never "killed").
 */
export type MutantOutcome = 'killed' | 'survived' | 'timeout' | 'skipped' | 'invalid';

export interface MutantResult {
  readonly mutant: Mutant;
  readonly outcome: MutantOutcome;
  readonly durationMs: number;
  /** Why an `invalid` run was invalid (e.g. "spawn_error: ENOENT"). */
  readonly reason?: string;
}

export interface SurvivedMutant {
  readonly file: PosixPath;
  readonly line: number;
  readonly kind: MutantKind;
  readonly original: string;
  readonly replacement: string;
  readonly hint: string;
}

export interface MutationReport {
  readonly total: number;
  readonly killed: number;
  readonly survived: number;
  readonly timeouts: number;
  /** Budget-skipped mutants (not run; excluded from the score). */
  readonly skipped: number;
  /** Runs that could not be evaluated (excluded from the score; fail the gate). */
  readonly invalid: number;
  /** Score denominator: killed + survived + timeouts. */
  readonly scored: number;
  readonly score: number;
  readonly passed: boolean;
  readonly survivors: readonly SurvivedMutant[];
}

/** How a single test-command run ended (mirrors the runner's termination). */
export type RunTermination = 'exit' | 'timeout' | 'signal' | 'spawn_error' | 'max_buffer';

/**
 * Classify one mutant run. Only a normal process exit is evidence about
 * the tests: non-zero → killed, zero → survived. A spawn failure, signal
 * kill (e.g. the OOM killer) or output overflow is `invalid`, never killed.
 */
export function classifyMutantRun(run: {
  readonly termination: RunTermination;
  readonly exitCode: number | null;
}): MutantOutcome {
  if (run.termination === 'timeout') return 'timeout';
  if (run.termination !== 'exit' || run.exitCode === null) return 'invalid';
  return run.exitCode === 0 ? 'survived' : 'killed';
}

/**
 * Aggregate mutant outcomes. score = (killed + timeouts) / scored where
 * scored excludes skipped and invalid runs. The gate fails when any run was
 * invalid, or when every mutant was skipped (nothing was actually measured).
 */
export function evaluateMutationReport(
  results: readonly MutantResult[],
  minScore: number,
): MutationReport {
  const count = (o: MutantOutcome) => results.filter((r) => r.outcome === o).length;
  const killed = count('killed');
  const survivedRs = results.filter((r) => r.outcome === 'survived');
  const timeouts = count('timeout');
  const skipped = count('skipped');
  const invalid = count('invalid');
  const scored = killed + survivedRs.length + timeouts;
  const score = scored === 0 ? 1 : (killed + timeouts) / scored;
  const survivors: SurvivedMutant[] = survivedRs.map((r) => ({
    file: r.mutant.file,
    line: r.mutant.line,
    kind: r.mutant.kind,
    original: r.mutant.original,
    replacement: r.mutant.replacement,
    hint: `Add a spec test that distinguishes '${r.mutant.original}' from '${r.mutant.replacement}' at ${r.mutant.file}:${r.mutant.line}.`,
  }));
  const measured = scored > 0 || skipped === 0;
  return {
    total: results.length,
    killed,
    survived: survivedRs.length,
    timeouts,
    skipped,
    invalid,
    scored,
    score,
    passed: score >= minScore && invalid === 0 && measured,
    survivors,
  };
}

/**
 * Format a score as a percentage WITHOUT rounding up: 0.795 → "79%" (not
 * "80%"), so a displayed value never meets a threshold the gate failed.
 * `decimals` sets the displayed precision (floored at that precision).
 */
export function formatMutationScore(score: number, decimals = 0): string {
  const f = 10 ** decimals;
  // The epsilon absorbs binary noise (0.29 * 100 = 28.999…) without ever
  // lifting a genuinely lower value to the next display step.
  const floored = Math.floor(score * 100 * f + 1e-9) / f;
  return `${floored.toFixed(decimals)}%`;
}

export const survivedMutantSchema = z
  .object({
    file: z.string().min(1),
    line: z.number().int().positive(),
    kind: z.enum(['comparison', 'logical', 'boolean', 'boundary', 'return_delete', 'arithmetic']),
    original: z.string(),
    replacement: z.string(),
    hint: z.string(),
  })
  .strict();

export const mutationReportFileSchema = z
  .object({
    version: z.literal(1),
    // SHA-1 (40) or SHA-256 (64) object ids, exactly as git prints them.
    sha: z.string().refine((s) => parseCommitSha(s) === s, 'expected a 40- or 64-hex commit SHA'),
    recordedAt: z.string().min(1),
    score: z.number().min(0).max(1),
    killed: z.number().int().nonnegative(),
    survived: z.number().int().nonnegative(),
    timeouts: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative().optional(),
    invalid: z.number().int().nonnegative().optional(),
    scored: z.number().int().nonnegative().optional(),
    // Absent in reports written before the spec judge existed (= suite).
    judge: z.enum(['suite', 'spec']).optional(),
    // Absent in reports written before specCommand scoping (= command: an
    // unverifiable scope is never claimed as locked-files).
    specScope: z.enum(['locked-files', 'command']).optional(),
    // sha256 of each mutated source's text — proof the mutants came from the
    // recorded SHA's tree, verified against the working tree before use.
    sources: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)).optional(),
    survivors: z.array(survivedMutantSchema).max(50),
  })
  .strict();

export type MutationReportFile = z.infer<typeof mutationReportFileSchema>;

/** Parse a `.specode/mutation.json` report; null on malformed input. */
export function parseMutationReportFile(text: string): MutationReportFile | null {
  try {
    const res = mutationReportFileSchema.safeParse(JSON.parse(text));
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}
