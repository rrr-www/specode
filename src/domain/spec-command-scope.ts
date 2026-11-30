/**
 * Scope `mutation.specCommand` to the locked spec files. The spec judge's
 * score must measure the tests a human approved — never a test file the
 * runner happens to pick up on its own (e.g. an unlocked `*.test.ts` next
 * to the specs). A runner is recognised only where argv provably invokes it
 * and forwards the rest (`vitest`, `npx vitest`, `npm exec vitest`,
 * `.venv/bin/python -m pytest`, `/usr/bin/node <path>/jest.js` — see
 * spec-command-runner.ts): then its argv is rewritten to the locked files
 * it collects under default discovery. Everything else —
 * `npm run`, `pnpm`/`yarn` script names, make targets, shell wrappers —
 * runs unchanged and is reported as scope `command`, never claimed as
 * "locked specs only". Pure module — no I/O.
 */

import type { SpecScope } from './mutation.js';
import type { Runner } from './spec-command-runner.js';
import { runnerOf } from './spec-command-runner.js';

export interface ScopedSpecCommand {
  readonly scope: SpecScope;
  readonly argv: readonly string[];
}

// vitest mode words (`vitest run`): positional but not file arguments.
// jest and pytest take none — every bare token after them is a pattern/path.
const VITEST_MODES = new Set(['run', 'related', 'bench', 'dev', 'watch', 'ui', 'typecheck', 'list', 'collect', 'init']);

// Flags whose value can never be a file path or file-glob that would widen
// the scope back: test-name filters and run knobs only. Anything else a
// runner accepts as a separate-token value (config, roots, path patterns)
// is dropped with its flag.
const VALUE_FLAGS = new Set([
  '-t', '--testNamePattern',
  '-k', '-m',
  '--reporter', '--maxWorkers', '--pool', '--environment',
  '--tb', '--maxfail', '--junitxml', '--deselect', '--ignore', '--rootdir',
]);

// Flags that take no value and cannot widen the file selection.
const BOOL_FLAGS = new Set([
  '-x', '--exitfirst', '-q', '-v', '--verbose', '--silent', '-s',
  '--bail', '--coverage', '--runInBand', '--colors', '--no-colors', '--run', '--',
]);

/**
 * Files the runner collects as tests under its DEFAULT discovery — the only
 * locked files safe to pass explicitly. Default patterns only: vitest
 * `*.{test,spec}.?(c|m)[jt]s?(x)`, jest `__tests__/**` (any depth) +
 * `*.{spec,test}.[jt]s?(x)` (no .mjs/.cjs), pytest `test_*.py` + `*_test.py`.
 */
const COLLECTABLE: Readonly<Record<Runner, RegExp>> = {
  vitest: /\.(?:test|spec)\.[cm]?[jt]sx?$/,
  jest: /(?:^|\/)__tests__\/.+\.[jt]sx?$|\.(?:spec|test)\.[jt]sx?$/,
  pytest: /(?:^|\/)test_[^/]*\.py$|_test\.py$/,
};

/**
 * A locked source file the runner could still collect under custom config
 * (`vitest include`, jest `testMatch`, pytest `python_files`) — its real
 * scope is then unverifiable, so the command falls back to `command` scope.
 * Locked non-code files (fixtures, docs) can never be collected: dropped.
 */
const RUNNER_CODE: Readonly<Record<Runner, RegExp>> = {
  vitest: /\.[cm]?[jt]sx?$/,
  jest: /\.[cm]?[jt]sx?$/,
  pytest: /\.py$/,
};

function flagName(tok: string): string {
  const eq = tok.indexOf('=');
  return eq === -1 ? tok : tok.slice(0, eq);
}

/**
 * Rewrite `argv` so a recognised runner executes exactly the collectable
 * subset of `specFiles`. Tokens before the runner (`npx`, `python -m`,
 * `env` assignments) are kept; after it, mode words and safe flags survive
 * while every file argument or filter is replaced by the locked list.
 * A flag outside the allowlist is never dropped silently: a config or
 * path-pattern flag can change WHAT runs (pytest `-c` alone swaps the
 * collection rules), so the call is then unverifiable — `command` scope.
 * Vitest positional arguments are substring filters (case-insensitive,
 * matched on the dir-relative path): a locked path also selects an unlocked
 * file ending with it. `repoFiles` lets the emitted filters be checked
 * against every file vitest could collect; without it — or when the match
 * is not exactly the locked set — vitest cannot be scoped. Without a
 * recognised runner — or when a locked source file makes the collected set
 * unverifiable — the argv is returned untouched as scope `command`.
 */
export function scopeToLockedSpecs(
  argv: readonly string[],
  specFiles: readonly string[],
  repoFiles?: readonly string[],
): ScopedSpecCommand {
  const found = runnerOf(argv);
  if (found === null || specFiles.length === 0) return { scope: 'command', argv };
  const collectable = specFiles.filter((f) => COLLECTABLE[found.runner].test(f));
  const indeterminate = specFiles.some(
    (f) => !COLLECTABLE[found.runner].test(f) && RUNNER_CODE[found.runner].test(f),
  );
  if (collectable.length === 0 || indeterminate) return { scope: 'command', argv };
  // Under `npm exec` without a pre-runner `--`, npm still treats the first
  // `--` AFTER the runner as its separator: args behind it reach the
  // runner verbatim, so they can be validated like direct runner args.
  // Flags npm parses itself (anything `-` before that point) are eaten —
  // an eaten `-t`'s value would become a positional filter — unverifiable.
  let postSep = -1;
  if (found.npmEatsFlags) {
    for (let k = found.index + 1; k < argv.length; k += 1) {
      const t = argv[k]!;
      if (t === '--') {
        postSep = k;
        break;
      }
      if (t.startsWith('-')) return { scope: 'command', argv };
    }
  }
  // jest's exact-path flag must sit behind npm's separator to arrive.
  if (found.runner === 'jest' && found.npmEatsFlags && postSep === -1) {
    return { scope: 'command', argv };
  }
  if (found.runner === 'vitest' && !vitestSelectsExactly(collectable, repoFiles)) {
    return { scope: 'command', argv };
  }
  const out: string[] = argv.slice(0, found.index);
  if (found.insertSep) out.push('--');
  out.push(argv[found.index]!);
  if (found.runner === 'jest' && postSep === -1) out.push('--runTestsByPath');
  let positional = false;
  for (let i = found.index + 1; i < argv.length; i++) {
    const tok = argv[i]!;
    if (i === postSep) {
      out.push('--');
      if (found.runner === 'jest') out.push('--runTestsByPath');
      continue;
    }
    if (tok.startsWith('-')) {
      const name = flagName(tok);
      if (tok.includes('=')) {
        if (VALUE_FLAGS.has(name) || BOOL_FLAGS.has(name)) out.push(tok);
        else return { scope: 'command', argv };
        continue;
      }
      if (BOOL_FLAGS.has(tok)) {
        // A `--` that REACHES vitest ends its filter list — the locked
        // paths appended behind it would not filter, and vitest would run
        // everything it discovers. (jest/pytest keep positionals
        // positional past `--`; npm's own separator is handled above.)
        if (tok === '--' && found.runner === 'vitest') return { scope: 'command', argv };
        out.push(tok);
      } else if (VALUE_FLAGS.has(tok)) {
        out.push(tok);
        if (i + 1 < argv.length) out.push(argv[++i]!);
      } else if (found.runner === 'jest' && tok === '--runTestsByPath') {
        // Already emitted for jest above — exact-path mode is what the
        // rewrite relies on. (`--runTestsByPath=false` has `=` → command.)
      } else return { scope: 'command', argv };
      continue;
    }
    if (!positional && found.runner === 'vitest' && VITEST_MODES.has(tok)) {
      out.push(tok);
      continue;
    }
    positional = true;
    // File arguments and name/path filters: replaced by the locked list.
  }
  return { scope: 'locked-files', argv: [...out, ...collectable] };
}

/**
 * Would vitest's substring filters (`filterTestFiles`: the candidate's
 * dir-relative path includes the filter, case-insensitive) select exactly
 * `collectable` and nothing else? Verified against `repoFiles` — the files
 * vitest's default discovery could see. Undefined listing → unprovable.
 */
function vitestSelectsExactly(collectable: readonly string[], repoFiles: readonly string[] | undefined): boolean {
  if (repoFiles === undefined) return false;
  const filters = collectable.map((f) => f.toLowerCase());
  const selected = repoFiles.filter(
    (c) => COLLECTABLE.vitest.test(c) && filters.some((f) => c.toLowerCase().includes(f)),
  );
  return selected.length === collectable.length && selected.every((s) => collectable.includes(s));
}
