/**
 * Escape-hatch detection of the options-object test modifiers in every
 * argument position after the title: second argument, third argument, and
 * the call chained after `.each(…)`. Modifier tokens are spelled split so the
 * repo's own scans never trip on this file.
 */
import { describe, expect, it } from 'vitest';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { EscapeHatchOptions } from '../../src/domain/escape-hatch.js';
import type { ParsedDiff } from '../../src/domain/diff-parser.js';
import { toPosixPath } from '../../src/domain/types.js';

const ALL: EscapeHatchOptions = { languages: 'auto', rules: ['type_bypass', 'lint_bypass', 'test_skip'] };

function diffAt(added: readonly (readonly [number, string])[]): ParsedDiff {
  return {
    files: [
      {
        path: toPosixPath('tests/a.spec.ts'),
        status: 'modified',
        addedLines: added.map(([lineNumber, content]) => ({ lineNumber, content })),
        removedLineCount: 0,
        isBinary: false,
        hunkCount: 1,
      },
    ],
  };
}
const scan = (...lines: string[]) => detectEscapeHatches(diffAt(lines.map((l, i) => [i + 1, l] as const)), ALL);

const SKIP = 'sk' + 'ip';
const ONLY = 'on' + 'ly';

describe('options-object modifiers: third argument and chained calls', () => {
  const flagged = [
    `it('x', () => {}, { ${SKIP}: true });`,
    `test('x', async () => { await run(); }, { timeout: 5, ${SKIP}: 'flaky' });`,
    `describe('x', () => {}, { ${ONLY}: true });`,
    `it('x', () => {}, { todo: true });`,
    `it('x', () => {}, { ${SKIP} });`,
    `it('x', function () { return f(1, 2); }, { ${SKIP}: cond });`,
    `it.each([1, 2])('n %i', { ${SKIP}: true }, (n) => {});`,
    `test.each([[1, 2], [3, 4]])('n', (a, b) => {}, { ${SKIP}: true });`,
    `describe.each(cases)('s', { ${ONLY}: true }, () => {});`,
    `it.concurrent.each([1])('n', { ${SKIP}: true }, () => {});`,
    `it.each\`a | b\`('n', { ${SKIP}: true }, () => {});`,
    `it(\`t \${v}\`, { ${SKIP}: true }, () => {});`,
    `it('x', { ${SKIP}: true }, () => {});`,
  ];
  for (const line of flagged) {
    it(`detects: ${line}`, () => {
      expect(scan(line)).toHaveLength(1);
    });
  }

  it('detects a trailing options object when the call head is on an earlier added line', () => {
    const v = scan("it('x', () => {", `}, { ${SKIP}: true });`);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(2);
  });

  it('detects a trailing options object whose call head is not in the diff', () => {
    const d = diffAt([[40, `}, { ${SKIP}: true });`]]);
    expect(detectEscapeHatches(d, ALL)).toHaveLength(1);
    expect(detectEscapeHatches(diffAt([[40, `}, { timeout: 9, ${ONLY}: true });`]]), ALL)).toHaveLength(1);
    expect(detectEscapeHatches(diffAt([[40, `}, { ${SKIP}: 'flaky on CI' });`]]), ALL)).toHaveLength(1);
  });

  it('detects the chained call split after the table', () => {
    expect(scan('it.each([1, 2])(', `  'n %i', { ${SKIP}: true }, (n) => {});`).length).toBeGreaterThanOrEqual(1);
  });

  const clean = [
    `it('x', () => {}, { ${SKIP}: false });`,
    `it.each([1])('n', { ${SKIP}: false }, () => {});`,
    "it('x', () => {}, { timeout: 100, retry: 2 });",
    // Ordinary data inside a test body, a helper call, or a table.
    `it('x', () => { run(x, { ${SKIP}: true }); });`,
    `it('x', () => ({ ${SKIP}: true }));`,
    `it('x', () => { const o = { ${SKIP}: true }; expect(f(1, o)).toBe(2); });`,
    `it('x', () => { expect(parse(src, { ${ONLY}: true })).toEqual([1, { ${SKIP}: true }]); });`,
    `it.each([{ ${SKIP}: true, n: 1 }, { ${SKIP}: true, n: 2 }])('n', (c) => {});`,
    `it('x', () => {}, [{ ${SKIP}: true }]);`,
    `run(a, { ${SKIP}: true });`,
    `const page = await db.find(filter, { ${SKIP}: 10, limit: 5 });`,
    `const list = [{ a: 1 }, { ${SKIP}: true }];`,
    `fit.each(rows)(name, { ${SKIP}: false }, fn);`,
  ];
  for (const line of clean) {
    it(`does not flag: ${line}`, () => {
      const hits = scan(line).filter((v) => v.message.includes('test option'));
      expect(hits).toHaveLength(0);
    });
  }

  it('does not flag pagination-style options when the call head is not in the diff', () => {
    expect(detectEscapeHatches(diffAt([[40, `}, { ${SKIP}: 10, limit: 5 });`]]), ALL)).toHaveLength(0);
    expect(detectEscapeHatches(diffAt([[40, `}, { ${SKIP}: offset });`]]), ALL)).toHaveLength(0);
    expect(detectEscapeHatches(diffAt([[40, `  { a: 1 }, { ${SKIP}: true },`]]), ALL)).toHaveLength(0);
    expect(detectEscapeHatches(diffAt([[40, `  a, { ${SKIP}: true }];`]]), ALL)).toHaveLength(0);
  });
});
