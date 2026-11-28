import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyMutant,
  evaluateMutationReport,
  generateMutants,
  parseMutationReportFile,
  selectMutants,
} from '../../src/domain/mutation.js';
import type { MutantOutcome, MutantResult } from '../../src/domain/mutation.js';
import { parseConfig } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';
import { cmdMutate } from '../../src/cli/commands/mutate.js';

const P = (p: string) => toPosixPath(p);

function gen(content: string, changed: readonly number[], path = 'src/calc.ts') {
  const lang = path.endsWith('.py') ? 'python' : 'typescript';
  return generateMutants(P(path), content, new Set(changed), lang);
}

// ---------- generateMutants: operator coverage ----------

describe('generateMutants: typescript', () => {
  it('flips comparison operators', () => {
    const ms = gen('const r = a >= b && c === d;', [1]);
    const desc = ms.map((m) => `${m.original}→${m.replacement}`);
    expect(desc).toEqual(['>=→>', '&&→||', '===→!==']);
    expect(ms.every((m) => m.kind === 'comparison' || m.kind === 'logical')).toBe(true);
  });

  it('covers every comparison and logical operator', () => {
    const src = [
      'a > b', 'a < b', 'a >= b', 'a <= b', 'a === b', 'a !== b', 'a == b', 'a != b',
    ].map((l) => `const r = ${l};`).join('\n');
    const ms = gen(src, [1, 2, 3, 4, 5, 6, 7, 8]);
    const pairs = ms.map((m) => `${m.original}→${m.replacement}`);
    for (const want of ['>→>=', '<→<=', '>=→>', '<=→<', '===→!==', '!==→===', '==→!=', '!=→==']) {
      expect(pairs).toContain(want);
    }
  });

  it('flips && and || (ts) and and/or (python)', () => {
    expect(gen('const r = a || b;', [1])[0]).toMatchObject({ original: '||', replacement: '&&' });
    const py = gen('x = a and b\ny = c or d', [1, 2], 'src/calc.py');
    expect(py.map((m) => `${m.original}→${m.replacement}`)).toEqual(['and→or', 'or→and']);
  });

  it('flips boolean literals per language', () => {
    expect(gen('const r = true;', [1])[0]).toMatchObject({ original: 'true', replacement: 'false' });
    expect(gen('const r = false;', [1])[0]).toMatchObject({ original: 'false', replacement: 'true' });
    const py = gen('x = True\ny = False', [1, 2], 'src/calc.py');
    expect(py.map((m) => `${m.original}→${m.replacement}`)).toEqual(['True→False', 'False→True']);
  });

  it('flips +1 / -1 boundary offsets only on literal 1', () => {
    const ms = gen('const a = x + 1;\nconst b = y - 1;\nconst c = z + 10;', [1, 2, 3]);
    const pairs = ms.map((m) => `${m.original}→${m.replacement}`);
    expect(pairs).toContain('+ 1→- 1');
    expect(pairs).toContain('- 1→+ 1');
    expect(pairs.every((p) => !p.includes('10'))).toBe(true);
  });

  it('deletes early returns (ts: blank line, py: pass)', () => {
    const ts = gen('function f(x) {\n  if (x) return 1;\n  return x > 0 ? x : 0;\n}', [2, 3]);
    const ret = ts.filter((m) => m.kind === 'return_delete');
    expect(ret.map((m) => m.line)).toEqual([3]);
    const py = gen('def f(x):\n    if x:\n        return 1\n    return x', [3, 4], 'src/calc.py');
    const pyRet = py.filter((m) => m.kind === 'return_delete');
    expect(pyRet.map((m) => m.line)).toEqual([3, 4]);
  });

  it('does not mutate operators inside comments or strings', () => {
    const src = [
      '// a >= b && c',
      '/* x > y || z */',
      'const s = "a >= b && c";',
      'const t = `x == y`;',
    ].join('\n');
    expect(gen(src, [1, 2, 3, 4])).toEqual([]);
    const py = '# a >= b\ns = "x == y"\n""" p or q """';
    expect(gen(py, [1, 2, 3], 'src/calc.py')).toEqual([]);
  });

  it('skips import lines and type-declaration lines', () => {
    const src = [
      "import { a } from './x';",
      'type R = A | B;',
      'interface I { a: string }',
      'declare const x: number;',
    ].join('\n');
    expect(gen(src, [1, 2, 3, 4])).toEqual([]);
    const py = 'import os\nfrom x import y';
    expect(gen(py, [1, 2], 'src/calc.py')).toEqual([]);
  });

  it('does not flip arrow functions or shift operators', () => {
    expect(gen('const f = (x) => x + 1;', [1]).map((m) => m.original)).toEqual(['+ 1']);
    expect(gen('const r = a >> b;', [1])).toEqual([]);
    expect(gen('const r = a << b;', [1])).toEqual([]);
  });

  it('only mutates lines in the changed-line set', () => {
    const ms = gen('const a = x > 1;\nconst b = y > 2;', [2]);
    expect(ms.map((m) => m.line)).toEqual([2]);
  });
});

// ---------- applyMutant ----------

describe('applyMutant', () => {
  it('replaces the exact span on the target line only', () => {
    const src = 'const r = a >= b;\nconst s = a >= b;';
    const m = gen(src, [1])[0]!;
    const out = applyMutant(src, m);
    expect(out).toBe('const r = a > b;\nconst s = a >= b;');
  });

  it('is idempotent-safe: applying restores nothing else', () => {
    const src = 'x = a and b\ny = 2\n';
    const m = gen(src, [1], 'src/calc.py')[0]!;
    const out = applyMutant(src, m);
    expect(out).toBe('x = a or b\ny = 2\n');
    expect(applyMutant(src, { ...m, line: 2, start: 0, end: 0, replacement: '' })).toBe(src);
    expect(applyMutant(src, { ...m, line: 0 })).toBe(src);
    expect(applyMutant(src, { ...m, line: 99 })).toBe(src);
  });

  it('return_delete leaves a valid line (ts blank, py pass)', () => {
    const ts = gen('function f() {\n  return 1;\n}', [2])[0]!;
    expect(applyMutant('function f() {\n  return 1;\n}', ts)).toBe('function f() {\n\n}');
    const py = gen('def f():\n    return 1', [2], 'src/calc.py')[0]!;
    expect(applyMutant('def f():\n    return 1', py)).toBe('def f():\n    pass');
  });
});

// ---------- selectMutants ----------

describe('selectMutants', () => {
  it('caps at max and keeps deterministic order', () => {
    const src = 'const a = x > 1 && y > 2 || z > 3;';
    const ms = gen(src, [1]);
    expect(ms.length).toBeGreaterThanOrEqual(3);
    const picked = selectMutants(ms, 2);
    expect(picked).toEqual(ms.slice(0, 2));
  });

  it('prioritizes flagged files first (stable)', () => {
    const a = gen('const a = x > 1;', [1], 'src/low.ts');
    const b = gen('const b = y > 2;', [1], 'src/high.ts');
    const picked = selectMutants([...a, ...b], 1, (f) => f === 'src/high.ts');
    expect(picked[0]!.file).toBe('src/high.ts');
  });
});

// ---------- evaluateMutationReport ----------

function result(id: string, outcome: MutantOutcome): MutantResult {
  return {
    mutant: {
      id,
      file: P('src/x.ts'),
      line: 1,
      start: 0,
      end: 1,
      original: '>',
      replacement: '>=',
      kind: 'comparison',
      description: '',
    },
    outcome,
    durationMs: 1,
  };
}

describe('evaluateMutationReport', () => {
  it('counts a per-mutant timeout as detected (in numerator and denominator)', () => {
    const r = evaluateMutationReport(
      [result('a', 'killed'), result('b', 'killed'), result('c', 'survived'), result('d', 'timeout')],
      0.5,
    );
    expect(r.killed).toBe(2);
    expect(r.survived).toBe(1);
    expect(r.timeouts).toBe(1);
    expect(r.scored).toBe(4);
    expect(r.score).toBe(0.75);
    expect(r.passed).toBe(true);
  });

  it('excludes budget-skipped mutants from the denominator and reports them', () => {
    const r = evaluateMutationReport(
      [result('a', 'killed'), result('b', 'skipped'), result('c', 'skipped')],
      0.8,
    );
    expect(r.skipped).toBe(2);
    expect(r.scored).toBe(1);
    expect(r.score).toBe(1);
    expect(r.passed).toBe(true);
  });

  it('fails when every mutant was skipped (nothing measured)', () => {
    const r = evaluateMutationReport([result('a', 'skipped')], 0.8);
    expect(r.scored).toBe(0);
    expect(r.passed).toBe(false);
  });

  it('invalid runs are never killed: excluded from the score but fail the gate', () => {
    const r = evaluateMutationReport([result('a', 'killed'), result('b', 'invalid')], 0.5);
    expect(r.killed).toBe(1);
    expect(r.invalid).toBe(1);
    expect(r.score).toBe(1);
    expect(r.passed).toBe(false);
  });

  it('fails below minScore and reports survivor hints', () => {
    const r = evaluateMutationReport([result('a', 'survived')], 0.8);
    expect(r.passed).toBe(false);
    expect(r.survivors).toHaveLength(1);
    expect(r.survivors[0]!.file).toBe('src/x.ts');
    expect(r.survivors[0]!.hint.length).toBeGreaterThan(0);
  });

  it('scores 1 with zero mutants', () => {
    const r = evaluateMutationReport([], 0.8);
    expect(r.score).toBe(1);
    expect(r.passed).toBe(true);
  });
});

describe('parseMutationReportFile', () => {
  it('round-trips a report file and rejects malformed input', () => {
    const good = {
      version: 1,
      sha: 'a'.repeat(40),
      recordedAt: '2026-01-01T00:00:00Z',
      score: 0.9,
      killed: 9,
      survived: 1,
      timeouts: 0,
      survivors: [],
    };
    expect(parseMutationReportFile(JSON.stringify(good))?.score).toBe(0.9);
    expect(parseMutationReportFile('{bad')).toBeNull();
    expect(parseMutationReportFile('{"version":2}')).toBeNull();
  });
});

// ---------- PBT ----------

describe('PBT', () => {
  it('PBT: generateMutants never throws and stays inside changed lines', () => {
    fc.assert(
      fc.property(fc.string(), fc.array(fc.nat(50), { maxLength: 8 }), (src, lines) => {
        const set = new Set(lines);
        for (const m of generateMutants(P('src/x.ts'), src, set, 'typescript')) {
          if (!set.has(m.line)) return false;
        }
        for (const m of generateMutants(P('src/x.py'), src, set, 'python')) {
          if (!set.has(m.line)) return false;
        }
        return true;
      }),
    );
  });

  it('PBT: applyMutant only changes the target line', () => {
    const src = 'const a = x > 1;\nconst b = 2;\nconst c = 3;';
    const ms = gen(src, [1]);
    for (const m of ms) {
      const out = applyMutant(src, m);
      const [o1, o2, o3] = out.split('\n');
      expect(o1).not.toBe('const a = x > 1;');
      expect(o2).toBe('const b = 2;');
      expect(o3).toBe('const c = 3;');
    }
  });
});

// ---------- config ----------

describe('config: mutation', () => {
  it('defaults when omitted', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(res.ok && res.value.mutation.maxMutantsPerPr).toBe(20);
    expect(res.ok && res.value.mutation.minScore).toBe(0.8);
  });
  it('parses explicit mutation config', () => {
    const yaml = [
      'version: 1',
      'specPaths: ["tests/**"]',
      'mutation:',
      '  maxMutantsPerPr: 5',
      '  minScore: 0.9',
      '  testCommand: ["npm", "test"]',
    ].join('\n');
    const res = parseConfig(yaml);
    expect(res.ok && res.value.mutation.maxMutantsPerPr).toBe(5);
    expect(res.ok && res.value.mutation.testCommand).toEqual(['npm', 'test']);
  });
});

// ---------- integration: real cmdMutate on temp repos ----------

describe('cmdMutate integration', () => {
  let weakRepo: string;
  let strongRepo: string;

  function setup(dir: string, testFileContent: string) {
    const git = (args: readonly string[]) =>
      execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(dir, 'src'), { recursive: true });
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(
      join(dir, 'specode.yaml'),
      [
        'version: 1',
        'specPaths: ["tests/**"]',
        'riskTiers:',
        '  tier2: ["src/**"]',
        'mutation:',
        '  testCommand: ["node", "--experimental-strip-types", "--test", "tests/calc.test.mjs"]',
        '  maxMutantsPerPr: 10',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(dir, 'src', 'calc.ts'),
      'export function pos(x: number): boolean {\n  return x > 0;\n}\n',
    );
    writeFileSync(join(dir, 'tests', 'calc.test.mjs'), testFileContent);
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    // Introduce the PR change: `x > 0` becomes `x >= 0`.
    writeFileSync(
      join(dir, 'src', 'calc.ts'),
      'export function pos(x: number): boolean {\n  return x >= 0;\n}\n',
    );
    return git;
  }

  beforeAll(() => {
    weakRepo = mkdtempSync(join(tmpdir(), 'specode-mut-weak-'));
    strongRepo = mkdtempSync(join(tmpdir(), 'specode-mut-strong-'));
    setup(
      weakRepo,
      "import { test } from 'node:test';\nimport assert from 'node:assert';\n" +
        "const { pos } = await import('../src/calc.ts');\n" +
        "test('smoke', () => assert.ok(true));\n" +
        'void pos;\n',
    );
    setup(
      strongRepo,
      "import { test } from 'node:test';\nimport assert from 'node:assert';\n" +
        "const { pos } = await import('../src/calc.ts');\n" +
        "test('boundary', () => { assert.strictEqual(pos(0), true); assert.strictEqual(pos(-1), false); });\n",
    );
  });

  afterAll(() => {
    rmSync(weakRepo, { recursive: true, force: true });
    rmSync(strongRepo, { recursive: true, force: true });
  });

  it('detects survived mutants when tests are weak', async () => {
    const { result, error } = await cmdMutate({ cwd: weakRepo });
    expect(error).toBeUndefined();
    expect(result).toBeDefined();
    expect(result!.report.total).toBeGreaterThan(0);
    expect(result!.report.survived).toBeGreaterThan(0);
    expect(result!.report.passed).toBe(false);
    expect(result!.exitCode).toBe(1);
    // Worktree restored to the un-mutated source.
    expect(readFileSync(join(weakRepo, 'src', 'calc.ts'), 'utf8')).toContain('x >= 0');
    // Report artifact written and bound to HEAD.
    const artifact = join(weakRepo, '.specode', 'mutation.json');
    expect(existsSync(artifact)).toBe(true);
  });

  it('kills all mutants when tests are strong', async () => {
    const { result } = await cmdMutate({ cwd: strongRepo });
    expect(result).toBeDefined();
    expect(result!.report.total).toBeGreaterThan(0);
    expect(result!.report.survived).toBe(0);
    expect(result!.report.score).toBe(1);
    expect(result!.exitCode).toBe(0);
  });

  it('never mutates through a symlink — linked outside files are not targets', async () => {
    const symRepo = mkdtempSync(join(tmpdir(), 'specode-mut-sym-'));
    const outside = mkdtempSync(join(tmpdir(), 'specode-mut-out-'));
    try {
      const git = (args: readonly string[]) =>
        execFileSync('git', [...args], { cwd: symRepo, shell: false, encoding: 'utf8' });
      git(['init', '-q', '-b', 'main']);
      git(['config', 'user.email', 't@t.dev']);
      git(['config', 'user.name', 't']);
      mkdirSync(join(symRepo, 'src'), { recursive: true });
      writeFileSync(
        join(symRepo, 'specode.yaml'),
        'version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/**"]\nmutation:\n  testCommand: ["node", "-e", "process.exit(0)"]\n',
      );
      writeFileSync(join(symRepo, 'src', 'real.ts'), 'export const r = 1;\n');
      git(['add', '-A']);
      git(['commit', '-qm', 'base']);
      // Untracked symlink into the tier2 scope — its target lives outside the repo.
      writeFileSync(join(outside, 'target.ts'), 'export const t = a > b;\n');
      symlinkSync(join(outside, 'target.ts'), join(symRepo, 'src', 'link.ts'));

      const { result, error } = await cmdMutate({ cwd: symRepo });
      expect(error).toBeUndefined();
      expect(result!.report.total).toBe(0);
      expect(readFileSync(join(outside, 'target.ts'), 'utf8')).toBe('export const t = a > b;\n');
    } finally {
      rmSync(symRepo, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
