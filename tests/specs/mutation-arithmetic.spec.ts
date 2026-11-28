import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { applyMutant, generateMutants, parseMutationReportFile, selectMutants } from '../../src/domain/mutation.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { Language } from '../../src/domain/types.js';

/**
 * Arithmetic mutants (`+`↔`-`, `*`↔`/`, `%`→`*`) widen the logic bugs
 * `specode mutate` can show a test suite misses: a price computed with
 * the wrong operator is the classic "spec passes, logic wrong" case.
 * Only binary operators on changed lines mutate — never unary signs,
 * compound/increment operators, spreads, exponent or floor division.
 */

const TS = toPosixPath('src/a.ts');
const PY = toPosixPath('src/a.py');

function arith(line: string, lang: Language = 'typescript'): string[] {
  return generateMutants(lang === 'typescript' ? TS : PY, line, new Set([1]), lang)
    .filter((m) => m.kind === 'arithmetic')
    .map((m) => `${m.original}→${m.replacement}`);
}

describe('arithmetic mutants: binary operators only', () => {
  it.each([
    ['const t = price * qty;', ['*→/']],
    ['const t = a / b;', ['/→*']],
    ['const t = a % b;', ['%→*']],
    ['const t = a + b;', ['+→-']],
    ['const t = total - discount;', ['-→+']],
    ['const t = f(x) * (y + z);', ['*→/', '+→-']],
    ['const t = arr[i] - 2;', ['-→+']],
    ['const t = cart.of * qty;', ['*→/']],
    ['const t = node.is + 1.5;', ['+→-']],
    ['const t = x?.delete * 2;', ['*→/']],
    ['const r = async * 2;', ['*→/']],
    ['const s = obj.static * 2;', ['*→/']],
  ])('TS %s', (line, expected) => {
    expect(arith(line)).toEqual(expected);
  });

  it.each([
    ['x = -y;', 'unary minus'],
    ['x = +y;', 'unary plus'],
    ['i++;', 'increment'],
    ['i--;', 'decrement'],
    ['x += y;', 'compound assignment'],
    ['x -= y;', 'compound assignment'],
    ['x *= y;', 'compound assignment'],
    ['x = a ** b;', 'exponent'],
    ['f(...xs);', 'spread'],
    ['export * from "./m";', 're-export'],
    ['function* gen() {}', 'generator'],
    ['function * gen() {}', 'spaced generator'],
    ['export function * ids() {', 'exported spaced generator'],
    ['async function * stream() {', 'async spaced generator'],
    ['static * entries() { yield 1; }', 'class generator method'],
    ['static async * stream() { yield 1; }', 'static async generator method'],
    ['async * gen() { yield 1; }', 'async generator method'],
    ['const s = "a + b * c";', 'string literal'],
    ['// a + b', 'comment'],
    ['const r = /a+b*/g;', 'regex literal'],
    ['const n = a - 1;', 'already a boundary (±1) mutant'],
    ['return x => x;', 'arrow'],
  ])('TS no arithmetic mutant: %s (%s)', (line) => {
    expect(arith(line)).toEqual([]);
  });

  it.each([
    ['total = price * qty', ['*→/']],
    ['avg = s / n', ['/→*']],
    ['x = a % b', ['%→*']],
    ['x = a + b', ['+→-']],
  ])('Python %s', (line, expected) => {
    expect(arith(line, 'python')).toEqual(expected);
  });

  it.each([
    ['def f(*args, **kwargs):', 'star args'],
    ['x = a // b', 'floor division'],
    ['x = a ** b', 'exponent'],
    ['def f(x) -> int:', 'return annotation'],
    ['x = -y', 'unary minus'],
    ['x += 1', 'compound assignment'],
  ])('Python no arithmetic mutant: %s (%s)', (line) => {
    expect(arith(line, 'python')).toEqual([]);
  });

  it('only changed lines mutate', () => {
    const src = 'const a = b * c;\nconst d = e * f;\n';
    const ms = generateMutants(TS, src, new Set([2]), 'typescript').filter((m) => m.kind === 'arithmetic');
    expect(ms.map((m) => m.line)).toEqual([2]);
  });

  it('PBT: applying an arithmetic mutant changes exactly the operator', () => {
    const op = fc.constantFrom('+', '-', '*', '/', '%');
    const id = fc.constantFrom('a', 'b', 'price', 'qty', 'n');
    fc.assert(
      fc.property(id, op, id, (l, o, r) => {
        const src = `const t = ${l} ${o} ${r};`;
        const ms = generateMutants(TS, src, new Set([1]), 'typescript').filter((m) => m.kind === 'arithmetic');
        if (ms.length !== 1) return false;
        const out = applyMutant(src, ms[0]!);
        return out.length === src.length && out !== src && out.replace(/[+\-*/%]/, o) === src;
      }),
    );
  });
});

describe('selectMutants: arithmetic never crowds out the original kinds', () => {
  it('arithmetic mutants only fill what the budget leaves after the other kinds', () => {
    const arithLines = Array.from({ length: 5 }, (_, i) => `const v${i} = a * b;`);
    const src = [...arithLines, 'const ok = x >= y;'].join('\n');
    const all = generateMutants(TS, src, new Set([1, 2, 3, 4, 5, 6]), 'typescript');
    const picked = selectMutants(all, 2);
    expect(picked.map((m) => m.kind)).toEqual(['comparison', 'arithmetic']);
    expect(picked[1]?.line).toBe(1);
  });

  it('arithmetic comes last overall: a priority arithmetic mutant never beats a non-priority original kind', () => {
    const hi = generateMutants(toPosixPath('src/hi.ts'), 'const a = b * c;\nconst d = e >= f;', new Set([1, 2]), 'typescript');
    const lo = generateMutants(toPosixPath('src/lo.ts'), 'const g = h >= i;', new Set([1]), 'typescript');
    const picked = selectMutants([...lo, ...hi], 3, (f) => f === 'src/hi.ts');
    expect(picked.map((m) => `${m.file}:${m.kind}`)).toEqual(['src/hi.ts:comparison', 'src/lo.ts:comparison', 'src/hi.ts:arithmetic']);
  });
});

describe('mutation.json: arithmetic survivors and the judge field round-trip', () => {
  it('accepts kind "arithmetic" and an optional judge', () => {
    const text = JSON.stringify({
      version: 1,
      sha: 'c'.repeat(40),
      recordedAt: '2026-01-01T00:00:00Z',
      score: 0.5,
      killed: 1,
      survived: 1,
      timeouts: 0,
      judge: 'spec',
      survivors: [{ file: 'src/a.ts', line: 1, kind: 'arithmetic', original: '*', replacement: '/', hint: 'h' }],
    });
    const parsed = parseMutationReportFile(text);
    expect(parsed?.judge).toBe('spec');
    expect(parsed?.survivors[0]?.kind).toBe('arithmetic');
  });

  it('a report without judge (a pre-judge report) still parses', () => {
    const text = JSON.stringify({
      version: 1, sha: 'c'.repeat(40), recordedAt: 'x', score: 1, killed: 1, survived: 0, timeouts: 0, survivors: [],
    });
    expect(parseMutationReportFile(text)?.judge).toBeUndefined();
  });

  it('rejects an unknown judge value', () => {
    const text = JSON.stringify({
      version: 1, sha: 'c'.repeat(40), recordedAt: 'x', score: 1, killed: 1, survived: 0, timeouts: 0, survivors: [], judge: 'llm',
    });
    expect(parseMutationReportFile(text)).toBeNull();
  });

  it('accepts optional specScope and sources (Additive-Only), rejects bad values', () => {
    const base = {
      version: 1, sha: 'c'.repeat(40), recordedAt: 'x', score: 1, killed: 1, survived: 0, timeouts: 0, survivors: [],
    };
    const full = parseMutationReportFile(JSON.stringify({
      ...base,
      specScope: 'locked-files',
      sources: { 'src/a.ts': 'a'.repeat(64) },
    }));
    expect(full?.specScope).toBe('locked-files');
    expect(full?.sources?.['src/a.ts']).toBe('a'.repeat(64));
    expect(parseMutationReportFile(JSON.stringify({ ...base, specScope: 'command' }))?.specScope).toBe('command');
    expect(parseMutationReportFile(JSON.stringify({ ...base, specScope: 'spec' }))).toBeNull();
    expect(parseMutationReportFile(JSON.stringify({ ...base, sources: { 'src/a.ts': 'not-a-hash' } }))).toBeNull();
  });
});
