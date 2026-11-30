/**
 * Coded CLI failures (AGENTS.md §4): machine code + POSIX path + Why + Fix.
 * Commands return loose `{ error, issues, code, gitError }` outcomes; this
 * module turns them — and known thrown errors — into one CliFailure shape
 * that is rendered identically in text and `--json` modes. A machine code is
 * only ever taken from the structured `code` field (commands get it from
 * `errorOutcome`), never parsed back out of the message.
 */

import { PipelineError } from './pipeline.js';
import { GithubApiError } from '../adapters/github-http.js';
import { LABELS, paint, sanitize } from './formatter.js';
import { translateCli } from './i18n-ja.js';
import type { Locale } from '../domain/locale.js';

export interface CliIssue {
  readonly path: string;
  readonly message: string;
  readonly fix: string;
}

export interface CliFailure {
  readonly code: string;
  readonly message: string;
  readonly why: string;
  readonly fix: string;
  readonly file?: string;
  readonly line?: number;
  readonly issues?: readonly CliIssue[];
}

/** Common shape every `cmdX` returns. */
export interface CommandOutcome<T> {
  readonly result?: T;
  readonly error?: string;
  readonly issues?: readonly CliIssue[];
  readonly gitError?: string;
  /** Machine code set by commands that already classify their failure. */
  readonly code?: string;
  readonly failure?: CliFailure;
}

export class CliError extends Error {
  readonly failure: CliFailure;
  constructor(failure: CliFailure) {
    super(failure.message);
    this.name = 'CliError';
    this.failure = failure;
  }
}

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

function configFailure(message: string, issues: readonly CliIssue[], file = 'specode.yaml'): CliFailure {
  const notFound = /not found/i.test(message) && issues.length === 0;
  if (notFound) {
    return {
      code: 'CONFIG_NOT_FOUND',
      message,
      why: 'Every specode command reads its rules from specode.yaml.',
      fix: 'Run `specode init` in the repository root (or pass --config <path>).',
      file,
    };
  }
  return {
    code: 'CONFIG_INVALID',
    message,
    why: 'specode.yaml (or a preset it references) failed schema validation, so no check can run.',
    fix: issues[0]?.fix ?? `Fix the listed fields in ${file}.`,
    file,
    ...(issues.length > 0 ? { issues } : {}),
  };
}

/**
 * A failure that already carries its machine code — a coded PipelineError, or
 * a command's `codedFailure`. Why / Fix and the location come from the first
 * issue: `path:line` gives file + line, a flag name (`--base`) gives no file,
 * anything else is the file itself (POSIX-normalised).
 */
function codedFailure(code: string, message: string, issues: readonly CliIssue[]): CliFailure {
  const first = issues[0];
  const path = first?.path.replace(/\\/g, '/');
  const loc = /^(.*?):(\d+)$/.exec(path ?? '');
  const where =
    path === undefined || path.startsWith('--')
      ? {}
      : loc?.[1] !== undefined
        ? { file: loc[1], line: Number(loc[2]) }
        : { file: path };
  return {
    code,
    message,
    why: first?.message.replace(/^Why:\s*/, '') ?? `${code} stopped the command before it completed.`,
    fix: first?.fix ?? 'Resolve the problem named in the message above, then re-run the command.',
    ...where,
    ...(issues.length > 1 ? { issues: issues.slice(1) } : {}),
  };
}

/**
 * A numeric flag outside its range (exit 2). `expected` reads as a noun
 * phrase ("an integer between 1 and 5000"); `example` is a valid value.
 */
export function invalidFlagValue(
  flag: string,
  received: string,
  expected: string,
  example: string,
): { code: string; error: string; failure: CliFailure } {
  const code = 'INVALID_FLAG_VALUE';
  const message = `${code}: invalid --${flag} ${JSON.stringify(received)}: expected ${expected}`;
  return {
    code,
    error: message,
    failure: {
      code,
      message,
      why: `--${flag} accepts ${expected}, but received ${JSON.stringify(received)}; nothing was run.`,
      fix: `Pass --${flag} ${example} (or any value in that range), or omit --${flag} to use the default.`,
    },
  };
}

/** Normalise any command outcome without a result into a CliFailure. */
export function toFailure(command: string, outcome: CommandOutcome<unknown>): CliFailure {
  if (outcome.failure !== undefined) return outcome.failure;
  const message = outcome.error ?? `${command} failed`;
  if (outcome.gitError !== undefined) return gitFailure(outcome.gitError, message);
  const issues = outcome.issues ?? [];
  if (outcome.code !== undefined) return codedFailure(outcome.code, message, issues);
  if (issues.length > 0 || /specode\.yaml|preset/i.test(message)) return configFailure(message, issues);
  return {
    code: `${command.toUpperCase().replace(/-/g, '_')}_FAILED`,
    message,
    why: `\`specode ${command}\` could not complete.`,
    fix: 'Follow the instruction in the message above, then re-run the command.',
  };
}

function isGitErrorLike(e: unknown): e is Error & { code: string } {
  return e instanceof Error && e.name === 'GitError' && 'code' in e && typeof e.code === 'string';
}

/**
 * Loose outcome for a thrown config/pipeline or git error, keeping its code
 * (`code` / `gitError`) so `toFailure` renders the specific Why and Fix;
 * null for anything else (the caller rethrows).
 */
export function errorOutcome(
  e: unknown,
): { error: string; issues?: readonly CliIssue[]; code?: string; gitError?: string; failure?: CliFailure } | null {
  if (e instanceof PipelineError) {
    const coded = e.code !== undefined ? { code: e.code } : {};
    // A config error that knows its file (`--config ci.yaml`) keeps it.
    const located = e.code === undefined && e.file !== undefined ? { failure: configFailure(e.message, e.issues, e.file) } : {};
    return { error: e.message, issues: e.issues, ...coded, ...located };
  }
  return isGitErrorLike(e) ? { error: e.message, gitError: e.code } : null;
}

/** Map known thrown errors to a failure; null for genuinely unexpected ones. */
export function failureFromError(e: unknown, inCi = false): CliFailure | null {
  if (e instanceof CliError) return e.failure;
  if (e instanceof PipelineError) {
    return e.code !== undefined ? codedFailure(e.code, e.message, e.issues) : configFailure(e.message, e.issues, e.file);
  }
  if (isGitErrorLike(e)) return gitFailure(e.code, e.message, inCi);
  if (e instanceof GithubApiError) {
    return {
      code: `GITHUB_${e.kind.toUpperCase()}`,
      message: `github: ${e.message}`,
      why: 'The GitHub API call did not succeed.',
      fix: 'Check GITHUB_TOKEN permissions and the repository/PR arguments, then retry.',
    };
  }
  return null;
}

/** The coded block (AGENTS.md §4): marker + code + location, then Detected / Why / Fix and issues. */
function formatBlock(marker: string, f: CliFailure, color: boolean, locale: Locale): string {
  const t = (s: string): string => translateCli(s, locale);
  const L = LABELS[locale];
  const loc = f.file !== undefined ? `  ${paint(color, 'cyan', `${f.file}${f.line !== undefined ? `:${f.line}` : ''}`)}` : '';
  const lines = [
    `${marker} ${paint(color, 'bold', f.code)}${loc}`,
    `  ${L.detected}: ${sanitize(t(f.message))}`,
    `  ${L.why}: ${t(f.why)}`,
    `  ${L.fix}: ${t(f.fix)}`,
  ];
  for (const i of f.issues ?? []) {
    lines.push(`  - ${sanitize(i.path)}: ${sanitize(t(i.message))}`);
    // The top-level fix is often derived from the first issue: repeating the
    // same sentence under it is noise, not information.
    if (i.fix !== f.fix) lines.push(`    ${L.fix}: ${sanitize(t(i.fix))}`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatFailure(f: CliFailure, color: boolean, locale: Locale = 'en'): string {
  return formatBlock(paint(color, 'red', '✖'), f, color, locale);
}

/** A warning keeps the coded block but reads ⚠, not ✖ — the command still succeeded. */
export function formatWarning(f: CliFailure, color: boolean, locale: Locale = 'en'): string {
  return formatBlock(paint(color, 'yellow', '⚠'), f, color, locale);
}
