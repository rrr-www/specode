/**
 * Mutant execution loop for `specode mutate`: applies each mutant in place
 * under a WorktreeGuard (byte-exact restore), runs the test command, and
 * classifies the run. Budget overrun marks remaining mutants `skipped`.
 */

import { join } from 'node:path';
import { applyMutant, classifyMutantRun } from '../../domain/mutation.js';
import type { Mutant, MutantResult } from '../../domain/mutation.js';
import type { runCommand } from '../../adapters/runner.js';
import { WorktreeGuard } from './worktree-guard.js';

export interface SourceSnapshot {
  /** Exact on-disk bytes (restored verbatim). */
  readonly bytes: Buffer;
  /** Strict UTF-8 decode of `bytes` (mutants are applied to this). */
  readonly text: string;
}

export interface ExecOptions {
  readonly cwd: string;
  readonly testCommand: readonly string[];
  readonly timeoutMs: number;
  readonly budgetMs: number;
  readonly runner: typeof runCommand;
  readonly now?: () => number;
  readonly guard?: WorktreeGuard;
}

export async function executeMutants(
  picked: readonly Mutant[],
  sources: ReadonlyMap<string, SourceSnapshot>,
  opts: ExecOptions,
): Promise<MutantResult[]> {
  const now = opts.now ?? Date.now;
  const guard = opts.guard ?? new WorktreeGuard();
  const started = now();
  const results: MutantResult[] = [];
  guard.arm();
  try {
    for (const mutant of picked) {
      const src = sources.get(mutant.file as string);
      if (src === undefined) continue;
      // The clock starts after the baseline and the first mutant always
      // runs, so a slow suite still yields a measured (non-empty) score.
      if (results.length > 0 && now() - started > opts.budgetMs) {
        results.push({ mutant, outcome: 'skipped', durationMs: 0 });
        continue;
      }
      const abs = join(opts.cwd, mutant.file);
      try {
        guard.apply(abs, applyMutant(src.text, mutant), src.bytes);
        const res = await opts.runner(opts.testCommand, { cwd: opts.cwd, timeoutMs: opts.timeoutMs });
        const outcome = classifyMutantRun(res);
        results.push({
          mutant,
          outcome,
          durationMs: res.durationMs,
          ...(outcome === 'invalid'
            ? { reason: `${res.termination}${res.spawnError !== undefined ? `: ${res.spawnError}` : res.signal !== null ? `: ${res.signal}` : ''}` }
            : {}),
        });
      } finally {
        guard.restore(abs);
      }
    }
  } finally {
    guard.disarm();
  }
  return results;
}
