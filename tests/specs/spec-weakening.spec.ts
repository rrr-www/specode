/**
 * Spec weakening (advisory): changes to spec files that keep the live test
 * count but weaken what the tests check — removed assertions, a matcher
 * swapped for a weaker one on the same subject, an expected literal
 * rewritten. Comments and strings never count; pure additions and
 * strengthening never produce findings.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseUnifiedDiff } from '../../src/domain/diff-parser.js';
import type { ChangedFile } from '../../src/domain/diff-file.js';
import { analyzeSpecWeakening } from '../../src/domain/spec-weakening.js';
import type { SpecWeakeningReport } from '../../src/domain/spec-weakening.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { PosixPath } from '../../src/domain/types.js';

const isSpec = (p: PosixPath): boolean => p.startsWith('tests/');

interface FileSpec {
  readonly path: string;
  readonly removed?: readonly string[];
  readonly added?: readonly string[];
  readonly status?: ChangedFile['status'];
  readonly oldPath?: string;
  readonly truncated?: boolean;
  readonly noRemovedLines?: boolean;
}

/** A changed file whose removed lines start at old line 10 and added lines at new line 10. */
function file(s: FileSpec): ChangedFile {
  const removed = (s.removed ?? []).map((content, i) => ({ lineNumber: 10 + i, content }));
  const added = (s.added ?? []).map((content, i) => ({ lineNumber: 10 + i, content }));
  return {
    path: toPosixPath(s.path),
    ...(s.oldPath !== undefined ? { oldPath: toPosixPath(s.oldPath) } : {}),
    status: s.status ?? 'modified',
    addedLines: added,
    removedLineCount: removed.length,
    ...(s.noRemovedLines === true ? {} : { removedLines: removed }),
    ...(s.truncated === true ? { removedLinesTruncated: true } : {}),
    isBinary: false,
    hunkCount: 1,
  };
}

function run(...specs: FileSpec[]): SpecWeakeningReport {
  const r = analyzeSpecWeakening(specs.map(file), isSpec);
  if (r === null) throw new Error('expected a report');
  return r;
}

const kinds = (r: SpecWeakeningReport): string[] => r.findings.map((f) => f.kind);
const TS = 'tests/a.spec.ts';
const PY = 'tests/test_a.py';

describe('analyzeSpecWeakening: scope', () => {
  it('returns null when no spec file changed', () => {
    expect(analyzeSpecWeakening([file({ path: 'src/a.ts', removed: ['expect(x).toBe(1);'] })], isSpec)).toBeNull();
    expect(analyzeSpecWeakening([], isSpec)).toBeNull();
  });

  it('reports (with no findings) when only a non-code spec file changed', () => {
    const r = run({ path: 'tests/README.md', removed: ['expect(x).toBe(1)'] });
    expect(r.findings).toEqual([]);
    expect(r.files).toEqual([]);
  });

  it('ignores source files and binary spec files', () => {
    const bin: ChangedFile = { ...file({ path: 'tests/b.spec.ts', removed: ['expect(x).toBe(1);'] }), isBinary: true };
    const r = analyzeSpecWeakening([file({ path: 'src/a.ts', removed: ['expect(x).toBe(1);'] }), bin], isSpec);
    expect(r?.findings).toEqual([]);
  });

  it('pure additions and new spec files never yield findings', () => {
    const r = run(
      { path: TS, added: ['expect(x).toBeDefined();', 'expect(y).toBeTruthy();'] },
      { path: 'tests/new.spec.ts', status: 'added', added: ['expect(z).toBe(1);'] },
    );
    expect(r.findings).toEqual([]);
    expect(r.files).toEqual([
      { file: 'tests/a.spec.ts', assertionsRemoved: 0, assertionsAdded: 2 },
      { file: 'tests/new.spec.ts', assertionsRemoved: 0, assertionsAdded: 1 },
    ]);
  });

  it('identical removed and re-added lines (moves, re-indentation) are not findings', () => {
    const r = run({ path: TS, removed: ['  expect(x).toBe(1);'], added: ['expect(x).toBe(1);'] });
    expect(r.findings).toEqual([]);
  });
});

describe('analyzeSpecWeakening: assertions removed', () => {
  it('flags a net decrease of expect() calls at the first unmatched removed assertion (old line)', () => {
    const r = run({
      path: TS,
      removed: ['expect(a).toBe(1);', 'expect(b).toBe(2);', 'expect(c).toBe(3);'],
      added: ['expect(a).toBe(1);'],
    });
    expect(r.findings).toEqual([{ file: TS, line: 11, kind: 'assertions_removed', detail: '-3 / +1' }]);
    expect(r.files[0]).toEqual({ file: TS, assertionsRemoved: 3, assertionsAdded: 1, partial: true });
  });

  it('counts node assert, expect.soft and several assertions on one line', () => {
    const r = run({ path: TS, removed: ['assert.equal(a, 1); assert(b);', 'expect.soft(c).toBe(1); expect(d).toBe(2);'] });
    expect(r.files[0]?.assertionsRemoved).toBe(4);
    expect(kinds(r)).toEqual(['assertions_removed']);
  });

  it('does not count commented-out or quoted assertions', () => {
    const r = run({
      path: TS,
      removed: ['// expect(a).toBe(1);', 'const s = "expect(b).toBe(2)";', '/* expect(c) */'],
    });
    expect(r.files[0]?.assertionsRemoved).toBe(0);
    expect(r.findings).toEqual([]);
  });

  it('commenting an assertion out is a removal', () => {
    const r = run({ path: TS, removed: ['expect(a).toBe(1);'], added: ['// expect(a).toBe(1);'] });
    expect(kinds(r)).toEqual(['assertions_removed']);
  });

  it('does not treat expectTypeOf or a member named expect as an assertion', () => {
    const r = run({ path: TS, removed: ['expectTypeOf(a).toBeString();', 'obj.expect(a);', 'myassert(a);'] });
    expect(r.files[0]?.assertionsRemoved).toBe(0);
  });

  it('a deleted spec file reports its assertions at the old path', () => {
    const r = run({ path: TS, status: 'deleted', removed: ['it("x", () => {', '  expect(a).toBe(1);', '});'] });
    expect(r.findings).toEqual([{ file: TS, line: 11, kind: 'assertions_removed', detail: '-1 / +0' }]);
  });

  it('Python: assert statements, unittest asserts and pytest.raises count; comments and strings do not', () => {
    const r = run({
      path: PY,
      removed: [
        'assert f(2) == 4',
        'self.assertEqual(a, b)',
        'with pytest.raises(ValueError):',
        '# assert g(1) == 2',
        'doc = "assert nothing"',
        'assertion = 1',
      ],
    });
    expect(r.files[0]?.assertionsRemoved).toBe(3);
    expect(r.findings[0]).toMatchObject({ kind: 'assertions_removed', line: 10 });
  });

  it('a renamed spec file anchors removed-line findings at the old path', () => {
    const r = run({ path: 'tests/b.spec.ts', oldPath: TS, status: 'renamed', removed: ['expect(a).toBe(1);'] });
    expect(r.findings).toEqual([{ file: TS, line: 10, kind: 'assertions_removed', detail: '-1 / +0' }]);
    expect(r.files[0]?.file).toBe('tests/b.spec.ts');
  });

  it('a file renamed out of the spec paths is still analyzed (old path matches)', () => {
    const r = run({ path: 'archive/a.spec.ts', oldPath: TS, status: 'renamed', removed: ['expect(a).toBe(1);'] });
    expect(kinds(r)).toEqual(['assertions_removed']);
  });
});

describe('analyzeSpecWeakening: matcher weakened', () => {
  it.each([
    ['expect(result).toEqual({ a: 1 });', 'expect(result).toBeDefined();', 'toEqual → toBeDefined'],
    ['expect(result).toBe(42);', 'expect(result).toBeTruthy();', 'toBe → toBeTruthy'],
    ['expect(n).toBe(3);', 'expect(n).toBeGreaterThan(0);', 'toBe → toBeGreaterThan'],
    ['expect(obj).toStrictEqual(want);', 'expect(obj).toMatchObject(want);', 'toStrictEqual → toMatchObject'],
    ['expect(spy).toHaveBeenCalledWith(1);', 'expect(spy).toHaveBeenCalled();', 'toHaveBeenCalledWith → toHaveBeenCalled'],
    ['expect(() => f()).toThrow(RangeError);', 'expect(() => f()).toThrow();', 'toThrow(…) → toThrow()'],
    ["expect(() => f()).toThrowError('bad input');", 'expect(() => f()).toThrowError();', 'toThrowError(…) → toThrowError()'],
    ['expect(v).toBeNull();', 'expect(v).not.toBeUndefined();', 'toBeNull → not.toBeUndefined'],
    ['await expect(p).rejects.toThrow(MyError);', 'await expect(p).rejects.toThrow();', 'toThrow(…) → toThrow()'],
    ['assert.deepStrictEqual(got, want);', 'assert.ok(got);', 'assert.deepStrictEqual → assert.ok'],
    ['assert.strictEqual(got, 1);', 'assert(got);', 'assert.strictEqual → assert'],
  ])('%s → %s', (before, after, detail) => {
    const r = run({ path: TS, removed: [before], added: [after] });
    expect(r.findings).toEqual([{ file: TS, line: 10, kind: 'matcher_weakened', detail }]);
  });

  it.each([
    ['assert x == y', 'assert x', '== → truthiness'],
    ['assert x == y', 'assert x is not None', '== → is not None'],
    ['assert len(xs) == 3', 'assert len(xs) > 0', '== → >'],
    ['assert f(a) == 1, "msg"', 'assert f(a), "msg"', '== → truthiness'],
    ['self.assertEqual(a, b)', 'self.assertTrue(a)', 'assertEqual → assertTrue'],
    ['self.assertEqual(a, b)', 'self.assertIsNotNone(a)', 'assertEqual → assertIsNotNone'],
    ["with pytest.raises(ValueError, match='bad'):", 'with pytest.raises(ValueError):', 'pytest.raises(ValueError, match=…) → pytest.raises(ValueError)'],
    ['with pytest.raises(ValueError):', 'with pytest.raises(Exception):', 'pytest.raises(ValueError) → pytest.raises(Exception)'],
  ])('python: %s → %s', (before, after, detail) => {
    const r = run({ path: PY, removed: [before], added: [after] });
    expect(r.findings).toEqual([{ file: PY, line: 10, kind: 'matcher_weakened', detail }]);
  });

  it('strengthening is never a finding', () => {
    const r = run(
      { path: TS, removed: ['expect(r).toBeDefined();', 'expect(() => f()).toThrow();'], added: ['expect(r).toEqual(1);', 'expect(() => f()).toThrow(E);'] },
      { path: PY, removed: ['assert x', 'with pytest.raises(Exception):'], added: ['assert x == 1', "with pytest.raises(KeyError, match='k'):"] },
    );
    expect(r.findings).toEqual([]);
  });

  it('a different subject is not paired', () => {
    const r = run({ path: TS, removed: ['expect(a).toEqual(1);'], added: ['expect(b).toBeDefined();'] });
    expect(r.findings).toEqual([]);
  });

  it('a strong assertion kept on the same subject compensates an added weak one', () => {
    const r = run({
      path: TS,
      removed: ['expect(a).toEqual(1);'],
      added: ['expect(a).toBeDefined();', 'expect(a).toStrictEqual(1);'],
    });
    expect(r.findings).toEqual([]);
  });

  it('unknown matchers and multi-line expects are skipped', () => {
    const r = run({
      path: TS,
      removed: ['expect(a).toSatisfyAll(p);', 'expect(b)', '  .toEqual(1);'],
      added: ['expect(a).toBeDefined();', 'expect(b)', '  .toBeDefined();'],
    });
    expect(kinds(r)).toEqual([]);
  });
});

describe('analyzeSpecWeakening: expected value changed', () => {
  it.each([
    ['expect(add(2, 2)).toBe(4);', 'expect(add(2, 2)).toBe(5);', '4 → 5'],
    ["expect(greet('a')).toEqual('hello a');", "expect(greet('a')).toEqual('hi a');", "'hello a' → 'hi a'"],
    ['expect(ok).toBe(true);', 'expect(ok).toBe(false);', 'true → false'],
    ['expect(x).toBe(-1);', 'expect(x).toBe(1);', '-1 → 1'],
    ['assert.equal(total(cart), 100);', 'assert.equal(total(cart), 90);', '100 → 90'],
  ])('%s → %s', (before, after, detail) => {
    const r = run({ path: TS, removed: [before], added: [after] });
    expect(r.findings).toEqual([{ file: TS, line: 10, kind: 'expected_value_changed', detail }]);
  });

  it.each([
    ['assert f(2) == 4', 'assert f(2) == 5', '4 → 5'],
    ["assert name() == 'Bob'", "assert name() == 'Alice'", "'Bob' → 'Alice'"],
    ['self.assertEqual(f(2), 4)', 'self.assertEqual(f(2), 5)', '4 → 5'],
  ])('python: %s → %s', (before, after, detail) => {
    const r = run({ path: PY, removed: [before], added: [after] });
    expect(r.findings).toEqual([{ file: PY, line: 10, kind: 'expected_value_changed', detail }]);
  });

  it('changing only the input inside expect(…) is not an expected-value change', () => {
    const r = run({ path: TS, removed: ['expect(add(2, 2)).toBe(4);'], added: ['expect(add(1, 3)).toBe(4);'] });
    expect(r.findings).toEqual([]);
  });

  it('python: changing only the left operand is not an expected-value change', () => {
    const r = run({ path: PY, removed: ['assert f(2) == 4'], added: ['assert f(3) == 4'] });
    expect(r.findings).toEqual([]);
  });

  it('a changed assertion message is not an expected-value change', () => {
    const r = run(
      { path: TS, removed: ["assert.equal(a, 1, 'old message');"], added: ["assert.equal(a, 1, 'new message');"] },
      { path: PY, removed: ["assert f(1) == 2, 'old'"], added: ["assert f(1) == 2, 'new'"] },
    );
    expect(r.findings).toEqual([]);
  });

  it('a signed number at the start of a continuation line is one literal', () => {
    const r = run({ path: TS, removed: ['expect(x).toEqual([1,', '-1]);'], added: ['expect(x).toEqual([1,', '-2]);'] });
    expect(r.findings).toEqual([]);
  });

  it('non-assertion lines with changed literals are ignored', () => {
    const r = run({ path: TS, removed: ['const x = 4;'], added: ['const x = 5;'] });
    expect(r.findings).toEqual([]);
  });

  it('pairs only leftover lines: a deleted and a new assertion on one subject is one change', () => {
    const r = run({
      path: TS,
      removed: ['expect(f()).toBe(1);', 'expect(f()).toBe(2);'],
      added: ['expect(f()).toBe(2);', 'expect(f()).toBe(3);'],
    });
    expect(r.findings).toEqual([{ file: TS, line: 11, kind: 'expected_value_changed', detail: '1 → 3' }]);
  });
});

describe('analyzeSpecWeakening: partial data', () => {
  it('a file without removed lines is marked partial and not analyzed', () => {
    const r = run({ path: TS, removed: ['expect(a).toBe(1);'], added: ['expect(a).toBeDefined();'], noRemovedLines: true });
    expect(r.findings).toEqual([]);
    expect(r.files).toEqual([{ file: TS, assertionsRemoved: 0, assertionsAdded: 1, partial: true }]);
  });

  it('truncated removed lines still report what was seen, marked partial', () => {
    const r = run({ path: TS, removed: ['expect(a).toBe(1);', 'expect(b).toBe(1);'], truncated: true });
    expect(kinds(r)).toEqual(['assertions_removed']);
    expect(r.files[0]?.partial).toBe(true);
  });
});

describe('analyzeSpecWeakening: from a real unified diff', () => {
  it('reads the removed lines kept by the diff parser', () => {
    const diff = [
      'diff --git a/tests/x.spec.ts b/tests/x.spec.ts',
      '--- a/tests/x.spec.ts',
      '+++ b/tests/x.spec.ts',
      '@@ -3,2 +3,2 @@',
      '-  expect(parse("1")).toEqual({ n: 1 });',
      '-  expect(parse("2")).toBe(2);',
      '+  expect(parse("1")).toBeDefined();',
      '+  expect(parse("2")).toBe(3);',
    ].join('\n');
    const r = analyzeSpecWeakening(parseUnifiedDiff(diff).files, isSpec);
    expect(r?.findings).toEqual([
      { file: 'tests/x.spec.ts', line: 3, kind: 'matcher_weakened', detail: 'toEqual → toBeDefined' },
      { file: 'tests/x.spec.ts', line: 4, kind: 'expected_value_changed', detail: '2 → 3' },
    ]);
  });

  it('truncates long literals in the detail', () => {
    const long = 'x'.repeat(200);
    const r = run({ path: TS, removed: [`expect(s).toBe('${long}');`], added: [`expect(s).toBe('${long}y');`] });
    expect(r.findings[0]?.detail.length).toBeLessThan(140);
  });
});

const tsLine = fc.constantFrom(
  'expect(a).toBe(1);',
  'expect(a).toEqual({ k: 2 });',
  'expect(a).toBeDefined();',
  'expect(b).toBeTruthy();',
  'expect(() => f()).toThrow(E);',
  'expect(() => f()).toThrow();',
  'assert.equal(a, 1);',
  'assert(a);',
  '// expect(a).toBe(3);',
  'const s = "expect(z)";',
  'it("t", () => {',
  '});',
  'const v = 7;',
);
const pyLine = fc.constantFrom('assert x == 1', 'assert x', 'assert x is not None', 'self.assertEqual(a, 2)', 'self.assertTrue(a)', 'with pytest.raises(ValueError):', '# assert y == 2', 'x = 3');

describe('analyzeSpecWeakening: properties', () => {
  it('adding lines only never yields findings', () => {
    fc.assert(
      fc.property(fc.array(tsLine, { maxLength: 15 }), fc.array(pyLine, { maxLength: 15 }), (ts, py) => {
        const r = run({ path: TS, added: ts }, { path: PY, added: py });
        expect(r.findings).toEqual([]);
      }),
    );
  });

  it('an unchanged set of lines (removed and re-added in any order) never yields findings', () => {
    fc.assert(
      fc.property(fc.array(tsLine, { maxLength: 15 }).chain((xs) => fc.tuple(fc.constant(xs), fc.shuffledSubarray(xs, { minLength: xs.length }))), ([xs, ys]) => {
        expect(run({ path: TS, removed: xs, added: ys }).findings).toEqual([]);
      }),
    );
  });

  it('the report does not depend on the order of the files', () => {
    fc.assert(
      fc.property(fc.array(tsLine, { maxLength: 8 }), fc.array(tsLine, { maxLength: 8 }), fc.array(pyLine, { maxLength: 8 }), fc.array(pyLine, { maxLength: 8 }), (r1, a1, r2, a2) => {
        const files = [file({ path: TS, removed: r1, added: a1 }), file({ path: PY, removed: r2, added: a2 })];
        expect(analyzeSpecWeakening(files, isSpec)).toEqual(analyzeSpecWeakening([...files].reverse(), isSpec));
      }),
    );
  });

  it('findings are sorted, located on a changed line, and assertions_removed matches the counts', () => {
    fc.assert(
      fc.property(fc.array(tsLine, { maxLength: 12 }), fc.array(tsLine, { maxLength: 12 }), (removed, added) => {
        const r = run({ path: TS, removed, added });
        const lines = new Set([...removed, ...added].map((_, i) => 10 + i));
        for (const f of r.findings) expect(lines.has(f.line)).toBe(true);
        const keys = r.findings.map((f) => `${f.file}\0${String(f.line).padStart(6, '0')}\0${f.kind}\0${f.detail}`);
        expect(keys).toEqual([...keys].sort());
        const stats = r.files[0];
        const decreased = stats !== undefined && stats.assertionsRemoved > stats.assertionsAdded;
        expect(r.findings.some((f) => f.kind === 'assertions_removed')).toBe(decreased);
      }),
    );
  });

  it('scales linearly: many lines sharing one shape, and one very long line', () => {
    // N and 4N are timed alternately, each keeping its best of ROUNDS, so runner load rarely lands on one size only.
    // Linear work grows ~4x, quadratic ~16x: the bound of 8x leaves room for GC and load.
    const ROUNDS = 7;
    const timeOnce = (spec: FileSpec): number => {
      const t0 = performance.now();
      run(spec);
      return performance.now() - t0;
    };
    const linear = (make: (n: number) => FileSpec, n: number): void => {
      timeOnce(make(n / 8)); // warm up the JIT
      const atN = make(n);
      const at4N = make(4 * n);
      let single = Number.POSITIVE_INFINITY;
      let quadruple = Number.POSITIVE_INFINITY;
      // The two sizes are timed back-to-back inside each round and the order
      // alternates: a load spike lands on both halves of a pair, so the best
      // paired bound reflects the true scaling factor. Pooling the sizes'
      // minimums across rounds can pair a quiet N with a loaded 4N.
      let bestMargin = Number.POSITIVE_INFINITY;
      for (let i = 0; i < ROUNDS; i += 1) {
        const first = timeOnce(i % 2 === 0 ? atN : at4N);
        const second = timeOnce(i % 2 === 0 ? at4N : atN);
        const [one, four] = i % 2 === 0 ? [first, second] : [second, first];
        single = Math.min(single, one);
        quadruple = Math.min(quadruple, four);
        bestMargin = Math.min(bestMargin, four - 8 * one);
      }
      expect(bestMargin, `${single.toFixed(1)}ms at N, ${quadruple.toFixed(1)}ms at 4N`).toBeLessThan(30);
    };
    const lines = (n: number): FileSpec => ({
      path: TS,
      removed: Array.from({ length: n }, (_, i) => `expect(f(${i})).toBe(${i});`),
      added: Array.from({ length: n }, (_, i) => `expect(f(${i})).toBe(${i + 1});`),
    });
    expect(run(lines(2000)).findings.length).toBe(2000);
    linear(lines, 2000);
    linear((n) => ({ path: TS, removed: [`assert.equal(f(${'a, '.repeat(n)}), 1);`], added: [`assert.ok(f(${'a, '.repeat(n)}));`] }), 10_000);
    linear((n) => ({ path: PY, removed: [`assert f(${'(a), '.repeat(n)}) == 1`], added: [`assert f(${'(a), '.repeat(n)})`] }), 10_000);
  });
});

const linesAt = (ls: readonly string[], at: number): { lineNumber: number; content: string }[] =>
  ls.map((content, i) => ({ lineNumber: at + i, content }));
const textFile = (path: string, removedAt: number, removed: readonly string[], addedAt: number, added: readonly string[]): ChangedFile => ({
  path: toPosixPath(path),
  status: 'modified',
  addedLines: linesAt(added, addedAt),
  removedLineCount: removed.length,
  removedLines: linesAt(removed, removedAt),
  isBinary: false,
  hunkCount: 1,
});
const runText = (f: ChangedFile, newText: string): SpecWeakeningReport => {
  const r = analyzeSpecWeakening([f], isSpec, new Map([[f.path, newText]]));
  if (r === null) throw new Error('expected a report');
  return r;
};

describe('analyzeSpecWeakening: full-text lexing (block comments)', () => {
  const NEW_TS = 'it("fee", () => {\n  expect(fee(100)).toBe(500);\n});\n/*\nexpect(fee).toBeDefined();\n*/\n';
  it('edits inside a block comment are never findings when the file text is given', () => {
    const f = textFile(TS, 5, ['expect(fee).toEqual(500);'], 5, ['expect(fee).toBeDefined();']);
    const r = runText(f, NEW_TS);
    expect(r.findings).toEqual([]);
    expect(r.files[0]).toEqual({ file: TS, assertionsRemoved: 0, assertionsAdded: 0 });
  });
  it('reconstructed old text masks removed lines inside block comments', () => {
    const f = textFile(TS, 5, ['expect(fee).toEqual(500);'], 5, ['expect(fee).toBeDefined();']);
    expect(kinds(runText(f, NEW_TS))).toEqual([]);
  });
  it('falls back to masked diff lines when no text is given', () => {
    const f = textFile(TS, 5, ['expect(fee).toEqual(500);'], 5, ['expect(fee).toBeDefined();']);
    const r = analyzeSpecWeakening([f], isSpec);
    if (r === null) throw new Error('expected a report');
    expect(r.findings.some((x) => x.kind === 'matcher_weakened')).toBe(true);
    expect(r.files[0]?.partial).toBe(true);
  });
  it('truncated removals mark the file partial even with text', () => {
    const f = { ...textFile(TS, 5, ['expect(fee).toEqual(500);'], 5, ['expect(fee).toBeDefined();']), removedLinesTruncated: true };
    expect(runText(f, NEW_TS).files[0]?.partial).toBe(true);
  });
});

describe('analyzeSpecWeakening: pairing picks the lowest sufficient rank', () => {
  it('strong kept + weak changed: no finding, in either old or new line order', () => {
    const orders: [string[], string[]][] = [
      [
        ['expect(x).toBeTruthy();', 'expect(x).toEqual(42);'],
        ['expect(x).toBeDefined();', 'expect(x).toStrictEqual(42);'],
      ],
      [
        ['expect(x).toEqual(42);', 'expect(x).toBeTruthy();'],
        ['expect(x).toStrictEqual(42);', 'expect(x).toBeDefined();'],
      ],
    ];
    for (const [removed, added] of orders) {
      const r = run({ path: TS, removed, added });
      expect(r.findings).toEqual([]);
    }
  });
  it('a real weakening is still flagged when no equal-or-stricter check exists', () => {
    const r = run({ path: TS, removed: ['expect(x).toBeTruthy();', 'expect(x).toEqual(42);'], added: ['expect(x).toBeDefined();', 'expect(x).toBeTruthy();'] });
    expect(kinds(r)).toEqual(['matcher_weakened']);
    expect(r.findings[0]?.detail).toBe('toEqual → toBeDefined');
  });
});

describe('analyzeSpecWeakening: negated throw matchers', () => {
  it('not.toThrow(TypeError) → not.toThrow() is a strengthening, never a finding', () => {
    const r = run({ path: TS, removed: ['expect(run).not.toThrow(TypeError);'], added: ['expect(run).not.toThrow();'] });
    expect(r.findings).toEqual([]);
  });
  it('not.toThrow() → not.toThrow(TypeError) is a weakening', () => {
    const r = run({ path: TS, removed: ['expect(run).not.toThrow();'], added: ['expect(run).not.toThrow(TypeError);'] });
    expect(kinds(r)).toEqual(['matcher_weakened']);
    expect(r.findings[0]?.detail).toBe('not.toThrow() → not.toThrow(…)');
  });
});

describe('analyzeSpecWeakening: deleted files are fully lexed', () => {
  const deleted = (lines: readonly string[], truncated = false): ChangedFile => ({
    path: toPosixPath(TS),
    status: 'deleted',
    addedLines: [],
    removedLineCount: lines.length,
    removedLines: lines.map((content, i) => ({ lineNumber: i + 1, content })),
    removedLinesTruncated: truncated,
    isBinary: false,
    hunkCount: 1,
  });
  it('a deleted spec counts assertions exactly and is not partial', () => {
    const f = deleted(['/*', 'expect(x).toBe(9);', '*/', 'it("a", () => {', '  expect(x).toBe(1);', '  expect(x).toEqual(2);', '});']);
    const r = analyzeSpecWeakening([f], isSpec);
    if (r === null) throw new Error('expected a report');
    expect(r.findings.map((x) => x.kind)).toEqual(['assertions_removed']);
    expect(r.files[0]).toEqual({ file: TS, assertionsRemoved: 2, assertionsAdded: 0 });
  });
  it('a deleted spec whose lines do not start at line 1 is partial', () => {
    const r = run({ path: TS, status: 'deleted', removed: ['expect(x).toBe(1);'], truncated: true });
    expect(r.files[0]?.partial).toBe(true);
  });
});
