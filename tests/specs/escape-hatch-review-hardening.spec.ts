/**
 * Escape-hatch regressions from the review of the hardening stack: option
 * values that are only false at first sight (`false || true`), values on the
 * next added line, `any` as a value rather than a type, JSX text, and lexer
 * state across a gap in the added lines. Modifier and type tokens are spelled
 * split so the repo's own scans never trip on this file.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { EscapeHatchOptions } from '../../src/domain/escape-hatch.js';
import type { ParsedDiff } from '../../src/domain/diff-parser.js';
import { toPosixPath } from '../../src/domain/types.js';

const ALL: EscapeHatchOptions = { languages: 'auto', rules: ['type_bypass', 'lint_bypass', 'test_skip'] };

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
const scanAt = (path: string, added: readonly (readonly [number, string])[]) =>
  detectEscapeHatches(diffAt(path, added), ALL).map((v) => [v.line, v.message] as const);
const scan = (path: string, ...lines: string[]) => scanAt(path, lines.map((l, i) => [i + 1, l] as const));

const SKIP = 'sk' + 'ip';
const ONLY = 'on' + 'ly';
const ANY = 'an' + 'y';
const OPTION = `\`{ ${SKIP}: true } / { ${ONLY}: true } test option\``;

describe('options object: only a value that is exactly `false` is "not skipped"', () => {
  it('`false || true` and other expressions starting with false are active modifiers', () => {
    for (const value of ['false || true', 'false ? 0 : 1', 'false\n|| flaky', '(false) || true']) {
      const lines = `test('x', { ${SKIP}: ${value} }, () => {});`.split('\n');
      expect(scan('a.test.ts', ...lines), value).toHaveLength(1);
    }
    expect(scan('a.test.ts', `it('x', { ${ONLY}: false || true }, () => {});`)).toHaveLength(1);
  });

  it('a lone `false` before `,` or `}` stays clean', () => {
    expect(scan('a.test.ts', `test('x', { ${SKIP}: false }, () => {});`)).toEqual([]);
    expect(scan('a.test.ts', `test('x', { ${SKIP}: false, timeout: 5 }, () => {});`)).toEqual([]);
    expect(scan('a.test.ts', `test('x', { ${SKIP}: false /* off */ }, () => {});`)).toEqual([]);
  });

  it('PBT: `false <op> <expr>` is always reported, `false` alone never', () => {
    const op = fc.constantFrom('||', '??', '&&', '?', '|', '+');
    const rhs = fc.constantFrom('true', 'flaky', '1', "'x'", 'cond()');
    fc.assert(
      fc.property(op, rhs, fc.constantFrom(' ', '  ', '\t'), (o, r, ws) => {
        const tail = o === '?' ? `${r} : 0` : r;
        expect(scan('a.test.ts', `test('x', {${ws}${SKIP}:${ws}false ${o} ${tail} }, () => {});`)).toHaveLength(1);
        expect(scan('a.test.ts', `test('x', {${ws}${SKIP}:${ws}false${ws}}, () => {});`)).toEqual([]);
      }),
    );
  });
});

describe('options object: the value on a later added line decides', () => {
  it('`skip:` with `false` on the next added line is no hit', () => {
    expect(scan('a.test.ts', "test('x', {", `  ${SKIP}: // keep enabled`, '    false,', '}, () => {});')).toEqual([]);
    expect(scan('a.test.ts', "test('x', {", `  ${SKIP}:`, '', '    false', '}, () => {});')).toEqual([]);
  });

  it('`skip:` with a truthy value on the next added line is reported on the key line', () => {
    expect(scan('a.test.ts', "test('x', {", `  ${SKIP}:`, '    true,', '}, () => {});')).toEqual([
      [2, `Escape hatch ${OPTION} added in a.test.ts`],
    ]);
    expect(scan('a.test.ts', "test('x', {", `  ${SKIP}: // why`, '    false || true,', '}, () => {});')).toEqual([
      [2, `Escape hatch ${OPTION} added in a.test.ts`],
    ]);
  });

  it('a value the diff does not show is still reported (it cannot be verified)', () => {
    expect(scanAt('a.test.ts', [[1, "test('x', {"], [2, `  ${SKIP}:`], [4, '}, () => {});']])).toEqual([
      [2, `Escape hatch ${OPTION} added in a.test.ts`],
    ]);
  });
});

describe('`=> any` / `| any` / `& any`: only in a type position', () => {
  it('a value named `any` (called, member, index, tagged template) is not a type', () => {
    for (const line of [
      `const f = (xs: Item[]) => ${ANY}(isActive, xs);`,
      `const g = flags | ${ANY}(b);`,
      `const h = mask & ${ANY}.bits;`,
      `const k = () => ${ANY}\`tpl\`;`,
      `const m = () => ${ANY}[0];`,
      `const n = a | ${ANY}?.(b);`,
    ]) {
      expect(scan('a.ts', line), line).toEqual([]);
    }
  });

  it('function types and union / intersection members stay detected', () => {
    for (const line of [
      `type F = () => ${ANY};`,
      `type T = U & ${ANY};`,
      `type V = A | ${ANY};`,
      `let f: (x: number) => ${ANY}[];`,
      `function p(x: A | ${ANY}) {}`,
      `type W = () => ${ANY} | null;`,
    ]) {
      expect(scan('a.ts', line).length, line).toBeGreaterThan(0);
    }
  });
});

describe('JSX text is not code; expression containers are', () => {
  it('modifier and cast text between tags is not reported', () => {
    for (const path of ['a.tsx', 'a.jsx']) {
      expect(scan(path, `const v = <p>use test.${SKIP}() here</p>;`), path).toEqual([]);
      expect(scan(path, `const v = <p>it.${ONLY}(x) is banned</p>;`), path).toEqual([]);
    }
    expect(scan('a.tsx', `const v = <p>never write x as ${ANY} here</p>;`)).toEqual([]);
  });

  it('a `{…}` container inside JSX text is still scanned', () => {
    expect(scan('a.tsx', `const w = <p>{test.${SKIP}()}</p>;`)).toHaveLength(1);
    expect(scan('a.tsx', `const w = <p>text {x as ${ANY}} more</p>;`)).toHaveLength(1);
    expect(scan('a.jsx', `const w = <p>text {test.${SKIP}()}</p>;`)).toHaveLength(1);
  });

  it('quotes and `//` in tag text neither open a string nor comment out a container', () => {
    expect(scan('a.tsx', `const v = <p>don't {x as ${ANY}}</p>;`)).toHaveLength(1);
    expect(scan('a.tsx', `const v = <a href="u">http://x {test.${SKIP}()}</a>;`)).toHaveLength(1);
    expect(scan('a.tsx', `const v = <p>"quoted" {x as ${ANY}}</p>;`)).toHaveLength(1);
  });

  it('the same text in a .ts file is code', () => {
    expect(scan('a.ts', `const v = f(x) < p > test.${SKIP}();`)).toHaveLength(1);
  });
});

describe('lexer state does not carry over a gap in the added lines', () => {
  it('a `/` after an unseen line is not trusted to open a regex that hides a cast', () => {
    expect(scanAt('a.ts', [[1, 'const ratio ='], [3, `/ d as ${ANY}; // note`]])).toEqual([
      [3, `Escape hatch \`as ${ANY}\` added in a.ts`],
    ]);
  });

  it('an open template or block comment before the gap does not mask the next hunk', () => {
    expect(scanAt('a.ts', [[1, 'const s = `open'], [5, `const y = x as ${ANY};`]])).toHaveLength(1);
    expect(scanAt('a.ts', [[1, '/* open'], [5, `const y = x as ${ANY};`]])).toHaveLength(1);
  });
});
