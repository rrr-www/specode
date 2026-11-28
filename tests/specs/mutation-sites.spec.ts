import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { applyMutant, generateMutants } from '../../src/domain/mutation.js';
import {
  braceDelta,
  isCompleteReturn,
  isSafeRelational,
  isValueBoolean,
  maskRegexLiterals,
} from '../../src/domain/mutation-sites.js';
import { toPosixPath } from '../../src/domain/types.js';

function gen(content: string, changed?: readonly number[], path = 'src/calc.ts') {
  const lang = path.endsWith('.py') ? 'python' : 'typescript';
  const lines = changed ?? content.split('\n').map((_, i) => i + 1);
  return generateMutants(toPosixPath(path), content, new Set(lines), lang);
}

const pairs = (src: string, path?: string) =>
  gen(src, undefined, path).map((m) => `${m.original}→${m.replacement}`);

// Every row is a site that previously produced a broken or meaningless mutant.
describe('generateMutants: conservative sites (TS)', () => {
  it.each([
    ['generic type args', 'const m = new Map<string, number>();'],
    ['generic call', 'const v = foo<Bar>(y);'],
    ['nested generics', 'let p: Promise<Map<string, Array<number>>> = q;'],
    ['JSX open tag', 'const el = <div className="x">hi</div>;'],
    ['JSX self-closing', 'const el = <Foo bar={1} />;'],
    ['regex literal with <', 'const r = /a<b/;'],
    ['regex literal with >= and flags', 'const ok = /x>=y|[/<]/gi.test(s);'],
    ['shift right', 'const r = a >> b;'],
    ['shift left', 'const r = a << b;'],
    ['unsigned shift', 'const r = a >>> b;'],
    ['compound >>=', 'x >>= 1;'],
    ['compound <<=', 'y <<= 2;'],
    ['compound >>>=', 'z >>>= 3;'],
    ['arrow', 'const f = (x) => x;'],
    ['literal type annotation', 'let a: true;'],
    ['union literal type', 'let a: boolean | true;'],
    ['generic literal arg', 'const s = new Set<false>();'],
    ['parameter literal type', 'function f(flag: true) {}'],
    ['return literal type', 'function f(): false {}'],
    ['unformatted comparison (doubtful)', 'const r = a<b;'],
    ['regex after return', 'return /a<b/.test(s) ? 1 : 2'],
    ['unterminated regex start', 'const r = /abc'],
    ['property named true', 'const v = obj.true;'],
  ])('%s → no comparison/boolean mutant', (_label, src) => {
    const ms = gen(src).filter((m) => m.kind === 'comparison' || m.kind === 'boolean');
    expect(ms.map((m) => m.description)).toEqual([]);
  });

  it('const a: true = true only flips the value, never the type', () => {
    const ms = gen('const a: true = true;');
    expect(ms).toHaveLength(1);
    expect(applyMutant('const a: true = true;', ms[0]!)).toBe('const a: true = false;');
  });

  it('still flips values: object literals, ternaries, calls, comparisons with spaces', () => {
    expect(pairs('const o = { a: true };')).toEqual(['true→false']);
    expect(pairs('const v = c ? true : false;')).toEqual(['true→false', 'false→true']);
    expect(pairs('f(x, true);')).toEqual(['true→false']);
    expect(pairs('const t = (c) ? (x) : true;')).toEqual(['true→false']);
    expect(pairs('if (a >= b && c < d) go();')).toEqual(['>=→>', '&&→||', '<→<=']);
    // `/` is division here, not a regex start: `>` still flips, and `/` is now an arithmetic site too.
    expect(pairs('const r = a / b > c;')).toEqual(['/→*', '>→>=']);
  });

  it('skips type-only blocks spanning several lines', () => {
    const src = ['export interface Opts {', '  strict: true;', '  max: 1;', '}', 'const z = true;'].join('\n');
    expect(gen(src).map((m) => m.line)).toEqual([5]);
    const alias = ['type Cfg = {', '  on: false;', '};', 'const y = false;'].join('\n');
    expect(gen(alias).map((m) => m.line)).toEqual([4]);
  });
});

describe('generateMutants: return deletion only for complete statements', () => {
  it.each([
    ['return ( spanning lines', 'function f() {\n  return (\n    a + b\n  );\n}'],
    ['return { spanning lines', 'function f() {\n  return {\n    a: 1,\n  };\n}'],
    ['return with dangling operator', 'function f() {\n  return a &&\n    b;\n}'],
    ['return continued by next line', 'function f() {\n  return a\n    .b();\n}'],
    ['brace-less if body', 'function f(x) {\n  if (x)\n    return 1;\n  return 2;\n}'],
  ])('TS %s', (_label, src) => {
    const ret = gen(src).filter((m) => m.kind === 'return_delete');
    for (const m of ret) {
      const out = applyMutant(src, m);
      // The only allowed deletion is the final, complete `return 2;`.
      expect(m.original.trim()).toBe('return 2;');
      expect(out).not.toContain('return 2;');
    }
    if (!src.includes('return 2;')) expect(ret).toEqual([]);
  });

  it.each([
    ['return ( spanning lines', 'def f():\n    return (\n        a + b\n    )'],
    ['return [ spanning lines', 'def f():\n    return [\n        1,\n    ]'],
    ['backslash continuation', 'def f():\n    return a + \\\n        b'],
    ['trailing operator', 'def f():\n    return a or'],
  ])('Python %s → no pass replacement', (_label, src) => {
    expect(gen(src, undefined, 'src/calc.py').filter((m) => m.kind === 'return_delete')).toEqual([]);
  });

  it('keeps complete single-line returns (TS with/without semicolon, Python)', () => {
    expect(gen('function f() {\n  return 1;\n}').filter((m) => m.kind === 'return_delete')).toHaveLength(1);
    expect(gen('function f() {\n  return x\n}').filter((m) => m.kind === 'return_delete')).toHaveLength(1);
    expect(gen('def f():\n    return 1', undefined, 'src/calc.py').filter((m) => m.kind === 'return_delete')).toHaveLength(1);
  });
});

describe('site helpers', () => {
  it('maskRegexLiterals blanks literals, keeps division and column offsets', () => {
    const blankRange = (src: string, from: number, to: number) =>
      `${src.slice(0, from)}${' '.repeat(to - from)}${src.slice(to)}`;
    const cases: readonly [string, string][] = [
      ['x = /a<b/g;', '/a<b/g'],
      ['x = /[/]/;', '/[/]/'],
      ['x = /a\\/b/;', '/a\\/b/'],
      ['if (typeof /re/ === "x") {}', '/re/'],
      ['/start/.test(y)', '/start/'],
    ];
    for (const [src, lit] of cases) {
      const i = src.indexOf(lit);
      expect(maskRegexLiterals(src)).toBe(blankRange(src, i, i + lit.length));
    }
    expect(maskRegexLiterals('x = a / b / c;')).toBe('x = a / b / c;');
    expect(maskRegexLiterals('x = /open')).toBeNull();
  });

  it('isSafeRelational requires spaced operands and a value on the left', () => {
    expect(isSafeRelational('a > b', 2, '>')).toBe(true);
    expect(isSafeRelational('a>b', 1, '>')).toBe(false);
    expect(isSafeRelational('( > b', 2, '>')).toBe(false);
    expect(isSafeRelational(' > b', 1, '>')).toBe(false);
  });

  it('isValueBoolean rejects type positions and property access', () => {
    expect(isValueBoolean('x?.true', 3, 'true')).toBe(false);
    expect(isValueBoolean('readonly a?: true;', 13, 'true')).toBe(false);
    expect(isValueBoolean('x = true & y', 4, 'true')).toBe(false);
    expect(isValueBoolean('x = y & true', 8, 'true')).toBe(false);
    expect(isValueBoolean('x = true || y', 4, 'true')).toBe(true);
  });

  it('isCompleteReturn and braceDelta edge cases', () => {
    expect(isCompleteReturn('  return x', '  else', undefined, 'typescript')).toBe(false);
    expect(isCompleteReturn('    return x', '  foo \\', undefined, 'python')).toBe(false);
    expect(isCompleteReturn('  return x', undefined, undefined, 'python')).toBe(true);
    expect(braceDelta('{ a: { b } }}')).toBe(-1);
  });
});

describe('masked whitespace is not real spacing', () => {
  // A `//` comment is masked to spaces, so `a <//` looked space-delimited:
  // the flip must be spaced in the raw source too (PBT counterexample).
  it('`<` directly before a `//` comment is not a spaced comparison', () => {
    expect(gen('const v = a <//;').filter((m) => m.kind === 'comparison')).toEqual([]);
    expect(gen('const v = a /*x*/< b;').filter((m) => m.kind === 'comparison')).toEqual([]);
  });

  it('`*` directly before a `//` comment is not a spaced arithmetic op', () => {
    expect(gen('const v = a *//;').filter((m) => m.kind === 'arithmetic')).toEqual([]);
  });
});

describe('PBT: generated TS mutants stay balanced', () => {
  it('a mutant never changes bracket balance and relational flips are always space-delimited', () => {
    const tok = fc.constantFrom(
      'a', 'b', ' ', '<', '>', '=', '(', ')', 'true', 'false', '/', '&&', '1', '+', ':', '|', ';',
    );
    fc.assert(
      fc.property(fc.array(tok, { maxLength: 24 }), (parts) => {
        const src = `const v = ${parts.join('')};`;
        for (const m of gen(src)) {
          const out = applyMutant(src, m);
          const bal = (s: string) => [...s].filter((c) => '([{'.includes(c)).length - [...s].filter((c) => ')]}'.includes(c)).length;
          if (bal(out) !== bal(src)) return false;
          const spaced = src[m.start - 1] === ' ' && src[m.end] === ' ';
          if (m.kind === 'comparison' && /[<>]/.test(m.original) && !spaced) return false;
        }
        return true;
      }),
    );
  });
});

describe('generateMutants: .tsx / .jsx files are masked in JSX mode', () => {
  it('JSX text is not mutated', () => {
    expect(pairs('const el = <p>Tom && Jerry || friends</p>;', 'src/view.tsx')).toEqual([]);
  });

  it('`/*` and backticks in JSX text open no comment or template that hides the next line', () => {
    for (const path of ['src/view.tsx', 'src/view.jsx']) {
      expect(pairs('const el = <p>see /* notes</p>;\nconst ok = a && b;', path), path).toEqual(['&&→||']);
      expect(pairs('const el = <p>use `x` or `y</p>;\nconst ok = a && b;', path), path).toEqual(['&&→||']);
    }
    // The same text in a .ts file opens a comment / template that runs on.
    expect(pairs('const s = 1; /* notes\nconst ok = a && b;', 'src/calc.ts')).toEqual([]);
  });
});
