/**
 * `specode stats` — what specode did for this repository, offline and
 * read-only: the spec lock's git history (relocks, missing reasons, test
 * totals that went down) and counts from the `.specode/*.json` state files.
 * Two git spawns for the history, no network, no LLM; always exits 0 on
 * success. The lock and state are resolved against the specode root (the
 * config file's directory), like every other command.
 */

import { loadConfigSources, readStateText } from '../pipeline.js';
import type { UnsafeStateFile } from '../pipeline.js';
import { EVIDENCE_FILE, LEGACY_LOCK_FILE, LOCK_FILE, MUTATION_REPORT_FILE } from '../pipeline-io.js';
import { optString } from '../args.js';
import { errorOutcome, invalidFlagValue } from '../errors.js';
import type { CliFailure, CliIssue } from '../errors.js';
import { getRepoRoot, getRepoState } from '../../adapters/git.js';
import { getFileLog, readLockVersions } from '../../adapters/git-lock-history.js';
import { buildStatsReport } from '../../domain/stats.js';
import type { LockCommit, StatsReport } from '../../domain/stats.js';
import { readStateAs } from '../../domain/stats-state.js';
import type { StatsState } from '../../domain/stats-state.js';
import { parseAuditFile, parseRemediationState } from '../../domain/remediation.js';
import { parseLearnFile } from '../../domain/learn.js';
import { parseEvidenceFile } from '../../domain/evidence.js';
import { parseMutationReportFile } from '../../domain/mutation.js';
import { AUDIT_FILE } from './audit.js';
import { REMEDIATE_FILE } from './remediate.js';
import { LEARN_FILE } from './learn.js';

export const STATS_DEFAULT_MAX = 200;
export const STATS_MAX_LIMIT = 5000;
const SINCE_MAX_LENGTH = 200;

export interface StatsResult {
  readonly exitCode: 0;
  readonly report: StatsReport;
  /** State files that were refused (symlink, special file) instead of read. */
  readonly unsafeState: readonly UnsafeStateFile[];
}

type Outcome = {
  result?: StatsResult;
  error?: string;
  code?: string;
  gitError?: string;
  issues?: readonly CliIssue[];
  failure?: CliFailure;
};

/** `--max` / `--since` as given, or the coded INVALID_FLAG_VALUE failure. */
function window(options: Record<string, string | boolean | undefined>): { max: number; since: string | null } | Outcome {
  const maxOpt = optString(options, 'max');
  const max = Number(maxOpt ?? STATS_DEFAULT_MAX);
  if (!/^\d+$/.test(maxOpt ?? '1') || !Number.isInteger(max) || max <= 0 || max > STATS_MAX_LIMIT) {
    return invalidFlagValue('max', maxOpt ?? '', `an integer between 1 and ${STATS_MAX_LIMIT}`, String(STATS_DEFAULT_MAX));
  }
  const since = optString(options, 'since') ?? null;
  // A date expression is one printable line, handed to git as a single `--since=` argv element.
  if (since !== null && (since.trim() === '' || since.length > SINCE_MAX_LENGTH || /[\x00-\x1f\x7f]/.test(since))) {
    return invalidFlagValue(
      'since',
      since,
      `a git date such as "4 weeks ago" or 2026-01-01 (1–${SINCE_MAX_LENGTH} printable characters)`,
      '"4 weeks ago"',
    );
  }
  return { max, since };
}

async function lockHistory(root: string, max: number, since: string | null): Promise<{ readonly commits: LockCommit[]; readonly truncated: boolean }> {
  const { headSha } = await getRepoState(root);
  if (headSha === null) return { commits: [], truncated: false };
  // The codespec-era lock path is listed too: a repository upgraded mid-history
  // keeps its lock record under the old name.
  const { entries, truncated } = await getFileLog(root, [LOCK_FILE, LEGACY_LOCK_FILE], { max, since });
  const versions = await readLockVersions(root, entries);
  return { commits: entries.map((m, i) => ({ sha: m.sha, date: m.date, subject: m.subject, lock: versions[i] ?? { kind: 'invalid' } })), truncated };
}

function loadState(root: string, unsafe: UnsafeStateFile[]): StatsState {
  const read = <T>(rel: string, parse: (text: string) => T | null) => {
    const before = unsafe.length;
    const text = readStateText(root, rel, unsafe);
    return readStateAs(text, unsafe.length > before, parse);
  };
  return {
    remediation: read(REMEDIATE_FILE, parseRemediationState),
    learn: read(LEARN_FILE, parseLearnFile),
    evidence: read(EVIDENCE_FILE, parseEvidenceFile),
    mutation: read(MUTATION_REPORT_FILE, parseMutationReportFile),
    audit: read(AUDIT_FILE, parseAuditFile),
  };
}

export async function cmdStats(options: Record<string, string | boolean | undefined>): Promise<Outcome> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const w = window(options);
  if (!('max' in w)) return w;
  try {
    const { root } = await loadConfigSources(cwd, optString(options, 'config'));
    if ((await getRepoRoot(root)) === null) {
      return {
        error: 'not a git repository — `specode stats` reads the spec lock history; run it inside a git work tree',
        gitError: 'NOT_A_GIT_REPO',
      };
    }
    const { commits, truncated } = await lockHistory(root, w.max, w.since);
    const unsafeState: UnsafeStateFile[] = [];
    const state = loadState(root, unsafeState);
    const report = buildStatsReport({ commits, since: w.since, max: w.max, truncated, state });
    return { result: { exitCode: 0, report, unsafeState } };
  } catch (e) {
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
