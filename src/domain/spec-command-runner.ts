/**
 * Recognise the test-runner token inside an argv for spec-command-scope.ts.
 * A runner is found only where argv provably invokes it and forwards the
 * rest (`vitest`, `npx vitest`, `npm exec vitest`, `.venv/bin/python -m
 * pytest`, `/usr/bin/node <path>/jest.js`). A wrapper that resolves its next
 * token through package.json scripts, shell scripts or a task runner
 * (`npm run vitest`, `pnpm vitest`, `yarn vitest`, `poetry run`, `uv run`,
 * make) may not forward the file arguments we append — or even run the
 * named tool — so it is never a locked-files scope. Pure module — no I/O.
 */

export type Runner = 'vitest' | 'jest' | 'pytest';

const RUNNER_PATH = /(?:^|[/\\])(vitest|jest|pytest)(?:\.(?:m?js|cjs|exe|cmd|bat|ps1|sh))?$/;

/** `python -m pytest`: the interpreter forms (python3.12, pypy3, py). */
const PY_INTERPRETER = /^(?:python(?:\d+(?:\.\d+)*)?|pypy(?:\d+(?:\.\d+)*)?|py)(?:\.exe)?$/i;
/** `node ./node_modules/.bin/vitest`: the next token is a script path. */
const JS_INTERPRETER = /^(?:node|nodejs)(?:\.exe)?$/i;
/** Executable name of a token: `.venv/bin/python` is `python`. */
const basename = (tok: string): string => tok.slice(Math.max(tok.lastIndexOf('/'), tok.lastIndexOf('\\')) + 1);
/** `env CI=1 vitest`: assignments before the wrapped command. */
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// Flags of `npx`/`npm exec`/`pnpm exec`/`bunx`/`bun x` that take no value and
// cannot redirect which executable runs (a `-p`/`-c` wrapper flag can).
const EXEC_FLAGS = new Set(['-y', '--yes', '--no-install', '--no', '-q', '--quiet']);
// Python flags whose NEXT token is a value, not the `-m` module.
const PY_VALUE_FLAGS = new Set(['-W', '-X']);

/**
 * Index of the runner token, or null when argv does not invoke it in a way
 * whose remaining arguments provably reach it.
 */
export interface FoundRunner {
  readonly index: number;
  readonly runner: Runner;
  /**
   * `npm exec` parses `--flags` itself: only args after a `--` reach the
   * command. True when the runner was found through `npm exec` with no
   * `--` before it — flags we append would be eaten.
   */
  readonly npmEatsFlags: boolean;
  /**
   * `npx` only auto-inserts `--` in simple cases (a flag like `--no`
   * suppresses it), so the rewrite must emit its own `--` before the
   * runner token to prove appended flags arrive.
   */
  readonly insertSep: boolean;
}

export function runnerOf(argv: readonly string[]): FoundRunner | null {
  let i = 0;
  let npmEatsFlags = false;
  let insertSep = false;
  while (i < argv.length) {
    const tok = argv[i]!;
    const m = RUNNER_PATH.exec(tok);
    if (m !== null) return { index: i, runner: m[1] as Runner, npmEatsFlags, insertSep };
    // Interpreters and wrappers are matched on the executable's basename —
    // `.venv/bin/python` is the same interpreter as `python` (the location
    // does not change how its arguments reach the module it runs).
    const base = basename(tok);
    if (base === 'env') {
      // Only `env NAME=value …` assignments pass through unchanged; `env`
      // flags (-i, -u, -S, -C) can reshape the rest — not verifiable.
      for (i += 1; i < argv.length && ENV_ASSIGN.test(argv[i]!); i += 1);
      continue;
    }
    if (base === 'npx' || base === 'bunx' || (base === 'bun' && argv[i + 1] === 'x')) {
      // bunx/bun forward everything verbatim. npx hands args to npm — its
      // auto `--` insertion covers plain `npx jest` but is suppressed by
      // flags such as `--no`, so the rewrite inserts one itself.
      const isNpx = base === 'npx';
      i += base === 'bun' ? 2 : 1;
      let sawSep = false;
      while (i < argv.length && (argv[i] === '--' || EXEC_FLAGS.has(argv[i]!))) {
        if (argv[i] === '--') sawSep = true;
        i += 1;
      }
      npmEatsFlags = false;
      if (isNpx && !sawSep) insertSep = true;
      continue; // the binary name must be the runner itself
    }
    if ((base === 'npm' || base === 'pnpm') && argv[i + 1] === 'exec') {
      // `npm exec` alone parses `--flags` itself until a `--` separator;
      // pnpm exec forwards them verbatim.
      let eats = base === 'npm';
      for (i += 2; i < argv.length && (argv[i] === '--' || EXEC_FLAGS.has(argv[i]!)); i += 1) {
        if (argv[i] === '--') eats = false;
      }
      npmEatsFlags = eats;
      continue;
    }
    if (PY_INTERPRETER.test(base)) {
      let j = i + 1;
      // `-m` names the module; `-c` ends recognisable structure (its string
      // is code, and everything after it is argv for that code).
      while (j < argv.length && argv[j]!.startsWith('-') && argv[j] !== '-m') {
        if (argv[j] === '-c' || argv[j] === '-') return null;
        j += PY_VALUE_FLAGS.has(argv[j]!) ? 2 : 1;
      }
      if (argv[j] !== '-m') return null;
      i = j + 1;
      continue; // the module name must be the runner (e.g. `pytest`)
    }
    if (JS_INTERPRETER.test(base)) {
      i += 1;
      continue; // the script path must be the runner (e.g. `node …/jest.js`)
    }
    return null;
  }
  return null;
}
