/**
 * Escape-hatch evasion specs, part 2: lexer ambiguities (regex vs division,
 * JSX apostrophes), equivalent spellings of the double cast, further `any`
 * type positions, test-modifier call variants and hatches split around
 * unchanged lines. Every escape-hatch token below lives inside a string
 * literal on purpose so the repo's own scans never trip on this file.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { EscapeHatchOptions } from '../../src/domain/escape-hatch.js';
import type { ParsedDiff } from '../../src/domain/diff-parser.js';
import { toPosixPath } from '../../src/domain/types.js';

const ALL: EscapeHatchOptions = {
  languages: 'auto',
  rules: ['type_bypass', 'lint_bypass', 'test_skip'],
};

/** Added lines at explicit line numbers (gaps = unchanged lines the diff does not show). */
function diffAt(path: string, added: readonly (readonly [number, string])[]): ParsedDiff {
  return {
    files: [
      {
        path: toPosixPath(path),
        status: 'modified',
        addedLines: added.map(([lineNumber, content]) => ({ lineNumber, content })),
        removedLineCount: 0,
        isBinary: false,
        hunkCount: 1,
      },
    ],
  };
}

function scan(path: string, added: readonly string[]) {
  return detectEscapeHatches(diffAt(path, added.map((l, i) => [i + 1, l] as const)), ALL);
}

const ANY = 'an' + 'y';
const UNK = 'unk' + 'nown';
const SKIP = 'sk' + 'ip';
const ONLY = 'on' + 'ly';
const TYPED = `const y: ${ANY} = 1 / 2;`;

describe('evasion: two divisions must not mask the code between them', () => {
  const hidden = [
    `const z = i++ / 2; ${TYPED}`,
    `const z = i-- / 2; ${TYPED}`,
    `const z = n! / 2; const y = (q as ${ANY}) / 2;`,
    `const z = o.return / 2; ${TYPED}`,
    `const z = x.new / 2; ${TYPED}`,
    `const z = x.delete / 2; ${TYPED}`,
    `const z = x.case / 2; ${TYPED}`,
    `const z = x?.typeof / 2; ${TYPED}`,
    `const z = x . void / 2; ${TYPED}`,
    `const z = of / 2; ${TYPED}`,
    `const z = <number>{} / 2; ${TYPED}`,
    `const z = é / 2; ${TYPED}`,
    `const z = n! / f('a') / 2; ${TYPED}`,
    `const z = n! / f('a/b', (q as ${ANY})) / 2;`,
    `const z = n! / 2; it.${SKIP}('x', () => {}); f(1 / 2);`,
  ];
  for (const line of hidden) {
    it(`detects: ${line}`, () => {
      expect(scan('src/a.ts', [line])).toHaveLength(1);
    });
  }
  it('a `/` opening a non-contiguous added line is not assumed to start a regex', () => {
    const d = diffAt('src/a.ts', [
      [1, 'const ok = 1;'],
      [40, `/ 2; ${TYPED}`],
    ]);
    expect(detectEscapeHatches(d, ALL).map((v) => v.line)).toEqual([40]);
  });
  it('a `/` after a closing brace on the previous line is not assumed to start a regex', () => {
    expect(scan('src/a.ts', ['const z = <number>{}', `/ 2; ${TYPED}`])).toHaveLength(1);
  });
  it('real regex literals after the ambiguous tokens still do not open strings or templates', () => {
    expect(scan('src/a.ts', [`if (!/'/.test(s)) f(y as ${ANY});`])).toHaveLength(1);
    expect(scan('src/a.ts', ['function f() {}', '/`/.test(s);', `const x: ${ANY} = 1;`])).toHaveLength(1);
    expect(scan('src/a.ts', ['if (!/"/.test(s)) g();', `const x: ${ANY} = 1;`])).toHaveLength(1);
  });
  it('hatch text inside an unambiguous regex literal stays masked', () => {
    expect(scan('src/a.ts', [`const r = /as ${ANY}|\\.${ONLY}\\(/;`])).toHaveLength(0);
    expect(scan('src/a.ts', [`return /: ${ANY}/.test(s);`])).toHaveLength(0);
    expect(scan('src/a.ts', [`if (!/\\.${SKIP}\\(/.test(s)) f();`])).toHaveLength(0);
    expect(scan('src/a.ts', [`f(a, /as ${ANY}/, b);`])).toHaveLength(0);
    expect(scan('src/a.ts', [`const ok = x.y && /as ${ANY}/.test(s);`])).toHaveLength(0);
  });
  it('PBT: an ambiguous division prefix never hides a later hatch on the same line', () => {
    const lhs = fc.constantFrom('i++', 'i--', 'n!', 'o.return', 'x.new', 'of', '<number>{}', 'a[0]', 'f()', 'é');
    const mid = fc.constantFrom('', "f('a');", 'g("b");', 'h(`c`);', 'k(1 / 3);');
    fc.assert(
      fc.property(lhs, mid, (l, m) => scan('src/a.ts', [`const z = ${l} / 2; ${m} ${TYPED}`]).length === 1),
    );
  });
});

describe('evasion: equivalent spellings of the double cast', () => {
  const flagged = [
    `const v = (x as ${UNK}) as Foo;`,
    `const v = ((x as ${UNK})) as Foo;`,
    `return (x as ${UNK}) as Foo;`,
    `const v = (f(x) as ${UNK}) as Foo;`,
    `const v = <Foo><${UNK}>value;`,
    `const v = <Foo>(<${UNK}>value);`,
    `const v = (<${UNK}>value) as Foo;`,
  ];
  for (const line of flagged) {
    it(`detects: ${line}`, () => {
      expect(scan('src/a.ts', [line])).toHaveLength(1);
    });
  }
  it('detects the parenthesised form split over two lines', () => {
    expect(scan('src/a.ts', [`const v = (x as ${UNK})`, '  as Foo;'])).toHaveLength(1);
  });
  const clean = [
    `const r = parse(x as ${UNK}) as Result;`,
    `const r = a.b.parse(x as ${UNK}) as Result;`,
    `const v = <${UNK}>value;`,
    `const m: Map<string, Array<${UNK}>> = new Map<string, Array<${UNK}>>();`,
    `const u = x as ${UNK};`,
    `function f(x: ${UNK}) { return (x as string) as Foo; }`,
  ];
  for (const line of clean) {
    it(`does not flag: ${line}`, () => {
      expect(scan('src/a.ts', [line])).toHaveLength(0);
    });
  }
});

describe('evasion: further `any` type positions', () => {
  const flagged = [
    `const [v]: [${ANY}] = [JSON.parse(s)];`,
    `const [v] = (JSON.parse(s) as [${ANY}]);`,
    `let t: [string, ...${ANY}[]];`,
    `function f<T = ${ANY}>(x: T) {}`,
    `class Box<T = ${ANY}, U = string> {}`,
    `type P<T> = T extends string ? ${ANY} : never;`,
  ];
  for (const line of flagged) {
    it(`detects: ${line}`, () => {
      expect(scan('src/a.ts', [line])).toHaveLength(1);
    });
  }
  const clean = [
    'const xs = [anything, anyOf];',
    `const m = { ${ANY}: 1 }; const k = [many];`,
    'function f<T = string>(x: T) {}',
    'type P<T> = T extends string ? Anything : never;',
    `const s = "<T = ${ANY}>"; // [${ANY}]`,
  ];
  for (const line of clean) {
    it(`does not flag: ${line}`, () => {
      expect(scan('src/a.ts', [line])).toHaveLength(0);
    });
  }
  it('does not apply the new type positions to plain JS', () => {
    expect(scan('src/a.js', [`const xs = [${ANY}]; const v = c ? ${ANY} : b;`])).toHaveLength(0);
  });
});

describe('evasion: test-modifier call variants', () => {
  const flagged = [
    `(it.${SKIP})('x', () => {});`,
    `(0, it.${ONLY})('x', () => {});`,
    `((describe.${SKIP}))('x', () => {});`,
    `it.${SKIP}?.('x', () => {});`,
    `it.${ONLY}?.('x', () => {});`,
    `it.${SKIP}.call(null, 'x', () => {});`,
    `test.${ONLY}.apply(null, ['x', () => {}]);`,
    `const s = it.${SKIP}.bind(null);`,
    "it.sk\\u0069p('x', () => {});",
    "it.\\u{73}kip('x', () => {});",
    "it.\\u006fnly('x', () => {});",
    `it('x', { ${SKIP}: true }, () => {});`,
    `test('x', { timeout: 5, ${SKIP}: 'flaky' }, () => {});`,
    `describe('x', { ${ONLY}: true }, () => {});`,
    `it('x', { todo: true }, () => {});`,
    `it('x', { ${SKIP} }, () => {});`,
    `it.concurrent('x', { ${SKIP}: cond }, () => {});`,
  ];
  for (const line of flagged) {
    it(`detects: ${line}`, () => {
      expect(scan('tests/a.spec.ts', [line])).toHaveLength(1);
    });
  }
  it('leaves an out-of-range identifier escape alone', () => {
    expect(scan('tests/a.spec.ts', ["it.\\u{110000}kip('x', () => {});"])).toHaveLength(0);
  });
  it('detects the options form split over lines', () => {
    expect(scan('tests/a.spec.ts', ["it('x', {", `  ${SKIP}: true,`, '}, () => {});'])).toHaveLength(1);
  });
  const clean = [
    `const opts = { ${SKIP}: true }; run(opts);`,
    `it('x', { ${SKIP}: false }, () => {});`,
    `it('x', { timeout: 5000, retry: 2 }, () => {});`,
    `it('passes options through', () => { expect(f({ ${SKIP}: true })).toBe(1); });`,
    `if (opts.${SKIP}) return;`,
    `const k = (opts.${SKIP}) ? 1 : 2;`,
    'const skipped = list.filter((t) => t.skipped);',
    "const s = 'a\\u0069b'; const t = `\\u0069`;",
  ];
  for (const line of clean) {
    it(`does not flag: ${line}`, () => {
      expect(scan('tests/a.spec.ts', [line])).toHaveLength(0);
    });
  }
});

describe('evasion: JSX text apostrophes', () => {
  for (const ext of ['tsx', 'ts']) {
    it(`an apostrophe in JSX text does not open a string (.${ext})`, () => {
      expect(scan(`src/a.${ext}`, [`export const e = <p>don't</p>, y: ${ANY} = 1;`])).toHaveLength(1);
      expect(scan(`src/a.${ext}`, [`export const e = <p>it's</p>, y: ${ANY} = f('x');`])).toHaveLength(1);
      expect(scan(`src/a.${ext}`, [`export const e = <p>5" wide</p>, y: ${ANY} = 1;`])).toHaveLength(1);
    });
  }
  it('an unclosed quote is JSX text in .tsx/.jsx but still an unterminated string elsewhere', () => {
    const line = `export const e = <p>the 'cat</p>, y: ${ANY} = 1;`;
    expect(scan('src/a.tsx', [line])).toHaveLength(1);
    expect(scan('src/a.jsx', [`const e = <p>the 'cat</p>; it.${ONLY}(name, () => {});`])).toHaveLength(1);
    expect(scan('src/a.ts', [`const s = 'unterminated as ${ANY} text;`])).toHaveLength(0);
  });
  it('an apostrophe in JSX text does not hide a test modifier in .jsx', () => {
    expect(scan('src/a.jsx', [`const e = <p>don't</p>; it.${ONLY}('x', () => {});`])).toHaveLength(1);
  });
  it('real string literals are still masked, including right after keywords', () => {
    expect(scan('src/a.tsx', [`const s = 'x as ${ANY}'; const t = "y: ${ANY}";`])).toHaveLength(0);
    expect(scan('src/a.ts', [`function f() { return'as ${ANY}'; }`])).toHaveLength(0);
    expect(scan('src/a.ts', [`switch (k) { case'as ${ANY}': break; }`])).toHaveLength(0);
    expect(scan('src/a.ts', [`const e = <p title="as ${ANY}">ok</p>;`])).toHaveLength(0);
  });
});

describe('evasion: hatches split around unchanged lines', () => {
  const split = (gap: number, first: string, second: string): ParsedDiff =>
    diffAt('src/a.ts', [
      [10, first],
      [10 + gap + 1, second],
    ]);
  it('joins the halves across one to three unchanged lines', () => {
    for (const gap of [1, 2, 3]) {
      const v = detectEscapeHatches(split(gap, 'const a = b as', `${ANY}; foo();`), ALL);
      expect(v.map((x) => x.line)).toEqual([10 + gap + 1]);
    }
    expect(detectEscapeHatches(split(1, 'const x:', `  ${ANY} = 1;`), ALL)).toHaveLength(1);
    expect(detectEscapeHatches(split(2, `const v = y as ${UNK}`, '  as Foo;'), ALL)).toHaveLength(1);
  });
  it('does not join across more than three unchanged lines', () => {
    expect(detectEscapeHatches(split(4, 'const a = b as', `${ANY}; foo();`), ALL)).toHaveLength(0);
  });
  it('the gap budget is measured from the first half, not reset by added filler lines', () => {
    const d = diffAt('src/a.ts', [
      [10, 'const a = b as'],
      [12, '// filler'],
      [14, '// filler'],
      [16, `${ANY}; foo();`],
    ]);
    expect(detectEscapeHatches(d, ALL)).toHaveLength(0);
  });
  it('a statement or block boundary before the gap opens no seam', () => {
    expect(detectEscapeHatches(split(1, 'const a = b;', `${ANY}thing();`), ALL)).toHaveLength(0);
    expect(detectEscapeHatches(split(1, 'const a = f(b);', '(c);'), ALL)).toHaveLength(0);
    expect(detectEscapeHatches(split(2, 'if (ok) { g(a as T) }', `${ANY}thing();`), ALL)).toHaveLength(0);
  });
  it('ordinary edits around an unchanged line are not flagged', () => {
    const d = diffAt('src/a.ts', [
      [5, 'const total = items'],
      [7, '  .map((x) => x.price)'],
      [9, '  .reduce((a, b) => a + b, 0);'],
    ]);
    expect(detectEscapeHatches(d, ALL)).toHaveLength(0);
    expect(detectEscapeHatches(split(2, 'if (ok) {', `${ANY}thing = 1;`), ALL)).toHaveLength(0);
  });
  it('lexer state is not carried across the gap', () => {
    const d = diffAt('src/a.ts', [
      [1, '/* start of a comment'],
      [3, `const x: ${ANY} = 1;`],
    ]);
    expect(detectEscapeHatches(d, ALL)).toHaveLength(1);
  });
});
