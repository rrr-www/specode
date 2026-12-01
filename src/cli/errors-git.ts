/**
 * Git-related CLI failures: hint catalog, shallow-history detection and the
 * `gitFailure` constructor. Split out of errors.ts so the failure-shape
 * module stays focused on structure.
 */

import type { CliFailure } from './errors.js';

const GIT_HINTS: Record<string, { why: string; fix: string }> = {
  NOT_A_GIT_REPO: {
    why: 'specode diffs against git history, so it must run inside a git work tree.',
    fix: 'Run the command inside a git repository (or `git init` first), or pass --cwd <repo>.',
  },
  REF_NOT_FOUND: {
    why: 'The base ref to diff against does not exist in this clone.',
    fix: 'Pass an existing ref with --base (e.g. `--base origin/main`); in CI fetch full history with `fetch-depth: 0`.',
  },
  GIT_FAILED: {
    why: 'A git command failed, so the diff could not be computed.',
    fix: 'Run the git command shown above manually to see the full error, then fix the repository state.',
  },
};

/** Shallow clones lose the merge base: `git diff base...HEAD` cannot run. */
export function isMissingHistory(message: string): boolean {
  return /no merge base|unknown revision|bad object|bad revision|invalid object name|ambiguous argument|shallow/i.test(message);
}

/** The quoted name git rejected ('nope...HEAD' → 'nope'), or undefined. */
function refFromMessage(message: string): string | undefined {
  const ref = /'([^'\n]+)'/.exec(message)?.[1]?.replace(/\.{2,3}HEAD$|^HEAD\.{2,3}/, '');
  return ref !== undefined && ref !== '' ? ref : undefined;
}

export function gitFailure(code: string, message: string, inCi = false): CliFailure {
  if (inCi && (code === 'REF_NOT_FOUND' || isMissingHistory(message))) {
    return {
      code: 'GIT_HISTORY_MISSING',
      message,
      why: 'The PR base commit is not in this clone (shallow checkout), so the PR diff cannot be computed.',
      fix: 'Set `fetch-depth: 0` on actions/checkout in the workflow.',
    };
  }
  const hint = GIT_HINTS[code] ?? GIT_HINTS['GIT_FAILED'];
  const shallow = code === 'GIT_FAILED' && isMissingHistory(message);
  // Raw git stderr leads with jargon ("fatal: ambiguous argument …"), so a
  // plain-language summary of what went wrong goes first for REF_NOT_FOUND.
  const summary =
    code === 'REF_NOT_FOUND'
      ? `${refFromMessage(message) !== undefined ? `base ref ${JSON.stringify(refFromMessage(message))} not found` : 'the base ref could not be resolved'} — `
      : '';
  return {
    code,
    message: `${summary}${message}`,
    why: hint?.why ?? '',
    fix: shallow ? 'Fetch full history (`git fetch --unshallow`, or `fetch-depth: 0` in CI) and retry.' : (hint?.fix ?? ''),
  };
}

export function isGitErrorLike(e: unknown): e is Error & { code: string } {
  return e instanceof Error && e.name === 'GitError' && 'code' in e && typeof e.code === 'string';
}
