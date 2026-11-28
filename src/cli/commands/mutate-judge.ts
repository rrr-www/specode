/**
 * Which command judges `specode mutate`'s mutants. `mutation.judge: spec`
 * uses `mutation.specCommand` (locked spec tests only), so the score
 * measures what a human approved. That judge is only meaningful while the
 * Spec Lock is intact: a changed, deleted or not-yet-locked spec file — or
 * an edited specode.yaml (it holds specCommand) — makes it unapproved.
 * The guard needs `--base` and a clean working tree: `base...HEAD` then
 * shows every committed spec, lock or config change, nothing uncommitted or
 * untracked (a freshly written lock) can hide outside that diff, and the
 * report's SHA is exactly the commit the mutants came from.
 */

import type { SpecodeConfig } from '../../domain/config.js';
import { dirtyPathsFromPorcelain } from '../../domain/evidence-recording.js';
import { getRepoState, getWorktreeStatus } from '../../adapters/git.js';
import type { ConfigSources } from '../config-sources.js';
import { configKeyLocation } from './coded-error.js';
import type { MutationJudge } from '../../domain/mutation.js';
import type { PipelineResult } from '../pipeline.js';
import { LOCK_FILE } from '../pipeline.js';
import { codedFailure } from './coded-error.js';
import type { CodedIssue } from './coded-error.js';

export interface Judge {
  readonly judge: MutationJudge;
  readonly command: readonly string[];
  /** Config key that holds `command` (for coded-error locations). */
  readonly key: 'testCommand' | 'specCommand';
}

export function resolveJudge(cfg: SpecodeConfig['mutation']): Judge {
  return cfg.judge === 'spec'
    ? { judge: 'spec', command: cfg.specCommand ?? [], key: 'specCommand' }
    : { judge: 'suite', command: cfg.testCommand, key: 'testCommand' };
}

export function judgeNotConfigured(judge: Judge, where: string): { error: string; code: string; issues: readonly CodedIssue[] } {
  return judge.key === 'specCommand'
    ? codedFailure(
        'MUTATION_NOT_CONFIGURED',
        'mutation.judge is spec but mutation.specCommand is not configured',
        where,
        'The spec judge scores mutants by running only the locked spec tests; without that command there is nothing to judge with.',
        'Set mutation.specCommand in specode.yaml to a command that runs only the spec tests (e.g. ["npx","vitest","run","tests/specs"]).',
      )
    : codedFailure(
        'MUTATION_NOT_CONFIGURED',
        'mutation.testCommand is not configured',
        where,
        'Mutants can only be judged by running your test suite.',
        'Set mutation.testCommand in specode.yaml (e.g. ["npm","test"] or ["pytest"]).',
      );
}

/** Why the spec judge cannot be trusted right now; null when the lock is intact. */
export function unlockedSpecReason(pipeline: PipelineResult): { reason: string; file: string } | null {
  if (pipeline.manifestState.status !== 'ok') {
    return { reason: `${LOCK_FILE} is ${pipeline.manifestState.status}`, file: LOCK_FILE };
  }
  const v = pipeline.specLock?.violations[0];
  if (v !== undefined) return { reason: v.message, file: v.file };
  const added = pipeline.specLock?.addedSpecFiles[0];
  if (added !== undefined) return { reason: `spec file ${added} is not locked yet`, file: added };
  return null;
}

export function specUnlockedFailure(reason: string, file: string): { error: string; code: string; issues: readonly CodedIssue[] } {
  return codedFailure(
    'MUTATION_SPEC_UNLOCKED',
    `mutation.judge is spec but the spec lock is not intact (${reason}); no mutants were run`,
    `${file}:1`,
    'The spec judge must be the tests a human approved; with an edited, deleted or unlocked spec (or an edited specode.yaml) the score would measure tests this change wrote itself.',
    'Land spec and config changes in their own PR first, then run the spec judge on this one; to run it now, restore those files to their state on the base ref.',
  );
}

export function baseRequiredFailure(where: string): { error: string; code: string; issues: readonly CodedIssue[] } {
  return codedFailure(
    'MUTATION_BASE_REQUIRED',
    'mutation.judge is spec but no --base was given; no mutants were run',
    where,
    'The spec judge is only trustworthy when spec, lock and config changes since the base are visible; without a base, committed edits (a re-lock, a new specCommand) would go unseen.',
    'Re-run with the PR base, e.g. `specode mutate --base origin/main`.',
  );
}

function dirtyTreeFailure(dirty: readonly string[]): { error: string; code: string; issues: readonly CodedIssue[] } {
  const shown = dirty.slice(0, 5).join(', ') + (dirty.length > 5 ? `, … (+${dirty.length - 5})` : '');
  return codedFailure(
    'MUTATION_DIRTY_WORKTREE',
    `mutation.judge is spec but the working tree differs from HEAD (${shown}); no mutants were run`,
    `${dirty[0] ?? '.'}:1`,
    'The spec judge certifies HEAD against the base; an uncommitted or untracked spec, lock or config file (e.g. a freshly written lock) would sit outside that diff, and mutants from uncommitted lines would be recorded as HEAD\'s.',
    'Commit (or stash) your changes, then re-run the same `specode mutate --base <ref>` command.',
  );
}

/**
 * Checks that must pass before the spec judge plans anything: `--base` given
 * and a clean tree (specode's own state files aside). Also warns when
 * `specCommand` is set but unused. Null = go ahead; dry runs skip the checks.
 */
export async function specJudgePreconditions(
  sources: ConfigSources,
  opts: { readonly cwd: string; readonly configPath: string | undefined; readonly baseRef: string | undefined; readonly dryRun: boolean },
): Promise<{ error: string; code: string; issues: readonly CodedIssue[] } | null> {
  const cfg = sources.config.mutation;
  if (cfg.judge !== 'spec') {
    if (cfg.specCommand !== undefined) {
      process.stderr.write('warning: mutation.specCommand is set but mutation.judge is not spec — mutants are judged by mutation.testCommand. Set `mutation.judge: spec` to use it.\n');
    }
    return null;
  }
  if (opts.dryRun) return null;
  if (opts.baseRef === undefined) return baseRequiredFailure(configKeyLocation(opts.cwd, opts.configPath, 'mutation', 'judge'));
  const [status, state] = await Promise.all([getWorktreeStatus(sources.root), getRepoState(sources.root)]);
  const dirty = dirtyPathsFromPorcelain(status, state.prefix);
  return dirty.length === 0 ? null : dirtyTreeFailure(dirty);
}
