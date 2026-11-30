/**
 * `specode evidence` — record SHA-tied runtime evidence (deep path).
 * `specode evidence --kind tests -- <argv>` runs the command, binds the
 * outcome to HEAD, and persists `.specode/evidence.json` (latest per kind).
 * Recording is refused (nothing runs) when the request would produce an
 * invalid record, the command differs from `evidence.commands.<kind>`, or
 * the worktree differs from HEAD (specode's own state files excepted, by
 * exact name — not `.specode/` as a whole) — evidence must be bound to
 * exactly what was run. The tree is checked again after the run: tracked
 * files that changed meanwhile mean nothing is recorded. With neither kind nor command it lists
 * recorded evidence and freshness (unreadable records are reported, not
 * fatal); with only one of them it is a coded usage error — never a silent
 * listing. The record file, git state and the command's working directory
 * are all the specode root (the config file's directory), where `check`
 * reads the evidence back.
 */

import { EVIDENCE_FILE, loadConfigSources } from '../pipeline.js';
import { optString } from '../args.js';
import { configHintArg } from '../config-hint.js';
import {
  configFlag,
  evaluateEvidence,
  evidenceCommandHint,
  evidenceRecordSchema,
  expectedCommandFor,
  shellQuote,
  parseEvidenceFileDetailed,
  rejectedEvidenceViolations,
  upsertEvidenceRecord,
} from '../../domain/evidence.js';
import type { EvidenceFile, EvidenceRecord, ParsedEvidenceFile } from '../../domain/evidence.js';
import {
  checkEvidenceRequest,
  dirtyPathsFromPorcelain,
  dirtyWorktreeRefusal,
  trackedChangesFromPorcelain,
  treeChangedRefusal,
} from '../../domain/evidence-recording.js';
import type { EvidenceRefusal } from '../../domain/evidence-recording.js';
import { EMPTY_COMMIT_SHA } from '../../domain/sha-discipline.js';
import { toPosixPath } from '../../domain/types.js';
import { getHeadSha, getRepoState, getWorktreeStatus } from '../../adapters/git.js';
import { runCommand } from '../../adapters/runner.js';
import type { Violation } from '../../domain/types.js';
import { codedFailure, configKeyLocation } from './coded-error.js';
import type { CodedIssue } from './coded-error.js';
import { errorOutcome, invalidFlagValue } from '../errors.js';
import type { CliFailure } from '../errors.js';
import { assertStateFileSafe, loadStateText, saveStateJson } from './state-store.js';
import { secretLikeArgs } from '../../domain/secret-args.js';

export interface EvidenceResult {
  readonly exitCode: 0 | 1;
  readonly records: readonly EvidenceRecord[];
  readonly violations: readonly Violation[];
  readonly recorded?: EvidenceRecord | undefined;
}

type EvidenceOutcome = {
  result?: EvidenceResult;
  error?: string;
  /** Machine-readable failure code (e.g. EVIDENCE_DIRTY_WORKTREE). */
  code?: string;
  issues?: readonly CodedIssue[];
  /** Git failure code (e.g. NOT_A_GIT_REPO), as returned by `check`. */
  gitError?: string;
  /** Fully classified failure for errors that have no file location. */
  failure?: CliFailure;
};

const EVIDENCE_PATH = toPosixPath(EVIDENCE_FILE);
const DEFAULT_TIMEOUT_SEC = 300;
/** 24h: far above any suite, and below the ~24.8 days where setTimeout overflows and fires at once. */
const MAX_TIMEOUT_SEC = 86_400;

/** Never follows a symlink: a linked evidence file is STATE_FILE_UNSAFE, not somebody else's content. */
function readEvidence(root: string): ParsedEvidenceFile {
  const text = loadStateText(root, EVIDENCE_FILE);
  if (text === null) return { file: null, rejected: [] };
  return parseEvidenceFileDetailed(text.replace(/\r\n/g, '\n'));
}

function refuse(r: EvidenceRefusal, location: string): EvidenceOutcome {
  return codedFailure(r.code, r.message, location, r.why, r.fix);
}

/** `--kind` without a command, or a command without `--kind`: nothing would be recorded. */
function halfRequest(kind: string | undefined, argv: readonly string[], configArg: string | undefined): EvidenceOutcome {
  const [code, detail, fix] =
    kind === undefined
      ? ['EVIDENCE_KIND_MISSING', 'a command was given without --kind', `Run \`specode evidence ${configFlag(configArg)}--kind <name> -- ${argv.map(shellQuote).join(' ')}\`.`]
      : ['EVIDENCE_COMMAND_MISSING', `--kind ${kind} was given without a command`, `Run \`${evidenceCommandHint(kind, undefined, configArg)}\`.`];
  const message = `${code}: ${detail}; nothing was run or recorded`;
  const why = 'Recording needs both a kind and a command; listing takes neither. Half a request would otherwise look like a successful recording.';
  return { code, error: message, failure: { code, message, why, fix } };
}

export async function cmdEvidence(
  options: Record<string, string | boolean | undefined>,
  argv: readonly string[],
  deps: { runCommandImpl?: typeof runCommand } = {},
): Promise<EvidenceOutcome> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const runner = deps.runCommandImpl ?? runCommand;
  try {
    const kind = optString(options, 'kind');
    // Hints repeat a non-default --config so they record where this run read.
    const configArg = configHintArg(cwd, optString(options, 'config'));
    if ((kind === undefined) !== (argv.length === 0)) return halfRequest(kind, argv, configArg);
    const { config, root } = await loadConfigSources(cwd, optString(options, 'config'));
    const expectedCommands = config.evidence.commands ?? {};
    const headSha = await getHeadSha(root).catch(() => null);
    const parsed = readEvidence(root);
    const existing = parsed.file;
    const bad = rejectedEvidenceViolations(parsed.rejected, EVIDENCE_PATH, configArg);

    if (kind === undefined || argv.length === 0) {
      const violations = [...bad, ...evaluateEvidence(existing, headSha, config.evidence.required, expectedCommands, configArg)];
      return {
        result: {
          exitCode: violations.length === 0 ? 0 : 1,
          records: existing?.records ?? [],
          violations,
        },
      };
    }

    const timeoutOpt = optString(options, 'timeout');
    const timeoutSec = Number(timeoutOpt ?? DEFAULT_TIMEOUT_SEC);
    // Written as `!(…)` so NaN is rejected too.
    if (!(timeoutSec > 0 && timeoutSec <= MAX_TIMEOUT_SEC)) {
      return invalidFlagValue('timeout', timeoutOpt ?? '', `a positive number of seconds, at most ${MAX_TIMEOUT_SEC}`, String(DEFAULT_TIMEOUT_SEC));
    }
    const command = argv.map(String);
    const expected = expectedCommandFor(expectedCommands, kind);
    const problem = checkEvidenceRequest({ kind, argv: command, existing, expected, configArg });
    if (problem !== null) {
      const where =
        problem.code === 'EVIDENCE_COMMAND_MISMATCH'
          ? configKeyLocation(cwd, optString(options, 'config'), 'evidence', 'commands')
          : `${EVIDENCE_PATH}:1`;
      return refuse(problem, where);
    }
    assertStateFileSafe(root, EVIDENCE_FILE);
    let status: string;
    let prefix: string;
    try {
      // `git status` paths are relative to the work-tree top, not the root.
      [status, prefix] = await Promise.all([getWorktreeStatus(root), getRepoState(root).then((s) => s.prefix)]);
    } catch (e) {
      return codedFailure(
        'EVIDENCE_NO_GIT',
        `cannot read the worktree state (${e instanceof Error ? e.message : String(e)}); nothing was run or recorded`,
        `${toPosixPath(cwd)}:1`,
        'Evidence is bound to a git commit; without git there is nothing to bind it to.',
        'Run `specode evidence` inside a git work tree with at least one commit.',
      );
    }
    const dirty = dirtyPathsFromPorcelain(status, prefix);
    const dirtyProblem = dirtyWorktreeRefusal(dirty);
    if (dirtyProblem !== null) return refuse(dirtyProblem, `${dirty[0] ?? '.'}:1`);

    const secretArgs = secretLikeArgs(command);
    if (secretArgs.length > 0) {
      process.stderr.write(
        `warning: EVIDENCE_ARG_SECRET: command argument(s) ${secretArgs.map((i) => `#${i}`).join(', ')} look like credential(s) and are stored in ${EVIDENCE_PATH} — Fix: pass the credential via the environment or a file instead of argv.\n`,
      );
    }

    const res = await runner(command, { cwd: root, timeoutMs: timeoutSec * 1000 });
    const headAfter = await getHeadSha(root).catch(() => null);
    if (headAfter !== headSha) {
      return codedFailure(
        'EVIDENCE_HEAD_MOVED',
        'HEAD changed while the command ran; nothing was recorded',
        `${EVIDENCE_PATH}:1`,
        'The run cannot be attributed to a single commit.',
        'Re-run the same `specode evidence` command without committing or checking out during the run.',
      );
    }
    // The tree that ran must still be HEAD. Untracked files are not judged
    // here: the command's own outputs (coverage, caches) appear during every
    // run, and they already refuse the NEXT recording until ignored or removed.
    const changed = trackedChangesFromPorcelain(await getWorktreeStatus(root), prefix);
    const changedProblem = treeChangedRefusal(changed);
    if (changedProblem !== null) return refuse(changedProblem, `${changed[0] ?? '.'}:1`);
    const candidate = {
      version: 1 as const,
      kind,
      sha: headSha ?? EMPTY_COMMIT_SHA,
      recordedAt: new Date().toISOString(),
      command,
      exitCode: res.exitCode ?? 1,
      durationMs: res.durationMs,
    };
    const checked = evidenceRecordSchema.safeParse(candidate);
    if (!checked.success) {
      return codedFailure(
        'EVIDENCE_INVALID',
        `refusing to write an invalid record: ${checked.error.issues.map((i) => i.message).join('; ')}`,
        `${EVIDENCE_PATH}:1`,
        'An invalid record would make .specode/evidence.json unreadable.',
        'Re-run with a --kind of 1-64 characters and 1-64 non-empty command arguments.',
      );
    }
    const record: EvidenceRecord = checked.data;
    const file: EvidenceFile = upsertEvidenceRecord(existing ?? { version: 1, records: [] }, record);
    saveStateJson(root, EVIDENCE_FILE, file);

    const violations = [...bad, ...evaluateEvidence(file, headSha, config.evidence.required, expectedCommands, configArg)];
    return {
      result: {
        exitCode: res.exitCode === 0 ? 0 : 1,
        records: file.records,
        violations,
        recorded: record,
      },
    };
  } catch (e) {
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
