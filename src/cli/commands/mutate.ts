/**
 * `specode mutate` — diff-scoped mutation testing (deep path).
 * Only changed tier2 SOURCE files are mutated — never files matching
 * specPaths or test files. The test command is first run once on the
 * unmutated tree (baseline); if it does not pass, no mutant runs. Mutants
 * are applied in place one at a time with byte-exact restore
 * (see worktree-guard.ts / mutate-exec.ts). Sources, the report and the
 * test command's working directory are all the specode root (the config
 * file's directory) — the base the pipeline's paths are relative to.
 */

import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPipeline, specMatcher, MUTATION_REPORT_FILE, listRepoFiles } from '../pipeline.js';
import { optString } from '../args.js';
import { errorOutcome } from '../errors.js';
import { evaluateMutationReport, generateMutants, selectMutants } from '../../domain/mutation.js';
import { scopeToLockedSpecs } from '../../domain/spec-command-scope.js';
import type { Mutant, MutationReport, SpecScope } from '../../domain/mutation.js';
import { sha256Hex } from '../../adapters/fs.js';
import { isTestFilePath } from '../../domain/change-insights.js';
import { languageForPath } from '../../domain/types.js';
import type { Language, PosixPath } from '../../domain/types.js';
import { EMPTY_COMMIT_SHA } from '../../domain/sha-discipline.js';
import { runCommand } from '../../adapters/runner.js';
import { codedFailure, configKeyLocation, describeRun } from './coded-error.js';
import type { CodedIssue } from './coded-error.js';
import { executeMutants } from './mutate-exec.js';
import { judgeNotConfigured, resolveJudge, specJudgePreconditions, specUnlockedFailure, unlockedSpecReason } from './mutate-judge.js';
import { loadConfigSources } from '../config-sources.js';
import type { MutationJudge } from '../../domain/mutation.js';
import type { SourceSnapshot } from './mutate-exec.js';
import { assertStateFileSafe, saveStateJson, writtenPath } from './state-store.js';

export interface MutateResult {
  readonly report: MutationReport;
  readonly mutantsPlanned: number;
  readonly reportPath?: string;
  /** Whether the judge's command is set (a dry run can then be executed as is). */
  readonly testCommandConfigured: boolean;
  /** Which command judged the mutants (`mutation.judge`). */
  readonly judge: MutationJudge;
  /** For judge `spec`: whether the run was restricted to the locked spec files. */
  readonly specScope?: SpecScope;
  readonly exitCode: 0 | 1;
}


// ignoreBOM: keep a leading BOM in the text, so a mutated file is written back with it.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Exact bytes + strict UTF-8 text; null for symlinks, unreadable or non-UTF-8 files. */
function snapshot(abs: string): SourceSnapshot | null {
  try {
    // Never write through symlinks — mutants are applied in-place, so a
    // symlinked target would clobber a file outside the worktree.
    if (lstatSync(abs).isSymbolicLink()) return null;
    const bytes = readFileSync(abs);
    return { bytes, text: UTF8.decode(bytes) };
  } catch {
    // Non-UTF-8 content cannot round-trip through a string mutant: skip it.
    return null;
  }
}

/**
 * First source a picked mutant will be applied to whose bytes on disk are no
 * longer the snapshot (missing counts as changed). Files without a picked
 * mutant are never written or restored, so the suite may rewrite them.
 */
function firstChangedSource(
  root: string,
  sources: ReadonlyMap<string, SourceSnapshot>,
  picked: readonly Mutant[],
): string | undefined {
  const mutated = new Set(picked.map((m) => m.file as string));
  for (const [path, snap] of sources) {
    if (!mutated.has(path)) continue;
    let now: Buffer | null;
    try {
      now = readFileSync(join(root, path));
    } catch {
      now = null;
    }
    if (now === null || !now.equals(snap.bytes)) return path;
  }
  return undefined;
}

interface Target {
  readonly path: PosixPath;
  readonly changedLines: ReadonlySet<number>;
  readonly lang: Language;
}

export async function cmdMutate(
  options: Record<string, string | boolean | undefined>,
  deps: { runCommandImpl?: typeof runCommand } = {},
): Promise<{
  result?: MutateResult;
  error?: string;
  /** Machine-readable failure code (e.g. MUTATION_BASELINE_FAILED). */
  code?: string;
  /** Git failure code (e.g. REF_NOT_FOUND), as returned by `check`. */
  gitError?: string;
  issues?: readonly CodedIssue[];
}> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const runner = deps.runCommandImpl ?? runCommand;
  try {
    const configPath = optString(options, 'config');
    const baseRef = optString(options, 'base');
    const configSources = await loadConfigSources(cwd, configPath);
    const blocked = await specJudgePreconditions(configSources, { cwd, configPath, baseRef, dryRun: options['dry-run'] === true });
    if (blocked !== null) return blocked;
    const pipeline = await runPipeline({ cwd, configPath, baseRef, sources: configSources });
    const cfg = pipeline.config.mutation;
    const root = pipeline.root;
    const judge = resolveJudge(cfg);
    const testCommandConfigured = judge.command.length > 0;
    const isSpec = specMatcher(pipeline.config);
    const tier2 = new Set(
      pipeline.risk.files.filter((f) => f.tier === 'tier2').map((f) => f.file as string),
    );

    const targets: Target[] = pipeline.diff.files.flatMap((f) => {
      const lang = languageForPath(f.path);
      if (
        f.status === 'deleted' ||
        f.isBinary ||
        lang === null ||
        !tier2.has(f.path as string) ||
        isSpec(f.path) ||
        isTestFilePath(f.path)
      ) {
        return [];
      }
      return [{ path: f.path, changedLines: new Set(f.addedLines.map((l) => l.lineNumber)), lang }];
    });

    const mutants: Mutant[] = [];
    const sources = new Map<string, SourceSnapshot>();
    for (const t of targets) {
      const snap = snapshot(join(root, t.path));
      if (snap === null) continue;
      sources.set(t.path as string, snap);
      mutants.push(...generateMutants(t.path, snap.text, t.changedLines, t.lang));
    }
    const picked = selectMutants(
      mutants,
      cfg.maxMutantsPerPr,
      (f) => tier2.has(f as string),
    );

    if (options['dry-run'] === true) {
      const report = evaluateMutationReport([], cfg.minScore);
      return { result: { report, mutantsPlanned: picked.length, testCommandConfigured, judge: judge.judge, exitCode: 0 } };
    }
    const where = configKeyLocation(cwd, configPath, 'mutation', judge.key);
    if (!testCommandConfigured) return judgeNotConfigured(judge, where);
    let specScope: SpecScope | undefined;
    let testCommand = judge.command;
    if (judge.judge === 'spec') {
      const unlocked = unlockedSpecReason(pipeline);
      if (unlocked !== null) return specUnlockedFailure(unlocked.reason, unlocked.file);
      // The score must come from the approved tests alone: recognised runners
      // are restricted to the locked spec files, anything else is recorded as
      // an unverifiable `command` scope — never as locked specs.
      const locked = Object.keys(pipeline.manifest?.files ?? {}).sort();
      // vitest needs the full listing: its substring filters are verified
      // to select exactly the locked set before `locked-files` is recorded.
      const listing = await listRepoFiles(root);
      const scoped = scopeToLockedSpecs(judge.command, locked, listing.all);
      specScope = scoped.scope;
      testCommand = scoped.argv;
    }

    // Before the suite runs: the report must be writable as a regular file.
    assertStateFileSafe(root, MUTATION_REPORT_FILE);
    const timeoutMs = cfg.timeoutSec * 1000;
    // Baseline: the suite must pass on the unmutated tree, otherwise every
    // mutant would read as "killed" and the score would be meaningless.
    if (picked.length > 0) {
      const base = await runner(testCommand, { cwd: root, timeoutMs });
      if (base.termination !== 'exit' || base.exitCode !== 0) {
        return codedFailure(
          'MUTATION_BASELINE_FAILED',
          `test command ${JSON.stringify(testCommand)} ${describeRun(base)} on the unmutated tree; no mutants were run`,
          where,
          'A mutant only counts as killed when the same suite passes without it; a failing, unstartable or hanging baseline makes every mutant look killed.',
          base.termination === 'timeout'
            ? `Raise mutation.timeoutSec above the suite's runtime (currently ${cfg.timeoutSec}s), or speed up the suite.`
            : `Fix mutation.${judge.key} so it runs and passes on the current tree, then re-run \`specode mutate\`.`,
        );
      }
      // Mutants are applied to, and restored from, the bytes read before the baseline.
      const moved = firstChangedSource(root, sources, picked);
      if (moved !== undefined) {
        return codedFailure(
          'MUTATION_SOURCE_CHANGED',
          `test command ${JSON.stringify(testCommand)} rewrote ${moved} during the baseline run; no mutants were run and the file was left as the suite wrote it`,
          `${moved}:1`,
          'Each mutant is applied to the source read before the baseline and restored to it afterwards; once the suite rewrites that file, mutants would test stale code and the restore would undo the suite\'s edit.',
          `Make mutation.${judge.key} leave source files untouched (move formatting or code generation out of it), then re-run \`specode mutate\`.`,
        );
      }
    }

    const results = await executeMutants(picked, sources, {
      cwd: root,
      testCommand,
      timeoutMs,
      budgetMs: cfg.budgetSec * 1000,
      runner,
    });

    const report = evaluateMutationReport(results, cfg.minScore);
    saveStateJson(root, MUTATION_REPORT_FILE, {
      version: 1,
      sha: pipeline.headSha ?? EMPTY_COMMIT_SHA,
      recordedAt: new Date().toISOString(),
      score: report.score,
      killed: report.killed,
      survived: report.survived,
      timeouts: report.timeouts,
      skipped: report.skipped,
      invalid: report.invalid,
      scored: report.scored,
      judge: judge.judge,
      ...(specScope !== undefined ? { specScope } : {}),
      // sha256 of every mutated source — lets the card re-verify the mutants
      // came from this tree before tying a survivor's question to the SHA.
      ...(sources.size > 0
        ? { sources: Object.fromEntries([...sources.entries()].map(([p, s]) => [p, sha256Hex(s.text)])) }
        : {}),
      survivors: report.survivors.slice(0, 50),
    });

    return {
      result: {
        report,
        mutantsPlanned: picked.length,
        reportPath: writtenPath(cwd, root, MUTATION_REPORT_FILE),
        testCommandConfigured,
        judge: judge.judge,
        ...(specScope !== undefined ? { specScope } : {}),
        exitCode: report.passed ? 0 : 1,
      },
    };
  } catch (e) {
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
