/**
 * Line maskers (TS/JS + Python): literal and comment masking invariants.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { scanPyLine, scanTsLine } from '../../src/domain/escape-hatch-scanners.js';
import type { PyState, TsState } from '../../src/domain/escape-hatch-scanners.js';
import { extractImports } from '../../src/domain/import-extract.js';

const ts = (line: string, st: TsState = { inBlockComment: false, templates: [] }) => scanTsLine(line, st);
const py = (line: string): string => scanPyLine(line, { inTriple: null, inTripleF: false, fDepth: 0 }).code;

describe('scanTsLine: regex literals', () => {
  it('masks a regex body but keeps the slashes and flags', () => {
    expect(ts('x = /a b/gi;').code).toBe('x = /   /gi;');
  });
  it('treats `/` at the start of input as a regex', () => {
    expect(ts('/\\/x/.test(s)').code).toBe('/   /.test(s)');
  });
  it('uses keywords, values and punctuators to tell regex from division', () => {
    expect(ts('typeof /a/').code).toBe('typeof / /');
    expect(ts('n / a / b').code).toBe('n / a / b');
    expect(ts('return a / b').code).toBe('return a / b'); // `a / b` - no closing slash after `b`
    expect(ts('x = (1) /a/ 2').code).toBe('x = (1) /a/ 2');
  });
  it('a line terminator inside a regex candidate means division', () => {
    expect(ts('x = /a\rb/').code).toBe('x = /a\rb/');
  });
  it('carries the previous token across lines', () => {
    const st: TsState = { inBlockComment: false, templates: [] };
    scanTsLine('const a = b', st);
    expect(st.prev).toBe('b');
    expect(scanTsLine('/c/', st).code).toBe('/c/');
  });
  it('keeps template backticks and masks template text', () => {
    expect(ts('a = `x${b}y`;').code).toBe('a = ` ${b} `;');
  });
});

describe('scanTsLine: line terminators', () => {
  it('ends // comments at CR, U+2028 and U+2029', () => {
    for (const t of ['\r', ' ', ' ']) {
      const r = ts(`a // c${t}b`);
      expect(r.code).toBe(`a     ${t}b`);
      expect(r.comments).toBe(' c');
    }
  });
});

describe('scanPyLine', () => {
  it('masks escapes inside f-string text', () => {
    expect(py('x = f"\\n{y}"')).toBe('x = f   {y} ');
  });
  it('masks an f-string left open at end of line', () => {
    expect(py('x = f"abc')).toBe('x = f    ');
  });
  it('ends a # comment at a bare CR', () => {
    expect(py('a # c\rb')).toBe('a    \rb');
  });
  it('keeps triple-quoted f-string state across lines', () => {
    const st: PyState = { inTriple: null, inTripleF: false, fDepth: 0 };
    scanPyLine('x = f"""a', st);
    expect(st.inTripleF).toBe(true);
    expect(scanPyLine('{y}"""', st).code).toBe('{y}   ');
    expect(st.inTriple).toBeNull();
  });
});

describe('extractImports: degenerate literals', () => {
  it('skips an unterminated template specifier and empty python dynamic names', () => {
    expect(extractImports('import(`abc', 'typescript')).toEqual([]);
    expect(extractImports("m = __import__('')", 'python')).toEqual([]);
  });
});

describe('PBT: masking preserves length', () => {
  it('masked code has the same length as the input line', () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 5 }), (lines) => {
        const t: TsState = { inBlockComment: false, templates: [] };
        const p: PyState = { inTriple: null, inTripleF: false, fDepth: 0 };
        return lines.every(
          (l) => scanTsLine(l, t).code.length === l.length && scanPyLine(l, p).code.length === l.length,
        );
      }),
    );
  });
});

describe('scanTsLine: ambiguous slashes never hide code', () => {
  it('treats `/` after a postfix operator, non-null `!`, `}` or a property name as division', () => {
    for (const lhs of ['i++', 'i--', 'n!', '{}', 'o.return', 'x?.new', 'of', 'é']) {
      const line = `${lhs} / 2; k = 1 / 2`;
      expect(ts(line).code).toBe(line);
    }
  });
  it('treats a plain `/ … /` at the start of input as division', () => {
    expect(ts('/ 2; k = 1 / 2').code).toBe('/ 2; k = 1 / 2');
  });
  it('still masks a regex after reserved words and operators', () => {
    expect(ts('return /a b/.test(s)').code).toBe('return /   /.test(s)');
    expect(ts('x = a + /b c/.source').code).toBe('x = a + /   /.source');
    expect(ts('ok = !/\\d x/.test(s)').code).toBe('ok = !/    /.test(s)');
  });
  it('an ambiguous regex holding a quote is skipped unmasked and opens no string', () => {
    expect(ts("if (!/'/.test(s)) f(a);").code).toBe("if (!/'/.test(s)) f(a);");
    const st: TsState = { inBlockComment: false, templates: [] };
    scanTsLine('function f() {}', st);
    expect(scanTsLine('/`/.test(s);', st).code).toBe('/`/.test(s);');
    expect(st.templates).toEqual([]);
  });
  it('an ambiguous pair of slashes followed by `*` or `/` is skipped unmasked', () => {
    expect(ts('n! /a/* 2; k = 1').code).toBe('n! /a/* 2; k = 1');
    expect(ts('n! / [a/b] / 2').code).toBe('n! / [a/b] / 2');
  });
  it('records `++`, `--` and property names in the carried token', () => {
    const st: TsState = { inBlockComment: false, templates: [] };
    scanTsLine('i++', st);
    expect(st.prev).toBe('++');
    scanTsLine('o.return', st);
    expect(st.prev).toBe('.return');
    scanTsLine('a + +', st);
    expect(st.prev).toBe('+');
  });
});

describe('scanTsLine: quotes that cannot be string literals', () => {
  it('in JSX files, leaves a quote without a closing quote on the line as code', () => {
    const jsx = (): TsState => ({ inBlockComment: false, templates: [], jsx: true });
    expect(ts("<p>the 'cat</p>, y = 1;", jsx()).code).toBe("<p>the 'cat</p>, y = 1;");
    expect(ts("a = 'x y'; b = 2", jsx()).code).toBe("a = '   '; b = 2");
    expect(ts("a = 'open; b = 2").code).toBe('a =             ');
  });
  it('treats a quote glued to an identifier as an apostrophe', () => {
    expect(ts("<p>it's</p>, y = f('x');").code).toBe("<p>it's</p>, y = f(' ');");
    expect(ts("<p>don't</p>, y = 1;").code).toBe("<p>don't</p>, y = 1;");
  });
  it('still masks strings glued to a keyword', () => {
    expect(ts("return'a b';").code).toBe("return'   ';");
    expect(ts("import x from'a b';").code).toBe("import x from'   ';");
  });
});
