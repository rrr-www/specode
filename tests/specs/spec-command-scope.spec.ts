import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scopeToLockedSpecs } from '../../src/domain/spec-command-scope.js';

/**
 * `mutation.judge: spec` must measure the tests a human approved — the
 * locked spec files only. For recognised runners (vitest / jest / pytest)
 * invoked in a form whose arguments provably reach it — direct, `npx`,
 * `npm exec`, `python -m`, `node <script>` — the command is rewritten so
 * its file arguments are exactly the locked spec files the runner collects
 * under default discovery: a test the runner would pick up on its own
 * (e.g. an unlocked `*.test.ts` next to the specs) cannot inflate the
 * locked-spec score. A command we cannot scope (`npm run`, make, a shell
 * wrapper) still runs, but the report then says scope `command` — never
 * "locked specs only".
 */

const FILES = ['tests/specs/a.spec.ts', 'tests/specs/b.spec.ts'];
const PY = ['tests/specs/test_a.py', 'tests/specs/test_b.py'];
/** A repo listing where no unlocked collectable file shadows the locked filters. */
const REPO = [...FILES, ...PY, 'src/domain/x.ts', 'tests/unit/else.test.ts'];

describe('scopeToLockedSpecs: recognised runners are restricted to the locked list', () => {
  it.each([
    // Under npx the rewrite inserts an explicit `--` before the runner:
    // npx's own auto-insertion is suppressed by flags like `--no`, so only
    // an emitted separator PROVES the appended flags reach the runner.
    [['npx', 'vitest', 'run', 'tests/specs'], ['npx', '--', 'vitest', 'run', ...FILES]],
    [['npx', '-y', 'vitest', 'run', 'tests'], ['npx', '-y', '--', 'vitest', 'run', ...FILES]],
    [['npx', '--no', 'vitest', 'run'], ['npx', '--no', '--', 'vitest', 'run', ...FILES]],
    [['vitest', 'run', 'tests'], ['vitest', 'run', ...FILES]],
    [['./node_modules/.bin/vitest', 'run'], ['./node_modules/.bin/vitest', 'run', ...FILES]],
    [['npm', 'exec', 'vitest', 'run', 'tests'], ['npm', 'exec', 'vitest', 'run', ...FILES]],
    [['/usr/bin/node', 'node_modules/vitest/vitest.mjs', 'run'], ['/usr/bin/node', 'node_modules/vitest/vitest.mjs', 'run', ...FILES]],
    [['npm', 'exec', '--', 'jest', 'x'], ['npm', 'exec', '--', 'jest', '--runTestsByPath', ...FILES]],
    // A `--` AFTER the runner is npm's separator too: everything behind it
    // reaches the runner verbatim — validated and kept, files appended last.
    [['npm', 'exec', 'vitest', '--', 'run', '-t', 'fee', 'tests'], ['npm', 'exec', 'vitest', '--', 'run', '-t', 'fee', ...FILES]],
    [['npm', 'exec', 'vitest', 'run', '--', '-t', 'fee'], ['npm', 'exec', 'vitest', 'run', '--', '-t', 'fee', ...FILES]],
    // jest's exact-path flag can be emitted behind that separator.
    [['npm', 'exec', 'jest', '--', 'tests/'], ['npm', 'exec', 'jest', '--', '--runTestsByPath', ...FILES]],
    [['npm', 'exec', 'jest', '--', '--runTestsByPath', 'tests/'], ['npm', 'exec', 'jest', '--', '--runTestsByPath', ...FILES]],
    // A trailing `--` is npm's separator: the locked paths sit behind it
    // and reach vitest as filters.
    [['npm', 'exec', 'vitest', 'run', 'tests/specs', '--'], ['npm', 'exec', 'vitest', 'run', '--', ...FILES]],
    [['npx', 'jest', 'tests'], ['npx', '--', 'jest', '--runTestsByPath', ...FILES]],
    [['npx', '-y', 'jest', 'tests/'], ['npx', '-y', '--', 'jest', '--runTestsByPath', ...FILES]],
    [['npx', '--no', 'jest', 'tests/specs'], ['npx', '--no', '--', 'jest', '--runTestsByPath', ...FILES]],
    [['npx', '--', 'jest', 'x'], ['npx', '--', 'jest', '--runTestsByPath', ...FILES]],
    // pnpm exec / bunx forward flags verbatim — no separator needed.
    [['pnpm', 'exec', 'jest', 'x'], ['pnpm', 'exec', 'jest', '--runTestsByPath', ...FILES]],
    [['bunx', 'jest'], ['bunx', 'jest', '--runTestsByPath', ...FILES]],
    [['pnpm', 'exec', 'vitest'], ['pnpm', 'exec', 'vitest', ...FILES]],
    [['bunx', 'vitest', 'run'], ['bunx', 'vitest', 'run', ...FILES]],
    [['bun', 'x', 'vitest', 'run'], ['bun', 'x', 'vitest', 'run', ...FILES]],
    [['node', 'node_modules/jest/bin/jest.js'], ['node', 'node_modules/jest/bin/jest.js', '--runTestsByPath', ...FILES]],
    [['/usr/bin/node', 'node_modules/jest/bin/jest.js'], ['/usr/bin/node', 'node_modules/jest/bin/jest.js', '--runTestsByPath', ...FILES]],
    [['./tools/node/bin/node', 'jest.js'], ['./tools/node/bin/node', 'jest.js', '--runTestsByPath', ...FILES]],
    [['jest', '--', 'tests/'], ['jest', '--runTestsByPath', '--', ...FILES]],
  ] as const)('%j → %j', (argv, expected) => {
    const r = scopeToLockedSpecs(argv, FILES, REPO);
    expect(r.scope).toBe('locked-files');
    expect(r.argv).toEqual(expected);
  });

  it.each([
    [['python', '-m', 'pytest', 'tests/'], ['python', '-m', 'pytest', ...PY]],
    [['python3', '-W', 'ignore', '-m', 'pytest'], ['python3', '-W', 'ignore', '-m', 'pytest', ...PY]],
    [['py', '-m', 'pytest'], ['py', '-m', 'pytest', ...PY]],
    [['.venv/bin/python', '-m', 'pytest'], ['.venv/bin/python', '-m', 'pytest', ...PY]],
    [['/usr/bin/python3.12', '-m', 'pytest', 'tests/'], ['/usr/bin/python3.12', '-m', 'pytest', ...PY]],
    [['C:\\venv\\Scripts\\python.exe', '-m', 'pytest'], ['C:\\venv\\Scripts\\python.exe', '-m', 'pytest', ...PY]],
    [['pytest', 'tests/specs'], ['pytest', ...PY]],
  ] as const)('%j → %j', (argv, expected) => {
    const r = scopeToLockedSpecs(argv, PY, REPO);
    expect(r.scope).toBe('locked-files');
    expect(r.argv).toEqual(expected);
  });

  it('keeps test-name filters and flags; drops file-path arguments', () => {
    const v = scopeToLockedSpecs(['npx', 'vitest', 'run', '-t', 'fee', '--reporter=verbose', 'tests/'], FILES, REPO);
    expect(v.argv).toEqual(['npx', '--', 'vitest', 'run', '-t', 'fee', '--reporter=verbose', ...FILES]);
    const p = scopeToLockedSpecs(['pytest', '-k', 'fee', '--tb=short', 'tests/'], PY, REPO);
    expect(p.argv).toEqual(['pytest', '-k', 'fee', '--tb=short', ...PY]);
  });

  it('tokens before the runner are kept (npx, python -m, env wrappers)', () => {
    const r = scopeToLockedSpecs(['env', 'CI=1', 'npx', 'vitest', 'run', 'tests/'], FILES, REPO);
    expect(r.argv).toEqual(['env', 'CI=1', 'npx', '--', 'vitest', 'run', ...FILES]);
  });
});

describe('scopeToLockedSpecs: only files the runner collects under default discovery are passed', () => {
  it('a locked JSON fixture is dropped: pytest cannot collect it, and naming it explicitly errors', () => {
    const r = scopeToLockedSpecs(['pytest', 'tests/specs'], [...PY, 'tests/specs/expected.json']);
    expect(r.scope).toBe('locked-files');
    expect(r.argv).toEqual(['pytest', ...PY]);
  });

  it('vitest drops locked docs and data files (specPaths can cover more than tests)', () => {
    const locked = [...FILES, 'AGENTS.md', 'tests/specs/expected.json'];
    const r = scopeToLockedSpecs(['npx', 'vitest', 'run'], locked, REPO);
    expect(r.scope).toBe('locked-files');
    expect(r.argv).toEqual(['npx', '--', 'vitest', 'run', ...FILES]);
  });

  it('jest also collects __tests__ files', () => {
    const locked = ['tests/specs/a.test.ts', 'tests/specs/__tests__/b.js'];
    const r = scopeToLockedSpecs(['jest'], locked);
    expect(r.scope).toBe('locked-files');
    expect(r.argv).toEqual(['jest', '--runTestsByPath', ...locked]);
  });

  it('jest collects __tests__ files at any depth (default testMatch is recursive)', () => {
    const locked = ['tests/specs/__tests__/fees/basic.js', 'tests/specs/__tests__/deep/nested/x.test.jsx'];
    const r = scopeToLockedSpecs(['jest'], locked);
    expect(r.scope).toBe('locked-files');
    expect(r.argv).toEqual(['jest', '--runTestsByPath', ...locked]);
  });

  it.each([
    [['pytest', 'tests/specs'], ['tests/specs/test_a.py', 'tests/specs/helper.py']],
    [['vitest', 'run'], ['tests/specs/a.spec.ts', 'tests/specs/helper.ts']],
    [['jest'], ['tests/specs/a.spec.mjs']],
  ])('indeterminate locked code (%j + %j) → command scope: custom config could collect it', (argv, locked) => {
    const r = scopeToLockedSpecs(argv, locked, REPO);
    expect(r.scope).toBe('command');
    expect(r.argv).toEqual(argv);
  });

  it.each([
    [['pytest', 'tests/specs'], ['tests/specs/expected.json']],
    [['npx', 'vitest', 'run'], ['docs/guide.md']],
  ])('nothing collectable (%j + %j) → command scope', (argv, locked) => {
    const r = scopeToLockedSpecs(argv, locked, REPO);
    expect(r.scope).toBe('command');
    expect(r.argv).toEqual(argv);
  });
});

describe('scopeToLockedSpecs: vitest substring filters are verified against the repo listing', () => {
  it('an unlocked test with the same suffix makes the selection ambiguous → command scope', () => {
    // vitest filters match as substrings of the dir-relative path, so the
    // emitted filter `tests/specs/price.spec.ts` would also run this file.
    const argv = ['vitest', 'run'];
    const locked = ['tests/specs/price.spec.ts'];
    const repo = [...locked, 'packages/billing/tests/specs/price.spec.ts'];
    const r = scopeToLockedSpecs(argv, locked, repo);
    expect(r.scope).toBe('command');
    expect(r.argv).toEqual(argv);
  });

  it('an unlocked test that only shares a directory name is fine — filters still pick exactly the locked set', () => {
    const r = scopeToLockedSpecs(['vitest', 'run'], FILES, [...REPO, 'tests/specs/price.spec.ts']);
    expect(r.scope).toBe('locked-files');
    expect(r.argv).toEqual(['vitest', 'run', ...FILES]);
  });

  it('without a repo listing, vitest exactness cannot be proven → command scope', () => {
    const argv = ['vitest', 'run', 'tests/specs'];
    const r = scopeToLockedSpecs(argv, FILES);
    expect(r.scope).toBe('command');
    expect(r.argv).toEqual(argv);
  });

  it('jest and pytest still scope without a listing (exact mechanisms)', () => {
    expect(scopeToLockedSpecs(['jest'], FILES).scope).toBe('locked-files');
    expect(scopeToLockedSpecs(['pytest'], PY).scope).toBe('locked-files');
  });
});

describe('scopeToLockedSpecs: `npm exec` flags only arrive behind a `--`', () => {
  it.each([
    // npm exec parses `--flags` itself; only args after a `--` separator
    // reach the runner. jest's exact-path flag is emitted right after the
    // runner token, so without any `--` it would be eaten.
    [['npm', 'exec', 'jest', 'tests/specs/a.spec.ts']],
    [['npm', 'exec', '-q', 'jest', 'x']],
    // Same eating for kept flags on other runners: `-t`'s value would
    // become a positional filter, widening the vitest/pytest selection.
    [['npm', 'exec', 'vitest', 'run', '-t', 'fee']],
    [['npm', 'exec', 'pytest', '-k', 'fee']],
    // A `--` later does not rescue a flag npm already parsed before it.
    [['npm', 'exec', 'vitest', '-t', 'fee', '--', 'run']],
    // A `--` that REACHES vitest ends its filter list: appended locked
    // paths behind it would not filter, and vitest runs everything it
    // discovers. (npm's own separator is consumed by npm — see above.)
    [['vitest', 'run', '--', 'tests/']],
    [['vitest', 'run', 'tests/', '--']],
    [['npx', 'vitest', 'run', 'tests/', '--', 'x']],
    [['npm', 'exec', 'vitest', '--', 'run', 'tests/specs', '--']],
  ] as const)('%j → scope command, argv unchanged', (argv) => {
    const r = scopeToLockedSpecs(argv, (argv as readonly string[]).includes('pytest') ? PY : FILES, REPO);
    expect(r.scope).toBe('command');
    expect(r.argv).toEqual(argv);
  });
});

// execFile keeps the child's stdin open; ending it sends EOF so an npm
// prompt cannot hang the test. The timeout bounds registry lookups.
const runFile = (file: string, args: readonly string[], cwd: string, timeout = 30000) =>
  new Promise<string>((resolve, reject) => {
    const child = execFile(file, [...args], { cwd, timeout }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
    child.stdin?.end();
  });

describe('scopeToLockedSpecs: real npx forwarding (local bin, offline)', () => {
  // A local `jest` package whose bin echoes argv — `npx --no` resolves it
  // from ./node_modules with no install, so this verifies what npm REALLY
  // hands to the runner, not just the argv we emitted.
  const spy = (dir: string): void => {
    mkdirSync(join(dir, 'node_modules', 'jest'), { recursive: true });
    writeFileSync(
      join(dir, 'node_modules', 'jest', 'package.json'),
      JSON.stringify({ name: 'jest', bin: { jest: './spy.mjs' } }),
    );
    writeFileSync(
      join(dir, 'node_modules', 'jest', 'spy.mjs'),
      '#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n',
    );
    mkdirSync(join(dir, 'node_modules', '.bin'), { recursive: true });
    symlinkSync('../jest/spy.mjs', join(dir, 'node_modules', '.bin', 'jest'));
    chmodSync(join(dir, 'node_modules', 'jest', 'spy.mjs'), 0o755);
  };

  // Run the emitted argv as a real command: argv[0] is the executable.
  const runEmitted = (argv: readonly string[], cwd: string) => runFile(argv[0]!, argv.slice(1), cwd);

  it('`npx --no` delivers --runTestsByPath through the emitted `--`', async () => {
    // npx.cmd needs a shell on Windows; the forwarding proof is
    // platform-independent, so it is exercised on POSIX only.
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'specode-npx-'));
    spy(dir);
    const r = scopeToLockedSpecs(['npx', '--no', 'jest', 'tests/'], FILES, REPO);
    expect(r.scope).toBe('locked-files');
    expect(JSON.parse(await runEmitted(r.argv, dir))).toEqual(['--runTestsByPath', ...FILES]);
  });

  it('`npm exec` delivers --runTestsByPath and the locked paths behind a post-runner `--`', async () => {
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'specode-npm-'));
    spy(dir);
    const r = scopeToLockedSpecs(['npm', 'exec', 'jest', '--', 'tests/'], FILES, REPO);
    expect(r.scope).toBe('locked-files');
    expect(JSON.parse(await runEmitted(r.argv, dir))).toEqual(['--runTestsByPath', ...FILES]);
  });

  it('control: without the emitted `--`, npm strips the flag', async () => {
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'specode-npx-'));
    spy(dir);
    // The user's original argv shape — no separator: npm parses the flag
    // itself and the runner never sees it (the bug being guarded against).
    // npm either strips the flag or rejects the call — the runner never
    // receives `--runTestsByPath` either way.
    const forwarded: unknown[] = await runFile('npx', ['--no', 'jest', '--runTestsByPath', 'tests/'], dir)
      .then((out) => JSON.parse(out) as unknown[])
      .catch(() => []);
    expect(forwarded).not.toContain('--runTestsByPath');
  });
});

describe('scopeToLockedSpecs: under npx the emitted `--` provably carries appended flags', () => {
  // npm's parser: options before `--` belong to npm, everything after it
  // reaches the command verbatim. The flag survives iff it sits post-sep.
  const forwardedToRunner = (argv: readonly string[]): readonly string[] => argv.slice(argv.indexOf('--') + 1);

  it.each([
    [['npx', '--no', 'jest', 'tests/specs']],
    [['npx', 'jest', 'tests']],
    [['npx', '-y', 'jest']],
  ] as const)('%j → --runTestsByPath sits behind an emitted `--`', (argv) => {
    const r = scopeToLockedSpecs(argv, FILES, REPO);
    expect(r.scope).toBe('locked-files');
    const forwarded = forwardedToRunner(r.argv);
    expect(forwarded[0]).toBe('jest');
    expect(forwarded).toContain('--runTestsByPath');
    expect(forwarded.slice(forwarded.indexOf('--runTestsByPath') + 1)).toEqual(FILES);
  });

  it('npx vitest: kept flags are forwarded behind the same `--`', () => {
    const r = scopeToLockedSpecs(['npx', '--no', 'vitest', 'run', '-t', 'fee'], FILES, REPO);
    expect(r.scope).toBe('locked-files');
    expect(forwardedToRunner(r.argv)).toEqual(['vitest', 'run', '-t', 'fee', ...FILES]);
  });
});

describe('scopeToLockedSpecs: jest --runTestsByPath in the command is kept, not fatal', () => {
  it('a user-supplied --runTestsByPath still gets the locked list (exact-path mode is already emitted)', () => {
    const r = scopeToLockedSpecs(['jest', '--runTestsByPath', 'tests/specs/a.spec.ts'], FILES, REPO);
    expect(r.scope).toBe('locked-files');
    expect(r.argv).toEqual(['jest', '--runTestsByPath', ...FILES]);
  });

  it('--runTestsByPath=false disables exact-path matching → unverifiable, command scope', () => {
    const argv = ['jest', '--runTestsByPath=false', 'tests/specs'];
    const r = scopeToLockedSpecs(argv, FILES, REPO);
    expect(r.scope).toBe('command');
    expect(r.argv).toEqual(argv);
  });
});

describe('scopeToLockedSpecs: an unrecognised flag makes the call unverifiable', () => {
  it.each([
    // A config file can change collection (testMatch, python_files, dir).
    [['jest', '--testPathPattern=tests/', '--config', 'jest.ci.js', 'tests/'], FILES],
    [['.venv/bin/python', '-m', 'pytest', '-c', 'qa/pytest.ini'], PY],
    [['pytest', '-c', 'qa/pytest.ini'], PY],
    [['pytest', '--confcutdir=qa'], PY],
    [['pytest', '--co', 'tests/specs'], PY],
    [['vitest', 'run', '--project', 'unit'], FILES],
    [['jest', '--watch'], FILES],
    [['pytest', '--runTestsByPath', 'tests/'], PY],
  ] as const)('%j → scope command, argv unchanged', (argv, locked) => {
    const r = scopeToLockedSpecs(argv, locked, REPO);
    expect(r.scope).toBe('command');
    expect(r.argv).toEqual(argv);
  });
});

describe('scopeToLockedSpecs: unverifiable commands stay untouched but never claim locked specs', () => {
  it.each([
    [['npm', 'run', 'vitest']],
    [['npm', 'test']],
    [['npm', 'test', '--', 'tests/']],
    [['yarn', 'vitest', 'run']],
    [['pnpm', 'vitest', 'tests/specs']],
    [['pnpm', 'run', 'spec']],
    [['poetry', 'run', 'pytest']],
    [['uv', 'run', '--with', 'pytest', 'pytest']],
    [['npx', '-p', 'vitest', 'vitest', 'run']],
    [['python', '-c', 'import pytest; pytest.main()']],
    [['env', '-i', 'vitest', 'run']],
    [['make', 'test-spec']],
    [['./scripts/spec-run.sh']],
  ])('%j → scope command, argv unchanged', (argv) => {
    const r = scopeToLockedSpecs(argv, FILES);
    expect(r.scope).toBe('command');
    expect(r.argv).toEqual(argv);
  });

  it('empty locked list → command scope (nothing to restrict to)', () => {
    const r = scopeToLockedSpecs(['npx', 'vitest', 'run', 'tests/specs'], []);
    expect(r.scope).toBe('command');
    expect(r.argv).toEqual(['npx', 'vitest', 'run', 'tests/specs']);
  });
});

describe('scopeToLockedSpecs: real vitest selection shows what each `--` does', () => {
  // `vitest list` prints `<file> > <test>` for every file it would run —
  // a real selection result, not just the argv we emitted.
  const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
  const VITEST = join(REPO_ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  const LOCKED_LINE = 'tests/specs/locked.spec.ts > locked';
  const UNLOCKED_LINE = 'tests/unit/unlocked.test.ts > unlocked';

  const seed = (dir: string): void => {
    mkdirSync(join(dir, 'tests', 'specs'), { recursive: true });
    mkdirSync(join(dir, 'tests', 'unit'), { recursive: true });
    writeFileSync(join(dir, 'tests/specs/locked.spec.ts'), 'import { it } from "vitest";\nit("locked", () => {});\n');
    writeFileSync(join(dir, 'tests/unit/unlocked.test.ts'), 'import { it } from "vitest";\nit("unlocked", () => {});\n');
  };
  const listed = (out: string): string[] => out.split('\n').filter((l) => l.includes(' > ')).sort();

  it('a `--` that reaches vitest drops the file filter — the reason for `command` scope', async () => {
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'specode-vit-'));
    seed(dir);
    // A filter before `--` selects only the locked file … but behind
    // vitest's own `--` it is ignored and full discovery runs. (Sequential
    // spawns could individually pass the child timeout yet sum past the
    // per-test budget — run them in parallel with room to spare.)
    const [filtered, behindSep] = await Promise.all([
      runFile('node', [VITEST, 'list', `--root=${dir}`, 'tests/specs/locked.spec.ts'], REPO_ROOT),
      runFile('node', [VITEST, 'list', `--root=${dir}`, '--', 'tests/specs/locked.spec.ts'], REPO_ROOT),
    ]);
    expect(listed(filtered)).toEqual([LOCKED_LINE]);
    expect(listed(behindSep)).toEqual([LOCKED_LINE, UNLOCKED_LINE]);
  }, 60000);

  it('through `npm exec`: npm consumes the first `--`, vitest sees a second one', async () => {
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'specode-vit-'));
    seed(dir);
    // npm eats its separator and forwards the rest: the filter reaches
    // vitest and selects only the locked file. A second `--` is forwarded
    // verbatim — it is VITEST's separator, and the filter behind it is
    // dropped. (Cold `npm exec` spawns are slow — run them in parallel.)
    const [forwarded, vitestSep] = await Promise.all([
      runFile('npm', ['exec', 'vitest', '--', 'list', `--root=${dir}`, 'tests/specs/locked.spec.ts'], REPO_ROOT),
      runFile('npm', ['exec', 'vitest', '--', 'list', `--root=${dir}`, '--', 'tests/specs/locked.spec.ts'], REPO_ROOT),
    ]);
    expect(listed(forwarded)).toEqual([LOCKED_LINE]);
    expect(listed(vitestSep)).toEqual([LOCKED_LINE, UNLOCKED_LINE]);
  }, 120000);
});
