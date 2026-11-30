/**
 * `specode learn` — Harness-Gap Loop (deep path). Scans recent git history
 * for revert/hotfix incidents, maps touched files to harness coverage, and
 * emits prevention proposals (tier2 promotions / spec gaps) into
 * `.specode/learn.json`. Advisory — always exits 0 on success. History paths
 * are re-rooted to the specode root (the config file's directory) so they
 * line up with the config's globs; the report is written below that root.
 */

import { join } from 'node:path';
import { loadConfigSources } from '../pipeline.js';
import { optString } from '../args.js';
import { CliError, errorOutcome, failureFromError, invalidFlagValue } from '../errors.js';
import type { CliFailure } from '../errors.js';
import { analyzeGaps, buildLearnReport, detectIncidents, parseGitLog } from '../../domain/learn.js';
import type { GapProposal, GitCommit, Incident } from '../../domain/learn.js';
import { getCommitLog, getHeadSha, getRepoRoot, getRepoState, hasHeadCommit } from '../../adapters/git.js';
import { toPosixPath } from '../../domain/types.js';
import { EMPTY_COMMIT_SHA } from '../../domain/sha-discipline.js';
import { GithubApiError } from '../../adapters/github.js';
import type { FetchFn } from '../../adapters/github.js';
import { assertStateFileSafe, saveStateJson, writtenPath } from './state-store.js';
import { fileLearnIssues, repoContext } from './learn-issues.js';
import { forgeUnsupported } from './forge.js';
import { forgeFromEnv, resolveForge } from '../../domain/forge.js';
import type { LearnIssuesSummary } from './learn-issues.js';

export const LEARN_FILE = join('.specode', 'learn.json');
const DEFAULT_MAX = 200;
const MAX_LIMIT = 5000;

export interface LearnResult {
  readonly exitCode: 0;
  readonly incidents: readonly Incident[];
  readonly proposals: readonly GapProposal[];
  readonly scanned: number;
  readonly reportPath: string;
  /** Set with `--open-issues`: what happened to the GitHub issues. */
  readonly issues?: LearnIssuesSummary;
}

/** Keep only files below `prefix` (`pkg/`), relative to it; '' keeps everything. */
function reRoot(commits: readonly GitCommit[], prefix: string): GitCommit[] {
  if (prefix === '') return [...commits];
  return commits.map((c) => ({
    ...c,
    files: c.files.filter((f) => f.startsWith(prefix)).map((f) => toPosixPath(f.slice(prefix.length))),
  }));
}

export async function cmdLearn(
  options: Record<string, string | boolean | undefined>,
  deps: { env?: Record<string, string | undefined>; fetchFn?: FetchFn } = {},
): Promise<{
  result?: LearnResult;
  error?: string;
  /** Machine-readable failure code of a coded pipeline error. */
  code?: string;
  /** Git failure code (e.g. NOT_A_GIT_REPO), as returned by `check`. */
  gitError?: string;
  issues?: readonly { path: string; message: string; fix: string }[];
  /** Fully classified failure for errors that have no file location (e.g. INVALID_FLAG_VALUE). */
  failure?: CliFailure;
}> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  if (optString(options, 'repo') !== undefined && options['open-issues'] !== true) {
    const message = '--repo was given without --open-issues; it only names where issues are opened';
    return {
      error: message,
      failure: {
        code: 'LEARN_REPO_WITHOUT_OPEN_ISSUES',
        message,
        why: 'Without --open-issues `specode learn` makes no GitHub call, so --repo would be silently ignored; nothing was run.',
        fix: 'Add --open-issues to file the proposals as issues, or drop --repo.',
      },
    };
  }
  try {
    const { config, root } = await loadConfigSources(cwd, optString(options, 'config'));
    // The history that matters is the specode root's (the config's directory), not the process cwd's.
    if ((await getRepoRoot(root)) === null) {
      return {
        error: 'not a git repository — `specode learn` scans commit history; run it inside a git work tree',
        gitError: 'NOT_A_GIT_REPO',
      };
    }
    assertStateFileSafe(root, LEARN_FILE);
    const openIssues = options['open-issues'] === true;
    const envForge = forgeFromEnv(deps.env ?? process.env);
    if (openIssues && resolveForge(config.forge, envForge).forge === 'none') {
      const f = forgeUnsupported('learn --open-issues');
      return { error: f.message, failure: f };
    }
    const gh = openIssues ? repoContext(optString(options, 'repo'), deps.env ?? process.env) : null;
    const maxOpt = optString(options, 'max');
    const max = Number(maxOpt ?? DEFAULT_MAX);
    if (!Number.isInteger(max) || max <= 0 || max > MAX_LIMIT) {
      return invalidFlagValue('max', maxOpt ?? '', `an integer between 1 and ${MAX_LIMIT}`, String(DEFAULT_MAX));
    }

    let commits: GitCommit[] = [];
    let prefix = '';
    if (await hasHeadCommit(root)) {
      // `git log --name-only` paths are relative to the work-tree top.
      ({ prefix } = await getRepoState(root));
      commits = reRoot(parseGitLog(await getCommitLog(root, max)), prefix);
    }
    const incidents = detectIncidents(commits);
    const proposals = analyzeGaps(incidents, config);
    const headSha = await getHeadSha(root).catch(() => null);

    const report = buildLearnReport({
      sha: headSha ?? EMPTY_COMMIT_SHA,
      recordedAt: new Date().toISOString(),
      scanned: commits.length,
      incidents,
      proposals,
    });
    saveStateJson(root, LEARN_FILE, report);
    const issues = gh !== null ? await fileLearnIssues(gh, proposals, deps.fetchFn, prefix) : undefined;

    return {
      result: {
        exitCode: 0,
        incidents,
        proposals,
        scanned: commits.length,
        reportPath: writtenPath(cwd, root, LEARN_FILE),
        ...(issues !== undefined ? { issues } : {}),
      },
    };
  } catch (e) {
    if (e instanceof GithubApiError || e instanceof CliError) {
      const failure = failureFromError(e);
      if (failure !== null) return { error: failure.message, failure };
    }
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
