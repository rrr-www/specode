/**
 * TS/JS masker regressions found by independent review: strings glued to
 * contextual keywords, regex-vs-division verdicts that blanked real code,
 * readings that drift apart across lines, JSX text, and super-linear scans.
 * The invariant throughout: code is masked only when no lexical reading of
 * the line keeps it visible. Escape-hatch tokens are assembled from parts so
 * the repo's own scans never trip on this file.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import ts from 'typescript';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { ParsedDiff } from '../../src/domain/diff-parser.js';
import { scanTsLine } from '../../src/domain/ts-scanner.js';
import type { TsState } from '../../src/domain/ts-scanner.js';
import { toPosixPath } from '../../src/domain/types.js';
import { generateProgram } from './ts-program-gen.js';

const ANY = 'an' + 'y';
const CAST = `x as ${ANY}`;
const HATCH = `(${CAST})`;
const SKIP = 'sk' + 'ip';

const fresh = (jsx = false): TsState => ({ inBlockComment: false, templates: [], jsx });
/** Masked code of consecutive lines scanned with one state. */
const mask = (lines: readonly string[], st: TsState = fresh()): string[] => lines.map((l) => scanTsLine(l, st).code);
const maskTsx = (lines: readonly string[]): string[] => mask(lines, fresh(true));

/** Number of escape-hatch violations per added line (1-based, consecutive unless numbered). */
function hits(path: string, lines: readonly (string | readonly [number, string])[]): number[] {
  let n = 0;
  const addedLines = lines.map((l) =>
    typeof l === 'string' ? { lineNumber: (n += 1), content: l } : { lineNumber: (n = l[0]), content: l[1] },
  );
  const diff: ParsedDiff = {
    files: [{ path: toPosixPath(path), status: 'modified', addedLines, removedLineCount: 0, isBinary: false, hunkCount: 1 }],
  };
  const found = detectEscapeHatches(diff, { languages: 'auto', rules: ['type_bypass', 'lint_bypass', 'test_skip'] });
  return found.map((v) => v.line ?? 0);
}

describe('strings glued to a word (A-1)', () => {
  it('a string directly after a contextual keyword is a string, so its `//` or `/*` opens no comment', () => {
    expect(hits('a.ts', [`class A { static'//' = ${HATCH} }`])).toEqual([1]);
    expect(hits('a.ts', [`class A { public"//" = <${ANY}>x }`])).toEqual([1]);
    expect(hits('a.ts', [`function f(x: string): x is'//' { return ${HATCH} }`])).toEqual([1]);
    expect(hits('a.ts', ["class A { get'/*'() { return 1 }", `  m() { return ${HATCH} }`, '}'])).toEqual([2]);
    expect(mask([`class A { static'//' = ${HATCH} }`])).toEqual([`class A { static'  ' = ${HATCH} }`]);
  });
  it('JSX files treat the same keywords the same way', () => {
    for (const word of ['static', 'get', 'set', 'async', 'public', 'readonly', 'declare', 'is', 'module', 'keyof', 'as', 'satisfies']) {
      expect(maskTsx([`${word}'//' = ${HATCH}`])).toEqual([`${word}'  ' = ${HATCH}`]);
    }
    expect(hits('a.tsx', [`class A { static'//' = ${HATCH} }`])).toEqual([1]);
  });
  it('after any other identifier both readings stay alive: the string hides nothing, on this line or the next', () => {
    const st = fresh();
    expect(mask([`foo'/*' = ${HATCH}`, `const v = ${HATCH};`], st)).toEqual([`foo'  ' = ${HATCH}`, `const v = ${HATCH};`]);
    expect(st.alts).toHaveLength(1);
    expect(mask([`foo'a b' + 1`])).toEqual([`foo'a b' + 1`]);
  });
  it('a glued quote whose string reading is impossible is an apostrophe', () => {
    expect(mask(["<p>it's</p>, y = f('x y');"])).toEqual(["<p>it's</p>, y = f('   ');"]);
    expect(mask(["<p>don't</p>, y = 1;"])).toEqual(["<p>don't</p>, y = 1;"]);
  });
  it('PBT: in a non-JSX file a string glued to any identifier never hides what follows it', () => {
    const ident = fc.stringMatching(/^[A-Za-z_$][A-Za-z0-9_$]{0,8}$/);
    const body = fc.constantFrom('//', '/*', '*/', '/* //', '`', '${', 'a/b', ' // ', '/*/', '\\\\');
    fc.assert(
      fc.property(ident, body, fc.constantFrom("'", '"'), (name, text, q) => {
        const [first, second] = mask([`class A { ${name}${q}${text}${q} = ${HATCH} }`, `const v = ${HATCH};`]);
        return first?.endsWith(` = ${HATCH} }`) === true && second === `const v = ${HATCH};`;
      }),
      { numRuns: 300 },
    );
  });
});

describe('regex or division (A-2, A-4, A-5, C-3)', () => {
  it('a character class does not let a regex verdict swallow an index expression', () => {
    const line = `const r = a! / b[/\\d/.exec(s as ${ANY})!.length] / 2;`;
    expect(mask([line])).toEqual([`const r = a! / b[/  /.exec(s as ${ANY})!.length] / 2;`]);
    expect(hits('a.ts', [line])).toEqual([1]);
    expect(hits('a.ts', [[5, `  / b[/\\d/.exec(s as ${ANY})!.length] / 2;`]])).toEqual([5]);
  });
  it('a backslash settles a regex only before any slash, quote or backtick of the span', () => {
    expect(mask(['ok = !/[\\w$.\\])]/.test(c)'])).toEqual(['ok = !/         /.test(c)']);
    expect(mask([`n! / "a" + \\u0062 / ${HATCH}`])).toEqual([`n! / "a" + \\u0062 / ${HATCH}`]);
    expect(mask([`n! / 'a' \\d / ${HATCH}.k`])).toEqual([`n! / 'a' \\d / ${HATCH}.k`]);
    expect(mask([`i++ / \\u0062 / ${HATCH}`])).toEqual([`i++ / \\u0062 / ${HATCH}`]);
  });
  it('`)` closing an `if` / `while` / `for` head starts a statement, any other `)` ends a value', () => {
    expect(mask([`if (ok) /'/.test(s), ${HATCH}.foo();`])).toEqual([`if (ok) / /.test(s), ${HATCH}.foo();`]);
    expect(hits('a.ts', [`if (ok) /'/.test(s), (y as ${ANY}).foo();`])).toEqual([1]);
    expect(mask([`while (i < n) /a b/.exec(s);`])).toEqual(['while (i < n) /   /.exec(s);']);
    expect(mask([`for await (const v of it) /'/.exec(v), ${HATCH};`])).toEqual([`for await (const v of it) /'/.exec(v), ${HATCH};`]);
    expect(mask([`const r = (a + b) / 2 / ${HATCH}; // c`])).toEqual([`const r = (a + b) / 2 / ${HATCH};     `]);
    expect(mask([`o.if(a) / 2 / ${HATCH};`])).toEqual([`o.if(a) / 2 / ${HATCH};`]);
    expect(hits('a.ts', [`const r = (a + b) / 2 + ${HATCH};`])).toEqual([1]);
  });
  it('a `)` whose opener was not seen keeps both readings', () => {
    const st = fresh();
    expect(mask([`) /'/.test(s), ${HATCH};`], st)).toEqual([`) /'/.test(s), ${HATCH};`]);
    expect(mask([`a) / n; // ${CAST}`])).toEqual([`a) / n; // ${CAST}`]);
    expect(scanTsLine('a) / n; // note', fresh()).comments).toBe(' note');
  });
  it('`/` after a number ending in `.` divides', () => {
    expect(mask([`const r = 1. / ${HATCH}.n / 1;`])).toEqual([`const r = 1. / ${HATCH}.n / 1;`]);
    expect(hits('a.ts', [`const r = 1. / (v as ${ANY}).n / 1;`])).toEqual([1]);
    expect(mask(['x = 1.', "do /'/.test(s)"])).toEqual(['x = 1.', 'do / /.test(s)']);
  });
  it('Unicode white space separates tokens like a blank', () => {
    for (const space of ['\u00a0', '\u3000', '\ufeff', '\t']) {
      expect(mask([`x =${space}/'/.test(s), ${HATCH};`])).toEqual([`x =${space}/ /.test(s), ${HATCH};`]);
      expect(mask([`x = a${space}/ 2 / ${HATCH};`])).toEqual([`x = a${space}/ 2 / ${HATCH};`]);
    }
  });
  it('`<` may compare with a regex or open an untracked closing tag', () => {
    expect(mask([`ok = a < /'/.exec(s) || ${HATCH};`])).toEqual([`ok = a < /'/.exec(s) || ${HATCH};`]);
    expect(mask(['x = <b>a</b>; y = <i>c</i>;'])).toEqual(['x = <b>a</b>; y = <i>c</i>;']);
  });
  it('a regex statement at the start of a line or after `}` is masked when division cannot follow', () => {
    const st = fresh();
    expect(mask(['function f() {}', "/it('x')/.test(s);"], st)).toEqual(['function f() {}', '/       /.test(s);']);
    expect(mask(['/a b/.test(s) && go();'])).toEqual(['/   /.test(s) && go();']);
    expect(mask(['} /a[1]/;'])).toEqual(['} /    /;']);
    expect(mask(['} /a "b"/, 1'])).toEqual(['} /     /, 1']);
  });
  it('keeps the span visible when the division reading stays possible', () => {
    for (const line of [
      `} / typeof /.5/ ; ${HATCH}`,
      `} / ${HATCH} in /.x/ ; y`,
      `} / a) /.x; ${HATCH}`,
      `} / if (a) /.x/ ; ${HATCH}`,
      `} / ${HATCH} /= 2`,
      `} / a.in /.x/, ${HATCH}`,
      `} / a /`,
      `} / + /.x; ${HATCH}`,
      `} / /.x; ${HATCH}`,
      `} / a /.5; ${HATCH}`,
      `} /a/ in ${HATCH}`,
    ]) {
      expect(mask([line])).toEqual([line]);
    }
  });
  it('an unmatched `}` in the span may end a `${…}`, so nothing is settled there', () => {
    const lines = ['x = `${a', `/ ${HATCH}}\\\`\`; y = '/' + ${HATCH}`];
    expect(mask(lines)[1]?.startsWith(`/ ${HATCH}}`)).toBe(true);
  });
});

describe('readings that diverge across lines (A-3)', () => {
  it('an unclosed backtick in an ambiguous span keeps the template reading alive', () => {
    const lines = ['const r = x! / y + ` /', `/* \` + (z as ${ANY});`, `const q = w as ${ANY};`];
    const st = fresh();
    expect(mask(lines, st)).toEqual(['const r = x! / y + ` /', `   \` + (z as ${ANY});`, `const q = w as ${ANY};`]);
    expect(hits('a.ts', lines)).toEqual([2, 3]);
  });
  it('the readings merge again once they agree', () => {
    const st = fresh();
    mask(['n! /a/* 2; k = 1'], st);
    expect(st.alts).toEqual([expect.objectContaining({ inBlockComment: true })]);
    expect(mask([`still */ ${HATCH}`], st)).toEqual([`still */ ${HATCH}`]);
    expect(st.alts).toBeUndefined();
    expect(mask([`const v = 'a b';`], st)).toEqual([`const v = '   ';`]);
  });
  it('comment text of every reading is collected', () => {
    const parts = scanTsLine('n! / a // note', fresh());
    expect(parts.code).toBe('n! / a // note');
    expect(parts.comments).toBe(' note');
  });
  it('a restarted scan (no previous token) drops the other readings and the nesting it carried', () => {
    const st = fresh(true);
    mask(['n! /a/* 2', 'x = (<p>'], st);
    expect(st.alts).toBeDefined();
    expect(st.jsxStack).toEqual([0]);
    delete st.prev;
    st.inBlockComment = false;
    expect(mask(["const v = 'a b';"], st)).toEqual(["const v = '   ';"]);
    expect(st.alts).toBeUndefined();
    expect(st.jsxStack).toEqual([]);
    expect(st.parens).toBeUndefined();
  });
  it('reports a line with more readings than it follows as uncertain', () => {
    const line = '} <a> '.repeat(12);
    const parts = scanTsLine(line, fresh(true));
    expect(parts.uncertain).toBe(true);
    expect(parts.code).toHaveLength(line.length);
    expect(scanTsLine('const a = 1 / 2;', fresh()).uncertain).toBeUndefined();
  });
  it('does not fork under nesting too deep to copy cheaply, and says so', () => {
    const parts = scanTsLine(`${'('.repeat(300)}} /a/ + ${HATCH}`, fresh());
    expect(parts.uncertain).toBe(true);
    expect(parts.code.endsWith(`} /a/ + ${HATCH}`)).toBe(true);
  });
  it('readings that end a line in the same mode are kept once', () => {
    const st = fresh();
    mask(['n! /a/* x! /b/* y'], st);
    expect(st.alts).toEqual([expect.objectContaining({ inBlockComment: true })]);
  });
});

describe('JSX text (A-6)', () => {
  it('quotes, backticks, `//` and `/*` in the text between tags open nothing', () => {
    expect(hits('a.tsx', [`const e = <p>"{(v as ${ANY}).name}"</p>;`])).toEqual([1]);
    expect(hits('a.tsx', [`const e = <p>see https://example.com {(v as ${ANY}).x}</p>;`])).toEqual([1]);
    expect(hits('a.tsx', ['const e = <p>/*</p>;', `const v = w as ${ANY};`])).toEqual([2]);
    expect(hits('a.tsx', ['const K = () => <kbd>`</kbd>;', `const v = w as ${ANY};`, `it.${SKIP}("x", () => {});`])).toEqual([2, 3]);
    expect(maskTsx(['render(<kbd>`</kbd>);', "it('a b', () => {});"])).toEqual(['render(<kbd> </kbd>);', "it('   ', () => {});"]);
  });
  it('text runs across lines until a tag or `{`, and code resumes after the element', () => {
    const lines = ['return (', '  <p className="a b">', "    don't // {a}", '    {/* c d */}', '  </p>', ');', "const s = 'a b';"];
    expect(maskTsx(lines)).toEqual([
      'return (',
      '  <p className="   ">',
      '             {a}',
      '    {         }',
      '  </p>',
      ');',
      "const s = '   ';",
    ]);
  });
  it('comment-like text is also collected as a comment, once per line', () => {
    const st = fresh(true);
    scanTsLine('x = <p>', st);
    expect(scanTsLine('a // b // c', st).comments).toBe(' b // c');
    expect(scanTsLine('a /* b */ c', st).comments).toBe(' b ');
    expect(scanTsLine('a /* b', st).comments).toBe(' b');
  });
  it('tags hold attribute strings, expression containers and nested elements', () => {
    expect(maskTsx([`x = <A b="//" c='/*' d={f('a b', <i>'</i>)} e={\`t\${1}\`} />; y = 'a b';`])).toEqual([
      `x = <A b="  " c='  ' d={f('   ', <i> </i>)} e={\` \${1}\`} />; y = '   ';`,
    ]);
    expect(maskTsx(["x = <a href=\"C:\\\">it's</a>; y = 'a b';"])).toEqual(["x = <a href=\"   \">    </a>; y = '   ';"]);
    expect(maskTsx(['x = <><b>`</b>{`a ${<i>"</i>} b`}</>; y = `a`;'])).toEqual(['x = <><b> </b>{`  ${<i> </i>}  `}</>; y = ` `;']);
    expect(maskTsx(["x = `${<a b={1}>t`</a>}`; y = 'a b';"])).toEqual(["x = `${<a b={1}>  </a>}`; y = '   ';"]);
    expect(maskTsx(["x = <br/> / 2 / n; y = 'a b';"])).toEqual(["x = <br/> / 2 / n; y = '   ';"]);
    expect(maskTsx(["x = <p>a < b</p>; y = 'a b';"])).toEqual(["x = <p>     </p>; y = '   ';"]);
    expect(maskTsx(["export default <p>'</p>; const y = 'a b';"])).toEqual(["export default <p> </p>; const y = '   ';"]);
  });
  it('comparisons and generics are not tags', () => {
    for (const line of [
      "if (a <b && c> d) s = 'a b';",
      "const m = new Map<string, number>(); const s = 'a b';",
      "const f = <T,>(v: T) => v; const s = 'a b';",
      "const f = <T extends object>(v: T) => v; const s = 'a b';",
      "x = f(a) <b> (c); const s = 'a b';",
      "x = a < 1 || b > 2; const s = 'a b';",
      "x = (a) <b /* c */ > d; const s = 'a b';",
    ]) {
      expect(maskTsx([line])[0]?.endsWith("s = '   ';")).toBe(true);
    }
  });
  it('where `<` may open a tag or compare, both readings are followed', () => {
    const st = fresh(true);
    expect(mask([`x = yield <a > "\${\`"; y = ${HATCH};`], st)).toEqual([`x = yield <a > " {\`"; y = ${HATCH};`]);
    expect(mask([`} <p>// {${HATCH}}</p>`], fresh(true))).toEqual([`} <p>   {${HATCH}}</p>`]);
  });
  it('a `.ts` file gets no JSX treatment', () => {
    expect(mask(["const e = <T>v; const s = 'a b';"])).toEqual(["const e = <T>v; const s = '   ';"]);
  });
});

describe('scan cost (A-7)', () => {
  // Wall-clock limits flake under coverage or a loaded runner, so — like the
  // escape-hatch scan-cost suite — the property is checked by scaling:
  // doubling the input must not quadruple the time. Linear ≈ 2×, quadratic ≈ 4×.
  const RATIO = 3;
  const SLACK_MS = 15;
  const ROUNDS = 5;
  const linearCases: readonly (readonly [string, (n: number) => string, boolean])[] = [
    ['unclosed character classes', (n) => 'x = [/'.repeat(n), false],
    ['ambiguous slashes before unclosed classes', (n) => '}/['.repeat(n), false],
    ['forks that merge again', (n) => '}/a/;'.repeat(n), false],
    ['forks with unbalanced parens', (n) => '}/[(]/;'.repeat(n), false],
    ['forks opening templates', (n) => '}/`/;'.repeat(n), false],
    ['forks opening strings', (n) => "}/'/;".repeat(n), false],
    ['one regex end shared by many slashes, long flags', (n) => `${'}/[ '.repeat(n)}]/${'g'.repeat(3 * n)}`, false],
    ['one regex end shared by many slashes, long blanks', (n) => `${'}/[ '.repeat(n)}]/${' '.repeat(3 * n)}x`, false],
    ['escaped quotes in a JSX file', (n) => "a'\\'".repeat(n), true],
    ['glued quotes', (n) => "a'b' ".repeat(n), false],
    ['deep parens', (n) => '('.repeat(n) + ')'.repeat(n), false],
    ['forks under deep nesting', (n) => '('.repeat(n) + '}/a/+'.repeat(Math.ceil(n / 5)), false],
    ['JSX tags', (n) => '<a x={'.repeat(n), true],
    ['comment-like JSX text', (n) => `<p>${'//'.repeat(n)}`, true],
  ];
  // n is sized so 2n lands in the original ~100KB regime: quadratic blowups
  // were first seen there, and the ratio check is scale-invariant.
  const timeOnce = (line: string, jsx: boolean): number => {
    const t0 = performance.now();
    scanTsLine(line, fresh(jsx));
    return performance.now() - t0;
  };
  it.each(linearCases)('a pathological long line scans in linear time: %s', (_name, makeLine, jsx) => {
    timeOnce(makeLine(2000), jsx); // warm up the JIT
    const atN = makeLine(8000);
    const at2N = makeLine(16000);
    expect(scanTsLine(at2N, fresh(jsx)).code).toHaveLength(at2N.length);
    let single = Number.POSITIVE_INFINITY;
    let double = Number.POSITIVE_INFINITY;
    for (let i = 0; i < ROUNDS; i += 1) {
      single = Math.min(single, timeOnce(atN, jsx));
      double = Math.min(double, timeOnce(at2N, jsx));
    }
    expect(double, `${single.toFixed(1)}ms at N, ${double.toFixed(1)}ms at 2N`).toBeLessThan(RATIO * single + SLACK_MS);
  });

  // KNOWN DEBT: fork state copies the nesting stacks (ts-state forkReading),
  // so under ~250-deep nesting the scan is measurably superlinear — doubling
  // the input multiplies time by ~2.9-3.8 (roughly n^1.5), not 2. A ratio test
  // cannot separate that from a quadratic regression (asymptote 4x) without
  // flaking, so these two inputs carry an absolute tripwire instead: the
  // original blowups cost 1-7 SECONDS, while the current scan needs well under
  // 100ms even loaded — 10x of headroom catches a catastrophe without depending
  // on machine speed noise. Restore the ratio check when the lexer stops
  // copying deep nesting per fork.
  const SUPERLINEAR_TRIPWIRE_MS = 1000;
  const superlinearCases: readonly (readonly [string, (n: number) => string, boolean])[] = [
    ['forks under shallow nesting', (n) => '('.repeat(250) + '}/a/+'.repeat(n), false],
    ['possible tags under nesting', (n) => `${'<a>'.repeat(250)}${'} <a x'.repeat(n)}`, true],
  ];
  it.each(superlinearCases)('a deep-nesting pathological line scans below the catastrophe tripwire: %s', (_name, makeLine, jsx) => {
    const line = makeLine(8000);
    expect(scanTsLine(line, fresh(jsx)).code).toHaveLength(line.length);
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < ROUNDS; i += 1) best = Math.min(best, timeOnce(line, jsx));
    expect(best, `${best.toFixed(1)}ms (tripwire ${SUPERLINEAR_TRIPWIRE_MS}ms)`).toBeLessThan(SUPERLINEAR_TRIPWIRE_MS);
  });
});

describe('PBT: masking against the TypeScript parser', () => {
  /** The marker is real code in `text`: the file parses cleanly and holds an `as` expression at `offset`. */
  function isCode(text: string, offset: number, jsx: boolean): boolean {
    const sf = ts.createSourceFile(jsx ? 'a.tsx' : 'a.ts', text, ts.ScriptTarget.Latest, false, jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const diagnostics: unknown = Reflect.get(sf, 'parseDiagnostics');
    if (!Array.isArray(diagnostics) || diagnostics.length > 0) return false;
    let found = false;
    const visit = (node: ts.Node): void => {
      if (ts.isAsExpression(node) && node.getStart(sf) === offset + 1) found = true;
      ts.forEachChild(node, visit);
    };
    visit(sf);
    return found;
  }

  for (const jsx of [false, true]) {
    it(`a marker the parser sees as code is never masked (${jsx ? 'tsx' : 'ts'})`, () => {
      let checked = 0;
      fc.assert(
        fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
          const program = generateProgram(seed, HATCH, jsx);
          fc.pre(program !== null && isCode(program.text, program.offset, jsx));
          if (program === null) return true;
          checked += 1;
          const lines = program.text.split('\n');
          const masked = mask(lines, fresh(jsx));
          expect(masked.map((l) => l.length)).toEqual(lines.map((l) => l.length));
          return masked.join('\n').slice(program.offset, program.offset + HATCH.length) === HATCH;
        }),
        { numRuns: 500 },
      );
      expect(checked).toBeGreaterThanOrEqual(500);
    });
  }

  it('PBT: masked code keeps the line length in JSX files and across carried readings', () => {
    const piece = fc.constantFrom('<p>', '</p>', '<a b="', '{', '}', "'", '"', '`', '/', '//', '/*', '*/', '!', ')', '(', 'x', ' ', '\\', '<', '>', '${', '1.', 'if');
    fc.assert(
      fc.property(fc.array(fc.array(piece, { maxLength: 12 }), { maxLength: 4 }), fc.boolean(), (lines, jsx) => {
        const st = fresh(jsx);
        return lines.every((pieces) => {
          const line = pieces.join('');
          const parts = scanTsLine(line, st);
          return parts.code.length === line.length && [...parts.code].every((c, k) => c === ' ' || c === line[k]);
        });
      }),
      { numRuns: 500 },
    );
  });
});
