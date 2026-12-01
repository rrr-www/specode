/**
 * The coded usage error (AGENTS.md §4): every argv mistake is reported with a
 * code, a Why and a single-action Fix. Kept apart from the parser so both the
 * option tables and the error details stay small and easy to scan.
 */

import { suggestName } from '../domain/suggest.js';

const HOOK_WHY = '`hook` takes exactly one hook name, `stop` (the Claude Code Stop hook); any other name would run nothing.';
const HOOK_FIX = 'Use `specode hook stop` as the hook command.';
const HELP_WHY = '`help` takes at most one command name; a second argument would be ignored.';
const HELP_FIX = 'Use `specode help` for the full usage or `specode help <command>` for one command.';
const COMPLETION_WHY = '`completion` takes exactly one supported shell name; any other value would print no usable script.';
const COMPLETION_FIX = 'Run `specode completion <shell>` with one of: bash, zsh, fish.';

export interface UsageDetail {
  readonly code?: string;
  readonly why?: string;
  readonly fix?: string;
}

/** Usage error; carries the command when one was recognised, plus code / Why / Fix. */
export class UsageError extends Error {
  readonly command: string | null;
  readonly code: string;
  readonly why: string;
  readonly fix: string;
  constructor(message: string, command: string | null, detail: UsageDetail = {}) {
    super(message);
    this.name = 'UsageError';
    this.command = command;
    this.code = detail.code ?? 'USAGE';
    this.why = detail.why ?? 'The command line could not be parsed.';
    this.fix = detail.fix ?? 'Run `specode --help` and correct the command or flag.';
  }
}

/** The coded failure (AGENTS.md §4) a usage error is reported as. */
export function usageFailure(e: UsageError): { code: string; message: string; why: string; fix: string } {
  return { code: e.code, message: e.message, why: e.why, fix: e.fix };
}

/**
 * A positional argument a command does not take (UNEXPECTED_ARGUMENT), plus
 * an already-formatted ` — did you mean "x"?` suffix when one applies.
 */
export function strayArgumentError(command: string, stray: string, didYouMean: string): UsageError {
  const evidence = command === 'evidence';
  const hint = evidence ? ' — put the command to record after `--`' : '';
  return new UsageError(`unexpected argument "${stray}" for \`${command}\`${hint}${didYouMean}`, command, {
    code: 'UNEXPECTED_ARGUMENT',
    why:
      command === 'hook'
        ? HOOK_WHY
        : command === 'help'
          ? HELP_WHY
          : command === 'completion'
            ? COMPLETION_WHY
            : `\`${command}\` takes no positional arguments, so the extra argument would have been ignored silently.`,
    fix:
      command === 'hook'
        ? HOOK_FIX
        : command === 'help'
          ? HELP_FIX
          : command === 'completion'
            ? COMPLETION_FIX
            : evidence
              ? 'Put the command to record after `--`: `specode evidence --kind <name> -- <command...>`.'
              : 'Remove the extra argument (the value of a flag goes right after the flag, e.g. `--base <git-ref>`).',
  });
}

/**
 * node parseArgs' unknown-option error, plus a did-you-mean when the flag is
 * close to a known option. A global option points at `specode --help` — the
 * per-command topics do not list it — a command option at `specode help <cmd>`.
 */
export function flagError(
  msg: string,
  command: string | null,
  optionNames: readonly string[],
  globalNames: readonly string[],
): UsageError {
  const bad = /Unknown option '(--[^']+)'/.exec(msg)?.[1];
  const suggestion = bad !== undefined ? suggestName(bad, optionNames) : undefined;
  if (suggestion === undefined) return new UsageError(msg, command);
  const help = command !== null && !globalNames.includes(suggestion) ? `specode help ${command}` : 'specode --help';
  return new UsageError(`${msg} — did you mean "${suggestion}"?`, command, {
    fix: `Run \`${help}\` to list the options you can use.`,
  });
}
