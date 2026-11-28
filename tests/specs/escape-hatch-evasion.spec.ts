/**
 * Escape-hatch evasion specs: spellings and lexical tricks that used to slip
 * past the detector (regex literals, exotic line terminators, split lines,
 * alternative `any` positions, test-modifier variants, JS-family files).
 * Every escape-hatch token below lives inside a string literal on purpose so
 * the repo's own scans never trip on this file.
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

/** Build a diff directly (independent of how the diff parser splits CRs). */
function diffOf(path: string, added: readonly string[], start = 1): ParsedDiff {
  return {
    files: [
      {
        path: toPosixPath(path),
        status: 'added',
        addedLines: added.map((content, i) => ({ lineNumber: start + i, content })),
        removedLineCount: 0,
        isBinary: false,
        hunkCount: 1,
      },
    ],
  };
}

function scan(path: string, added: readonly string[], opts: EscapeHatchOptions = ALL) {
  return detectEscapeHatches(diffOf(path, added), opts);
}

const ANY = 'an' + 'y';

describe('evasion: regex literals', () => {
  it('a `/*` inside a regex literal does not open a block comment', () => {
    const v = scan('src/a.ts', [
      'const r = /[/*]/;',
      `const x = y as ${ANY};`,
      '// @ts-' + 'ignore',
      'it.sk' + 'ip("a", () => {});',
    ]);
    expect(v.map((x) => x.line)).toEqual([2, 3, 4]);
  });
  it('a quote inside a regex literal does not open a string', () => {
    expect(scan('src/a.ts', [`const r = /'/; const x = y as ${ANY};`])).toHaveLength(1);
    expect(scan('src/a.ts', [`const r = /"/g.test(s) && (y as ${ANY});`])).toHaveLength(1);
    expect(scan('src/a.ts', [`const r = /\`/; const x = y as ${ANY};`])).toHaveLength(1);
  });
  it('escaped slashes and character classes stay inside the regex', () => {
    expect(scan('src/a.ts', [`const r = /a\\/'b[/']/u; const x: ${ANY} = 1;`])).toHaveLength(1);
  });
  it('escape-hatch text inside a regex literal is not code', () => {
    expect(scan('src/a.ts', [`const r = /as ${ANY}|\\.only\\(/;`])).toHaveLength(0);
    expect(scan('src/a.ts', ['if (/@ts-' + 'ignore/.test(s)) f();'])).toHaveLength(0);
  });
  it('regex after keywords and operators, division after values', () => {
    expect(scan('src/a.ts', [`return /'/.test(s) ? (y as ${ANY}) : 0;`])).toHaveLength(1);
    expect(scan('src/a.ts', [`const q = a / b; const x = y as ${ANY}; const z = c / d;`])).toHaveLength(1);
    expect(scan('src/a.ts', [`const q = f(a) / 2 / (y as ${ANY});`])).toHaveLength(1);
    expect(scan('src/a.ts', [`const q = arr[0] / 2; const w = 'x' / 1; const x: ${ANY} = 1;`])).toHaveLength(1);
  });
  it('regex vs division state carries across lines', () => {
    expect(scan('src/a.ts', ['const a = b', `/ c; const x: ${ANY} = 1;`])).toHaveLength(1);
    expect(scan('src/a.ts', ['const a =', `/'/.test(s); const x: ${ANY} = 1;`])).toHaveLength(1);
  });
  it('an unterminated slash is treated as division, never as a mask', () => {
    expect(scan('src/a.ts', [`const a = (b, /c); const x: ${ANY} = 1;`])).toHaveLength(1);
  });
  it('JSX closing tags are not regex literals', () => {
    expect(scan('src/a.tsx', [`const e = <a>{y as ${ANY}}</a>;`])).toHaveLength(1);
  });
});

describe('evasion: line terminators', () => {
  for (const [name, ch] of [
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029'],
    ['bare CR', '\r'],
  ] as const) {
    it(`a ${name} ends a // comment and the tail is scanned`, () => {
      expect(scan('src/a.ts', [`// hi${ch} const x = y as ${ANY};`])).toHaveLength(1);
      expect(scan('src/a.ts', [`const a = 1; //${ch} const x = y as ${ANY};`])).toHaveLength(1);
    });
  }
  it('a bare CR ends a quoted string (strings cannot span lines)', () => {
    expect(scan('src/a.ts', [`const s = 'open\r const x = y as ${ANY};`])).toHaveLength(1);
  });
  it('a bare CR ends a python # comment', () => {
    expect(scan('pkg/a.py', ['x = 1  # note\r y = cast(Any, z)'])).toHaveLength(1);
  });
  it('a trailing CR (CRLF content) changes nothing', () => {
    expect(scan('src/a.ts', ['// comment as ' + ANY + '\r'])).toHaveLength(0);
    expect(scan('src/a.ts', [`const x: ${ANY} = 1;\r`])).toHaveLength(1);
  });
});

describe('evasion: hatches split across added lines', () => {
  it('detects `: any`, `as any` and `as unknown as` split over two lines', () => {
    expect(scan('src/a.ts', ['const x:', `  ${ANY} = 1;`])).toHaveLength(1);
    expect(scan('src/a.ts', ['const v = y as', `  ${ANY};`])).toHaveLength(1);
    expect(scan('src/a.ts', ['const v = y as unknown', '  as Foo;'])).toHaveLength(1);
  });
  it('reports the line where the split hatch completes', () => {
    const v = scan('src/a.ts', ['const ok = 1;', 'const x:', `  ${ANY} = 1;`]);
    expect(v.map((x) => x.line)).toEqual([3]);
  });
  it('bridges comment-only and blank lines between the halves', () => {
    expect(scan('src/a.ts', ['const v = y as', '  // why not', '', `  ${ANY};`])).toHaveLength(1);
  });
  it('does not join non-consecutive added lines', () => {
    const d: ParsedDiff = {
      files: [
        {
          ...diffOf('src/a.ts', []).files[0]!,
          addedLines: [
            { lineNumber: 1, content: 'const v = y as' },
            { lineNumber: 9, content: `  ${ANY}thing;` },
            { lineNumber: 20, content: `  ${ANY};` },
          ],
        },
      ],
    };
    expect(detectEscapeHatches(d, ALL)).toHaveLength(0);
  });
  it('does not treat an object key named any on the next line as a type', () => {
    expect(scan('src/a.ts', ['const m = {', '  a: 1,', `  ${ANY}: 2,`, `  ${ANY}?: 3,`, '};'])).toHaveLength(0);
  });
  it('does not double-report a hatch already complete on one line', () => {
    expect(scan('src/a.ts', [`const x: ${ANY} = 1;`, 'const y = 2;'])).toHaveLength(1);
  });
  it('detects python cast(Any split across lines', () => {
    expect(scan('pkg/a.py', ['y = cast(', '    Any, z)'])).toHaveLength(1);
  });
});

describe('evasion: `any` in other type positions', () => {
  const cases = [
    `type Loose = ${ANY};`,
    `type Gen<T = string> = ${ANY};`,
    `type F = () => ${ANY};`,
    `let x: string | ${ANY};`,
    `let x: Foo & ${ANY};`,
    `const v = y as (${ANY});`,
    `const v = y as(${ANY})[];`,
    `const a: Array<${ANY}> = [];`,
    `const p: Promise<${ANY}> = f();`,
    `const r: Record<string, ${ANY}> = {};`,
    `const v = <${ANY}>y;`,
    `let x: readonly ${ANY}[] = [];`,
    `const v = y satisfies ${ANY};`,
    `function f(a: (${ANY})) {}`,
  ];
  for (const line of cases) {
    it(`detects: ${line}`, () => {
      expect(scan('src/a.ts', [line])).toHaveLength(1);
    });
  }
  const clean = [
    'const company = many | anyway;',
    'type T = Company | Anything;',
    'const x = a || anyOf(b);',
    'const y = f(anyValue);',
    `const s = "type X = ${ANY}";`,
    `// type X = ${ANY}`,
    'const has = list.some((x) => x > 0);',
    `type K = keyof ${ANY};`,
    `const m = { a: 1, ${ANY}: 2, b: f<T>(x), c: y | z };`,
  ];
  for (const line of clean) {
    it(`does not flag: ${line}`, () => {
      expect(scan('src/a.ts', [line])).toHaveLength(0);
    });
  }
});

describe('evasion: directive comment forms', () => {
  it('detects triple-slash and block forms of @ts directives', () => {
    const v = scan('src/a.ts', [
      '/// @ts-' + 'ignore',
      '/// @ts-' + 'expect-error',
      '/* @ts-' + 'ignore */',
      '//// eslint-' + 'disable-line',
    ]);
    expect(v).toHaveLength(4);
  });
  it('leaves triple-slash references and prose alone', () => {
    expect(scan('src/a.ts', ['/// <reference types="node" />', '/// see @ts-' + 'ignore docs'])).toHaveLength(0);
  });
});

describe('evasion: test modifiers', () => {
  const flagged = [
    'it.sk' + 'ip.each([1, 2])("x", () => {});',
    'it.on' + 'ly.each([1])("x", () => {});',
    'describe.skipIf(true)("x", () => {});',
    'it.runIf(process.env.CI)("x", () => {});',
    'test.skipIf(cond)("x", () => {});',
    "it['sk" + "ip']('x', () => {});",
    'describe["on' + 'ly"]("x", () => {});',
    'test.concurrent[`sk' + 'ip`]("x", () => {});',
    'fit("x", () => {});',
    'fdescribe("x", () => {});',
    'xit("x", () => {});',
    'xdescribe("x", () => {});',
    'xit.each([1])("x", () => {});',
    'test.todo("x", () => { expect(1).toBe(1); });',
    'it.todo("x", async () => {});',
  ];
  for (const line of flagged) {
    it(`detects: ${line}`, () => {
      expect(scan('tests/a.spec.ts', [line])).toHaveLength(1);
    });
  }
  const clean = [
    'test.todo("write the edge case later");',
    "it['each']([1])('x', () => {});",
    "const k = obj['skip'];",
    'const opts = { skip: 1 }; opts.skip = 2;',
    'it.each([1])("x", () => {});',
  ];
  for (const line of clean) {
    it(`does not flag: ${line}`, () => {
      expect(scan('tests/a.spec.ts', [line])).toHaveLength(0);
    });
  }
});

describe('evasion: python spellings', () => {
  const flagged = [
    'y = typing.cast(typing.Any, x)',
    'y = cast(t.Any, x)',
    '@mark.sk' + 'ip',
    '@pytest.mark.sk' + 'ipif(True, reason="x")',
    '@unittest.sk' + 'ipIf(True, "x")',
    '@sk' + 'ipUnless(False, "x")',
    'self.sk' + 'ipTest("x")',
  ];
  for (const line of flagged) {
    it(`detects: ${line}`, () => {
      expect(scan('tests/test_a.py', [line])).toHaveLength(1);
    });
  }
  it('does not flag lookalikes', () => {
    expect(scan('tests/test_a.py', ['y = cast(int, x)', 'bookmark.skipped = 1', 's = "@mark.skip"'])).toHaveLength(0);
  });
});

describe('evasion: JS-family files', () => {
  for (const ext of ['js', 'jsx', 'mjs', 'cjs']) {
    it(`scans .${ext} for lint, test and ts-directive bypasses`, () => {
      const v = scan(`src/a.${ext}`, [
        'foo(); // eslint-' + 'disable-line',
        'it.on' + 'ly("x", () => {});',
        '// @ts-' + 'ignore',
      ]);
      expect(v).toHaveLength(3);
    });
  }
  it('does not apply TS type-assertion rules to plain JS', () => {
    expect(scan('src/a.js', [`const v = cond ? a : ${ANY};`, 'const w = x < any;'])).toHaveLength(0);
  });
  it('maps JS-family files onto the typescript language filter', () => {
    const pyOnly: EscapeHatchOptions = { languages: ['python'], rules: ALL.rules };
    const tsOnly: EscapeHatchOptions = { languages: ['typescript'], rules: ALL.rules };
    const line = ['it.on' + 'ly("x", () => {});'];
    expect(scan('src/a.js', line, pyOnly)).toHaveLength(0);
    expect(scan('src/a.js', line, tsOnly)).toHaveLength(1);
  });
});

describe('error convention', () => {
  it('every violation carries code, POSIX file, line, why and a single-action fix', () => {
    const v = detectEscapeHatches(
      {
        files: [
          diffOf('src\\win\\a.ts', [`const x: ${ANY} = 1;`, '// eslint-' + 'disable']).files[0]!,
          diffOf('tests/a.py', ['@pytest.mark.sk' + 'ip']).files[0]!,
          diffOf('src/b.js', ['it.on' + 'ly("x", () => {});']).files[0]!,
        ],
      },
      ALL,
    );
    expect(v).toHaveLength(4);
    for (const x of v) {
      expect(x.code).toBe('ESCAPE_HATCH');
      expect(x.file).toBeDefined();
      expect(x.file).not.toContain('\\');
      expect(x.line).toBeGreaterThan(0);
      expect(x.why.length).toBeGreaterThan(10);
      expect(x.fix.length).toBeGreaterThan(10);
      expect(x.fix.split(/[.;]\s+\S/)).toHaveLength(1);
    }
  });
});

describe('PBT: scanner robustness', () => {
  it('never throws and is deterministic on arbitrary added lines', () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 6 }), fc.constantFrom('a.ts', 'a.js', 'a.py'), (lines, f) => {
        const a = scan(`src/${f}`, lines);
        const b = scan(`src/${f}`, lines);
        return JSON.stringify(a) === JSON.stringify(b);
      }),
    );
  });
  it('prefixing a regex literal never hides a later hatch on the same line', () => {
    const body = fc.stringMatching(/^[a-z'"`*/[\]\\]{1,8}$/);
    fc.assert(
      fc.property(body, (b) => {
        const re = `/${b.replace(/[\\/[\]*]/g, '\\$&')}/`;
        return scan('src/a.ts', [`const r = ${re}; const x = y as ${ANY};`]).length === 1;
      }),
    );
  });
});
