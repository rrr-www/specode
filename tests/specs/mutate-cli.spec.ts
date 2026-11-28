import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyMutantRun,
  formatMutationScore,
  generateMutants,
  parseMutationReportFile,
} from '../../src/domain/mutation.js';
import { toPosixPath } from '../../src/domain/types.js';
import { cmdMutate } from '../../src/cli/commands/mutate.js';
import { executeMutants } from '../../src/cli/commands/mutate-exec.js';
import { WorktreeGuard } from '../../src/cli/commands/worktree-guard.js';
import { configKeyLocation, describeRun } from '../../src/cli/commands/coded-error.js';
import type { RunResult, runCommand } from '../../src/adapters/runner.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function ok(over: Partial<RunResult> = {}): RunResult {
  return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null, ...over };
}

interface RepoOpts {
  readonly testCommand: readonly string[];
  readonly base: Buffer | string;
  readonly change: Buffer | string;
  readonly extra?: string;
  readonly file?: string;
}

/** Temp repo: commit `base` at src/calc.ts, then leave `change` in the worktree. */
function repo(o: RepoOpts): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'specode-mutcli-'));
  dirs.push(dir);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(
    join(dir, 'specode.yaml'),
    ['version: 1', 'specPaths: ["tests/**"]', 'riskTiers:', '  tier2: ["src/**", "tests/**"]', 'mutation:',
      `  testCommand: ${JSON.stringify(o.testCommand)}`, o.extra ?? '', ''].join('\n'),
  );
  const file = join(dir, o.file ?? 'src/calc.ts');
  writeFileSync(file, o.base);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  writeFileSync(file, o.change);
  return { dir, file };
}

const BASE = 'export const pos = (x: number) => x > 0;\n';
const CHANGE = 'export const pos = (x: number) => x >= 0 && true;\n';

describe('cmdMutate: baseline gate (no mutant runs unless the suite passes unmutated)', () => {
  it.each([
    ['unspawnable binary', ['definitely-not-a-binary-xyz']],
    ['always-false suite', ['false']],
    ['failing node suite', ['node', '-e', 'process.exit(1)']],
  ])('%s → MUTATION_BASELINE_FAILED, no report, file untouched', async (_l, cmd) => {
    const { dir, file } = repo({ testCommand: cmd, base: BASE, change: CHANGE });
    const res = await cmdMutate({ cwd: dir });
    expect(res.result).toBeUndefined();
    expect(res.code).toBe('MUTATION_BASELINE_FAILED');
    expect(res.error).toContain('MUTATION_BASELINE_FAILED');
    expect(res.issues?.[0]?.path).toBe('specode.yaml:6');
    expect(res.issues?.[0]?.message).toMatch(/^Why: /);
    expect(res.issues?.[0]?.fix.length).toBeGreaterThan(0);
    expect(existsSync(join(dir, '.specode', 'mutation.json'))).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(CHANGE);
  });

  it('a hanging baseline fails with a timeout-specific fix', async () => {
    const { dir } = repo({
      testCommand: ['node', '-e', 'setTimeout(() => {}, 60000)'],
      base: BASE,
      change: CHANGE,
      extra: '  timeoutSec: 0.3',
    });
    const res = await cmdMutate({ cwd: dir });
    expect(res.code).toBe('MUTATION_BASELINE_FAILED');
    expect(res.issues?.[0]?.fix).toContain('timeoutSec');
  });

  it('unconfigured testCommand is a coded error', async () => {
    const { dir } = repo({ testCommand: [], base: BASE, change: CHANGE });
    const res = await cmdMutate({ cwd: dir });
    expect(res.code).toBe('MUTATION_NOT_CONFIGURED');
  });
});

describe('cmdMutate: scope and outcomes (fake runner)', () => {
  it('never mutates spec files or colocated tests, even when tier2', async () => {
    const { dir } = repo({ testCommand: ['x'], base: BASE, change: CHANGE });
    writeFileSync(join(dir, 'src', 'calc.test.ts'), 'expect(a > 0).toBe(true);\n');
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'tests', 'calc.spec.ts'), 'expect(a > 0).toBe(true);\n');
    const touched = new Set<string>();
    const runner: typeof runCommand = async () => {
      for (const f of ['src/calc.test.ts', 'tests/calc.spec.ts', 'src/calc.ts']) {
        const c = readFileSync(join(dir, f), 'utf8');
        if (!c.includes('a > 0') && !c.includes('x >= 0 && true')) touched.add(f);
      }
      return ok(); // every mutant survives → survivors list every mutated file
    };
    const res = await cmdMutate({ cwd: dir }, { runCommandImpl: runner });
    const files = new Set(res.result!.report.survivors.map((s) => s.file));
    expect([...files]).toEqual(['src/calc.ts']);
    expect([...touched]).toEqual(['src/calc.ts']);
  });

  it('timeout counts as detected; invalid runs fail the gate and are never killed', async () => {
    const { dir } = repo({ testCommand: ['x'], base: BASE, change: CHANGE });
    let n = 0;
    const runner: typeof runCommand = async () => {
      n += 1;
      if (n === 1) return ok();
      return n === 2 ? ok({ termination: 'timeout', timedOut: true, exitCode: null }) : ok({ termination: 'signal', signal: 'SIGKILL', exitCode: null });
    };
    const res = await cmdMutate({ cwd: dir }, { runCommandImpl: runner });
    const r = res.result!.report;
    expect(r.timeouts).toBe(1);
    expect(r.killed).toBe(0);
    expect(r.invalid).toBeGreaterThan(0);
    expect(r.passed).toBe(false);
    expect(res.result!.exitCode).toBe(1);
    const file = parseMutationReportFile(readFileSync(join(dir, '.specode', 'mutation.json'), 'utf8'));
    expect(file?.invalid).toBe(r.invalid);
    expect(file?.scored).toBe(r.scored);
  });
});

describe('cmdMutate: byte-exact restore', () => {
  // BOM + CRLF + multibyte UTF-8: any string round-trip slip would show.
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const base = Buffer.concat([bom, Buffer.from('export const s = "é";\r\nexport const p = (x: number) => x > 0;\r\n')]);
  const change = Buffer.concat([bom, Buffer.from('export const s = "é";\r\nexport const p = (x: number) => x >= 0;\r\n')]);

  it('restores the original bytes after a failing mutant run', async () => {
    const { dir, file } = repo({ testCommand: ['x'], base, change });
    let n = 0;
    const res = await cmdMutate({ cwd: dir }, {
      runCommandImpl: async () => {
        n += 1;
        if (n > 1) expect(readFileSync(file).equals(change)).toBe(false);
        return n === 1 ? ok() : ok({ exitCode: 1 });
      },
    });
    expect(res.result!.report.killed).toBeGreaterThan(0);
    expect(readFileSync(file).equals(change)).toBe(true);
  });

  it('restores the original bytes after a real per-mutant timeout', async () => {
    const script = join(tmpdir(), `specode-hang-${process.pid}.cjs`);
    writeFileSync(
      script,
      'const c = require("fs").readFileSync("src/calc.ts", "utf8"); if (!c.includes("x >= 0")) setTimeout(() => {}, 60000);\n',
    );
    try {
      const { dir, file } = repo({ testCommand: ['node', script], base, change, extra: '  timeoutSec: 1' });
      const res = await cmdMutate({ cwd: dir });
      expect(res.error).toBeUndefined();
      expect(res.result!.report.timeouts).toBeGreaterThan(0);
      expect(readFileSync(file).equals(change)).toBe(true);
    } finally {
      rmSync(script, { force: true });
    }
  });

  it('restores the original bytes when the run throws', async () => {
    const { dir, file } = repo({ testCommand: ['x'], base, change });
    let n = 0;
    const boom: typeof runCommand = async () => {
      n += 1;
      if (n === 1) return ok();
      throw new Error('runner exploded');
    };
    await expect(cmdMutate({ cwd: dir }, { runCommandImpl: boom })).rejects.toThrow('runner exploded');
    expect(readFileSync(file).equals(change)).toBe(true);
  });

  it('skips files that are not valid UTF-8 (never rewrites them)', async () => {
    const latin1 = Buffer.from([...Buffer.from('export const p = (x: number) => x >= 0; // caf'), 0xe9, 0x0a]);
    const { dir, file } = repo({ testCommand: ['x'], base: BASE, change: latin1 });
    const res = await cmdMutate({ cwd: dir }, { runCommandImpl: async () => ok({ exitCode: 1 }) });
    expect(res.result!.report.total).toBe(0);
    expect(readFileSync(file).equals(latin1)).toBe(true);
  });
});

describe('cmdMutate: sources the baseline run rewrote', () => {
  it('stops with MUTATION_SOURCE_CHANGED and keeps what the suite wrote', async () => {
    const rewritten = 'export const pos = (x: number) => x >= 0 && true; // formatted\n';
    const script = `require("fs").writeFileSync("src/calc.ts", ${JSON.stringify(rewritten)})`;
    const { dir, file } = repo({ testCommand: ['node', '-e', script], base: BASE, change: CHANGE });
    const res = await cmdMutate({ cwd: dir });
    expect(res.result).toBeUndefined();
    expect(res.code).toBe('MUTATION_SOURCE_CHANGED');
    expect(res.issues?.[0]?.path).toBe('src/calc.ts:1');
    expect(res.issues?.[0]?.message).toMatch(/^Why: /);
    expect(res.issues?.[0]?.fix.length).toBeGreaterThan(0);
    expect(readFileSync(file, 'utf8')).toBe(rewritten);
    expect(existsSync(join(dir, '.specode', 'mutation.json'))).toBe(false);
  });

  it('a baseline that leaves the sources alone still runs the mutants', async () => {
    const { dir } = repo({ testCommand: ['x'], base: BASE, change: CHANGE });
    let runs = 0;
    const res = await cmdMutate({ cwd: dir }, { runCommandImpl: async () => ok({ exitCode: runs++ === 0 ? 0 : 1 }) });
    expect(res.code).toBeUndefined();
    expect(runs).toBeGreaterThan(1);
  });
});

describe('cmdMutate: a UTF-8 BOM survives in every mutant', () => {
  it('each mutated file starts with exactly one BOM', async () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    const change = Buffer.concat([bom, Buffer.from(CHANGE)]);
    const { dir, file } = repo({ testCommand: ['x'], base: Buffer.concat([bom, Buffer.from(BASE)]), change });
    const seen: Buffer[] = [];
    let runs = 0;
    const res = await cmdMutate({ cwd: dir }, {
      runCommandImpl: async () => {
        runs += 1;
        if (runs > 1) seen.push(readFileSync(file));
        return ok({ exitCode: runs === 1 ? 0 : 1 });
      },
    });
    expect(res.result!.report.killed).toBeGreaterThan(0);
    expect(seen.length).toBeGreaterThan(0);
    for (const mutated of seen) {
      expect(mutated.equals(change)).toBe(false);
      expect(mutated.subarray(0, 3).equals(bom)).toBe(true);
      expect(mutated.subarray(3, 6).equals(bom)).toBe(false);
    }
    expect(readFileSync(file).equals(change)).toBe(true);
  });
});

describe('executeMutants: time budget', () => {
  it('marks mutants after the budget as skipped (first mutant always runs)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-exec-'));
    dirs.push(dir);
    const src = 'const a = x > 1 && y;\n';
    writeFileSync(join(dir, 'a.ts'), src);
    const ms = generateMutants(toPosixPath('a.ts'), src, new Set([1]), 'typescript');
    let t = 0;
    const results = await executeMutants(ms, new Map([['a.ts', { bytes: Buffer.from(src), text: src }]]), {
      cwd: dir,
      testCommand: ['x'],
      timeoutMs: 1000,
      budgetMs: 10,
      runner: async () => ok({ exitCode: 1 }),
      now: () => (t += 100) - 100,
    });
    expect(results.map((r) => r.outcome)).toEqual(['killed', ...ms.slice(1).map(() => 'skipped')]);
    expect(readFileSync(join(dir, 'a.ts'), 'utf8')).toBe(src);
  });

  it('records why an invalid run was invalid', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-exec-'));
    dirs.push(dir);
    const src = 'const a = x > 1;\n';
    writeFileSync(join(dir, 'a.ts'), src);
    const ms = generateMutants(toPosixPath('a.ts'), src, new Set([1]), 'typescript');
    const run = (r: RunResult) =>
      executeMutants(ms.slice(0, 1), new Map([['a.ts', { bytes: Buffer.from(src), text: src }]]), {
        cwd: dir, testCommand: ['x'], timeoutMs: 1000, budgetMs: 1000, runner: async () => r,
      });
    expect((await run(ok({ termination: 'spawn_error', spawnError: 'ENOENT', exitCode: null })))[0]?.reason).toBe('spawn_error: ENOENT');
    expect((await run(ok({ termination: 'signal', signal: 'SIGKILL', exitCode: null })))[0]?.reason).toBe('signal: SIGKILL');
    expect((await run(ok({ termination: 'max_buffer', exitCode: null })))[0]?.reason).toBe('max_buffer');
  });
});

describe('WorktreeGuard', () => {
  it('restores on SIGHUP and on uncaught-exception monitoring, then disarms cleanly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-guard-'));
    dirs.push(dir);
    const f = join(dir, 'f.ts');
    const orig = Buffer.from([0x61, 0xe9, 0x0a]);
    writeFileSync(f, orig);
    const exits: number[] = [];
    const before = process.listenerCount('SIGHUP');
    const g = new WorktreeGuard((c) => exits.push(c));
    g.arm();
    g.apply(f, 'mutated');
    process.emit('SIGHUP', 'SIGHUP');
    expect(readFileSync(f).equals(orig)).toBe(true);
    expect(exits).toEqual([129]);
    g.apply(f, 'mutated again');
    process.emit('uncaughtExceptionMonitor', new Error('x'), 'uncaughtException');
    expect(readFileSync(f).equals(orig)).toBe(true);
    expect(g.dirtyCount).toBe(0);
    g.disarm();
    expect(process.listenerCount('SIGHUP')).toBe(before);
  });
});

describe('domain helpers', () => {
  it('classifyMutantRun: only a normal exit is evidence about the tests', () => {
    expect(classifyMutantRun({ termination: 'exit', exitCode: 1 })).toBe('killed');
    expect(classifyMutantRun({ termination: 'exit', exitCode: 0 })).toBe('survived');
    expect(classifyMutantRun({ termination: 'exit', exitCode: null })).toBe('invalid');
    expect(classifyMutantRun({ termination: 'timeout', exitCode: null })).toBe('timeout');
    for (const t of ['signal', 'spawn_error', 'max_buffer'] as const) {
      expect(classifyMutantRun({ termination: t, exitCode: null })).toBe('invalid');
    }
  });

  it('formatMutationScore floors instead of rounding up past a threshold', () => {
    expect(formatMutationScore(0.795)).toBe('79%');
    expect(formatMutationScore(0.8)).toBe('80%');
    expect(formatMutationScore(0.29)).toBe('29%');
    expect(formatMutationScore(1)).toBe('100%');
    expect(formatMutationScore(0.79999, 1)).toBe('79.9%');
  });

  it('coded-error helpers: config line lookup and run description', () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-cfg-'));
    dirs.push(dir);
    expect(configKeyLocation(dir, undefined, 'mutation', 'testCommand')).toBe('specode.yaml:1');
    writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nmutation:\n  minScore: 1\nother: 2\n');
    expect(configKeyLocation(dir, undefined, 'mutation', 'testCommand')).toBe('specode.yaml:2');
    expect(configKeyLocation(dir, undefined, 'evidence', 'commands')).toBe('specode.yaml:1');
    expect(describeRun(ok({ termination: 'signal', signal: 'SIGKILL', exitCode: null, stderr: 'a\nb' }))).toContain('SIGKILL — stderr: a | b');
    expect(describeRun(ok({ termination: 'max_buffer', exitCode: null }))).toContain('output buffer');
  });
});
