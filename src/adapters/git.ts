/**
 * Thin git adapter — always execFile('git', args, { shell: false }).
 * Never constructs shell strings; args are a fixed-shape array. Every run
 * has a pinned C locale (classify() reads git's untranslated messages) and
 * a timeout, so a hung git cannot hang the CLI.
 */

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { promisify } from 'node:util';
import { toPosixPath } from '../domain/types.js';
import type { PosixPath } from '../domain/types.js';
import { normalizeEol } from './fs.js';
import { gitPath } from '../domain/diff-parser.js';
import { parseCommitSha } from '../domain/sha-discipline.js';
import type { CommitSha } from '../domain/sha-discipline.js';

const execFileAsync = promisify(execFile);

/** The well-known empty-tree object id (diffs everything as added). */
export const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export type GitErrorCode = 'NOT_A_GIT_REPO' | 'REF_NOT_FOUND' | 'GIT_FAILED';

export class GitError extends Error {
  readonly code: GitErrorCode;
  readonly stderr: string;
  constructor(code: GitErrorCode, message: string, stderr: string) {
    super(message);
    this.name = 'GitError';
    this.code = code;
    this.stderr = stderr;
  }
}

/** Upper bound for one git invocation. */
export const GIT_TIMEOUT_MS = 120_000;
/** Environment for every git spawn: the user's, with the message locale pinned to C. */
export function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: '' };
}

/** The git subcommand in `args`, skipping leading `-c <key=value>` pairs. */
function subcommand(args: readonly string[]): string {
  let i = 0;
  while (args[i] === '-c') i += 2;
  return args[i] ?? '';
}

function classify(stderr: string): GitErrorCode {
  const s = stderr.toLowerCase();
  if (s.includes('not a git repository')) return 'NOT_A_GIT_REPO';
  if (
    s.includes('unknown revision') ||
    s.includes('bad revision') ||
    s.includes('ambiguous argument') ||
    s.includes('invalid object name') ||
    s.includes('invalid symmetric difference') ||
    s.includes('invalid revision range') ||
    s.includes('needed a single revision')
  ) {
    return 'REF_NOT_FOUND';
  }
  return 'GIT_FAILED';
}

/** Run git with a fixed argv; throws a classified GitError on any failure. */
export async function runGit(
  cwd: string,
  args: readonly string[],
  opts: { readonly timeoutMs?: number; readonly envExtra?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? GIT_TIMEOUT_MS;
  try {
    const { stdout } = await execFileAsync('git', [...args], {
      cwd,
      shell: false,
      env: { ...gitEnv(), ...opts.envExtra },
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  } catch (e) {
    const failure = typeof e === 'object' && e !== null ? e : {};
    const stderr = 'stderr' in failure ? String(failure.stderr) : '';
    const msg = e instanceof Error ? e.message : String(e);
    // execFile sets `killed` only when its own timeout (or maxBuffer) ended the run.
    if ('killed' in failure && failure.killed === true && !msg.includes('maxBuffer')) {
      throw new GitError('GIT_FAILED', `git ${subcommand(args)} timed out after ${timeoutMs / 1000}s`, stderr);
    }
    if (stderr === '' && msg.includes('ENOENT')) {
      // spawn reports ENOENT both for a missing binary and a missing cwd.
      const cwdOk = await fs.stat(cwd).then((st) => st.isDirectory(), () => false);
      throw new GitError(
        'GIT_FAILED',
        cwdOk ? 'git executable not found on PATH' : `working directory not found: ${cwd}`,
        msg,
      );
    }
    const code = classify(stderr);
    // stderr can be ~130 lines of `git <cmd>` usage — surface the one
    // actionable line (fatal/error/warning) instead of the whole dump.
    const lines = stderr.split('\n').map((l) => l.trim()).filter((l) => l !== '');
    const first = lines.find((l) => /^(fatal|error|warning|usage)/i.test(l)) ?? lines[0] ?? msg;
    throw new GitError(code, `git ${subcommand(args)} failed: ${first}`, stderr);
  }
}

/** Repo root (POSIX), or null when cwd is not inside a git work tree. */
export async function getRepoRoot(cwd: string): Promise<PosixPath | null> {
  try {
    const out = await runGit(cwd, ['rev-parse', '--show-toplevel']);
    return toPosixPath(out.trim());
  } catch {
    return null;
  }
}

export async function hasHeadCommit(cwd: string): Promise<boolean> {
  try {
    await runGit(cwd, ['rev-parse', '--verify', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

/** 40-char HEAD commit SHA. Throws GitError when unavailable. */
export async function getHeadSha(cwd: string): Promise<CommitSha> {
  const out = await runGit(cwd, ['rev-parse', 'HEAD']);
  const sha = parseCommitSha(out.trim());
  if (sha === null) throw new GitError('GIT_FAILED', `unexpected HEAD sha: ${out.trim()}`, out);
  return sha;
}

export interface RepoState {
  /** Path of cwd below the work-tree top (`--show-prefix`), '' or `dir/sub/`. */
  readonly prefix: string;
  /** HEAD commit, or null in a repository without commits. */
  readonly headSha: CommitSha | null;
}

/**
 * Prefix + HEAD in one `rev-parse` spawn. Throws GitError (NOT_A_GIT_REPO)
 * outside a work tree; a repo without commits retries without HEAD.
 */
export async function getRepoState(cwd: string): Promise<RepoState> {
  let out: string;
  try {
    out = await runGit(cwd, ['rev-parse', '--show-prefix', 'HEAD']);
  } catch (e) {
    if (!(e instanceof GitError) || e.code !== 'REF_NOT_FOUND') throw e;
    const prefixOnly = await runGit(cwd, ['rev-parse', '--show-prefix']);
    return { prefix: prefixOnly.split('\n')[0] ?? '', headSha: null };
  }
  const [prefix = '', sha = ''] = out.split('\n');
  const headSha = parseCommitSha(sha.trim());
  if (headSha === null) throw new GitError('GIT_FAILED', `unexpected HEAD sha: ${sha.trim()}`, out);
  return { prefix, headSha };
}

/**
 * Content of `rel` (a cwd-relative path) as committed at HEAD — the
 * post-image a `--base` diff analyzed. `cat-file blob` fails for trees,
 * gitlinks and missing paths, so those yield null like a deleted file.
 * `HEAD:./<rel>` resolves `rel` against cwd, so a specode root below the
 * work-tree top needs no prefix plumbing.
 */
export async function showFileAtHead(cwd: string, rel: string): Promise<string | null> {
  try {
    return normalizeEol(await runGit(cwd, ['cat-file', 'blob', `HEAD:./${rel}`]));
  } catch (e) {
    if (e instanceof GitError) return null;
    throw e;
  }
}

export { DIFF_ARGS, TEXT_PATHS_PER_CALL, diffArgsFor, getUnifiedDiff, runPinnedDiff } from './git-diff.js';

/** NUL-separated ls-files output: names are raw (no C-quoting, no trimming). */
function splitNul(out: string): PosixPath[] {
  return out
    .split('\0')
    .filter((l) => l.length > 0)
    .map((l) => gitPath(l));
}

/** All git-tracked files as POSIX paths relative to cwd. */
export async function listTrackedFiles(cwd: string): Promise<PosixPath[]> {
  return splitNul(await runGit(cwd, ['ls-files', '-z']));
}

/**
 * Untracked (but not ignored) files as POSIX paths relative to cwd. An
 * embedded repository shows up as `dir/` (callers skip non-regular files).
 */
export async function listUntrackedFiles(cwd: string): Promise<PosixPath[]> {
  return splitNul(await runGit(cwd, ['ls-files', '-z', '--others', '--exclude-standard']));
}

export interface WorkingFiles {
  readonly tracked: PosixPath[];
  readonly untracked: PosixPath[];
}

/**
 * Tracked and untracked files in one `ls-files` spawn. `-t` prefixes every
 * NUL-terminated entry with git's status tag (`H`/`M`/… for the index, `?`
 * for others), so even a file literally named `H x` keeps its name intact.
 */
export async function listWorkingFiles(cwd: string): Promise<WorkingFiles> {
  const out = await runGit(cwd, ['ls-files', '-z', '-t', '--cached', '--others', '--exclude-standard']);
  const tracked: PosixPath[] = [];
  const untracked: PosixPath[] = [];
  for (const entry of out.split('\0')) {
    if (entry.length < 2) continue;
    const path = gitPath(entry.slice(2));
    if (entry.charAt(0) === '?') untracked.push(path);
    else tracked.push(path);
  }
  return { tracked, untracked };
}

/**
 * Recent history for the Harness-Gap Loop: `git log --name-only` with \x1f
 * field separators (`\x1f<sha>\x1f<subject>` then file lines per commit).
 * Parsing lives in domain/learn.ts.
 */
export async function getCommitLog(cwd: string, maxCount: number): Promise<string> {
  return runGit(cwd, [
    '-c',
    'core.quotepath=false',
    'log',
    '-n',
    String(maxCount),
    '--name-only',
    '--format=%x1f%H%x1f%s',
  ]);
}

/**
 * Raw `git status --porcelain=v1 -z --untracked-files=all` output (NUL
 * separated; tracked changes and untracked, non-ignored files). Parsing
 * lives in domain/evidence-recording.ts.
 */
export async function getWorktreeStatus(cwd: string): Promise<string> {
  return runGit(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
}
