/**
 * Lightweight argv parsing on Node's util.parseArgs — no CLI framework.
 * - global flags may come before or after the command (`--json check`);
 * - a missing command is a coded error unless --help / --version is given;
 * - stray positionals are rejected as UNEXPECTED_ARGUMENT, before and after
 *   `--` (only `evidence -- <cmd...>` takes them);
 * - a single-value flag given twice is rejected instead of last-one-wins.
 */

import { parseArgs } from 'node:util';
import { HOOK_NAMES, isHookName } from '../domain/agent-hook.js';
import { suggestName } from '../domain/suggest.js';
import { flagError, strayArgumentError, UsageError } from './usage-error.js';

export { UsageError, usageFailure } from './usage-error.js';

/** Documents `specode schema <name>` can emit a JSON Schema for. */
export const SCHEMA_NAMES = ['config', 'lock', 'json'] as const;
export type SchemaName = (typeof SCHEMA_NAMES)[number];
export function isSchemaName(name: string): name is SchemaName {
  return (SCHEMA_NAMES as readonly string[]).includes(name);
}

/** Shells `specode completion <shell>` can emit a script for. */
export const COMPLETION_SHELLS = ['bash', 'zsh', 'fish'] as const;
export type CompletionShell = (typeof COMPLETION_SHELLS)[number];
export function isCompletionShell(name: string): name is CompletionShell {
  return COMPLETION_SHELLS.some((s) => s === name);
}

export interface CliArgs {
  readonly command: string | null;
  readonly options: Record<string, string | boolean | undefined>;
  readonly positionals: readonly string[];
}

export type OptionSpec = { type: 'string' | 'boolean'; short?: string; default?: string | boolean };

export const GLOBAL_OPTIONS: Record<string, OptionSpec> = {
  json: { type: 'boolean', default: false },
  'no-color': { type: 'boolean', default: false },
  config: { type: 'string' },
  cwd: { type: 'string' },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'v', default: false },
};

export const COMMAND_OPTIONS: Record<string, Record<string, OptionSpec>> = {
  init: {
    greenfield: { type: 'boolean', default: false },
    brownfield: { type: 'boolean', default: false },
    'with-ci': { type: 'boolean', default: false },
    'with-skills': { type: 'boolean', default: false },
    'no-skills': { type: 'boolean', default: false },
    factory: { type: 'boolean', default: false },
    'with-remediation': { type: 'boolean', default: false },
    'with-hooks': { type: 'boolean', default: false },
    'with-instructions': { type: 'boolean', default: false },
    example: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
  lock: { reason: { type: 'string' } },
  check: {
    base: { type: 'string' },
    all: { type: 'boolean', default: false },
    'allow-spec-change': { type: 'boolean', default: false },
    format: { type: 'string' },
  },
  mutate: { base: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
  evidence: { kind: { type: 'string' }, timeout: { type: 'string' } },
  audit: { base: { type: 'string' } },
  remediate: { base: { type: 'string' }, 'allow-spec-change': { type: 'boolean', default: false } },
  'resolve-threads': { repo: { type: 'string' }, pr: { type: 'string' }, token: { type: 'string' } },
  learn: { max: { type: 'string' }, 'open-issues': { type: 'boolean', default: false }, repo: { type: 'string' } },
  describe: { 'no-llm': { type: 'boolean', default: false } },
  impact: { base: { type: 'string' } },
  gc: {},
  stats: { since: { type: 'string' }, max: { type: 'string' } },
  hook: { base: { type: 'string' } },
  card: {
    base: { type: 'string' },
    'no-llm': { type: 'boolean', default: false },
    'allow-spec-change': { type: 'boolean', default: false },
    output: { type: 'string', short: 'o' },
  },
  ci: {
    base: { type: 'string' },
    all: { type: 'boolean', default: false },
    'no-llm': { type: 'boolean', default: false },
    'allow-spec-change': { type: 'boolean', default: false },
  },
  help: {},
  completion: {},
  schema: {},
};

export const COMMANDS = Object.keys(COMMAND_OPTIONS);

const GLOBAL_NAMES = Object.keys(GLOBAL_OPTIONS).map((n) => `--${n}`);

/** The value list a mistyped named positional is matched against for a suggestion. */
const NAMED_POSITIONALS: Partial<Record<string, readonly string[]>> = {
  hook: HOOK_NAMES,
  help: COMMANDS,
  completion: COMPLETION_SHELLS,
  schema: SCHEMA_NAMES,
};

/** Read a string-typed option; undefined when absent or not a string. */
export function optString(options: CliArgs['options'], key: string): string | undefined {
  const v = options[key];
  return typeof v === 'string' ? v : undefined;
}

/** True when `--json` is a flag of specode itself, not of a command recorded after `--`. */
export function wantsJson(argv: readonly string[]): boolean {
  const dd = argv.indexOf('--');
  return (dd < 0 ? argv : argv.slice(0, dd)).includes('--json');
}

/** No command: say so, and name the value flag that swallowed a command name, if any. */
function missingCommand(values: CliArgs['options']): UsageError {
  const why = 'specode runs exactly one command per invocation; without one nothing was checked.';
  for (const [name, spec] of Object.entries(GLOBAL_OPTIONS)) {
    const value = values[name];
    if (spec.type !== 'string' || typeof value !== 'string') continue;
    if (Object.hasOwn(COMMAND_OPTIONS, value)) {
      return new UsageError(`no command given — --${name} took "${value}" as its value`, null, {
        code: 'COMMAND_MISSING',
        why,
        fix: `Give --${name} its own value after the command: \`specode ${value} --${name} <path>\`.`,
      });
    }
    // A path or filename is a real value, not a mistyped command name.
    const suggestion = /[/\\.]/.test(value) ? undefined : suggestName(value, COMMANDS);
    if (suggestion !== undefined) {
      return new UsageError(`no command given — --${name} took "${value}" as its value — did you mean "${suggestion}"?`, null, {
        code: 'COMMAND_MISSING',
        why,
        fix: `Give --${name} its own value after the command: \`specode ${suggestion} --${name} <path>\`.`,
      });
    }
  }
  return new UsageError('no command given', null, {
    code: 'COMMAND_MISSING',
    why,
    fix: 'Add a command, e.g. `specode check` (`specode --help` lists them all).',
  });
}

/** Split leading global flags off argv: `--json --cwd x check …` → command `check`. */
function splitCommand(argv: readonly string[]): { globals: string[]; command: string | undefined; rest: string[] } {
  const globals: string[] = [];
  let i = 0;
  while (i < argv.length) {
    const tok = argv[i] ?? '';
    if (!tok.startsWith('-') || tok === '--') break;
    globals.push(tok);
    const name = tok.replace(/^--?/, '').split('=')[0] ?? '';
    const spec = GLOBAL_OPTIONS[name] ?? Object.values(GLOBAL_OPTIONS).find((o) => o.short === name);
    if (spec?.type === 'string' && !tok.includes('=') && i + 1 < argv.length) globals.push(argv[++i] ?? '');
    i++;
  }
  return { globals, command: argv[i], rest: argv.slice(i + 1) };
}

/** Parse argv (without node/script). Throws UsageError on bad usage. */
export function parseCli(argv: readonly string[]): CliArgs {
  const { globals, command, rest } = splitCommand(argv);
  if (command === undefined || command === '--') {
    const { values } = parse(globals, GLOBAL_OPTIONS, null);
    if (values.version !== true && values.help !== true) throw missingCommand(values);
    return { command: null, options: values, positionals: [] };
  }
  // Own keys only: `toString` / `constructor` are not commands.
  if (!Object.hasOwn(COMMAND_OPTIONS, command)) {
    const suggestion = suggestName(command, COMMANDS);
    throw new UsageError(
      suggestion === undefined
        ? `unknown command "${command}" — expected one of: ${COMMANDS.join(', ')}`
        : `unknown command "${command}" — did you mean "${suggestion}"?`,
      null,
      suggestion === undefined
        ? {}
        : { fix: `Run \`specode help ${suggestion}\` for the usage and examples of \`${suggestion}\`.` },
    );
  }
  const dd = rest.indexOf('--');
  const flags = [...globals, ...(dd < 0 ? rest : rest.slice(0, dd))];
  const parsed = parse(flags, { ...GLOBAL_OPTIONS, ...COMMAND_OPTIONS[command] }, command);
  // `hook`, `help` and `completion` each take one positional, validated
  // against its own name list; `describe` and `impact` take any number of
  // positional file targets; anything else is a stray argument.
  const first = parsed.positionals[0] ?? '';
  const named =
    command === 'describe' || command === 'impact'
      ? parsed.positionals.length
      : (command === 'hook' && isHookName(first)) ||
          (command === 'help' && Object.hasOwn(COMMAND_OPTIONS, first)) ||
          (command === 'completion' && isCompletionShell(first)) ||
          (command === 'schema' && isSchemaName(first))
        ? 1
        : 0;
  const stray = parsed.positionals[named];
  if (stray !== undefined) {
    const candidates = NAMED_POSITIONALS[command];
    const suggestion =
      candidates !== undefined && !candidates.includes(stray) ? suggestName(stray, candidates) : undefined;
    const didYouMean = suggestion !== undefined ? ` — did you mean "${suggestion}"?` : '';
    throw strayArgumentError(command, stray, didYouMean);
  }
  const after = dd < 0 ? [] : rest.slice(dd + 1);
  if (command !== 'evidence' && after[0] !== undefined) {
    throw new UsageError(`unexpected argument "${after[0]}" after \`--\` for \`${command}\``, command, {
      code: 'UNEXPECTED_ARGUMENT',
      why: `\`${command}\` takes no arguments after \`--\`, so they would have been ignored silently.`,
      fix: 'Remove `--` and everything after it (only `specode evidence -- <command...>` takes arguments there).',
    });
  }
  return { command, options: parsed.values, positionals: named > 0 ? parsed.positionals : after };
}

function parse(args: readonly string[], options: Record<string, OptionSpec>, command: string | null) {
  try {
    const parsed = parseArgs({ args: [...args], options, allowPositionals: true, strict: true, tokens: true });
    const seen = new Set<string>();
    for (const t of parsed.tokens) {
      if (t.kind !== 'option' || options[t.name]?.type !== 'string') continue;
      if (seen.has(t.name)) throw new UsageError(`--${t.name} given more than once`, command);
      seen.add(t.name);
    }
    return parsed;
  } catch (e) {
    if (e instanceof UsageError) throw e;
    // node's unknown-option hint ends `as in '-- "--x"` and never closes the
    // single quote it opened — repair the punctuation before showing it.
    const msg = (e instanceof Error ? e.message : String(e)).replace(/(as in '-- "[^"]+")$/, "$1'");
    const scoped = command !== null ? (COMMAND_OPTIONS[command] ?? {}) : {};
    throw flagError(msg, command, [...GLOBAL_NAMES, ...Object.keys(scoped).map((n) => `--${n}`)], GLOBAL_NAMES);
  }
}

// The English help text lives in usage-en.ts; re-exported for existing importers.
export { USAGE } from './usage-en.js';
