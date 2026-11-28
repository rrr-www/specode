/**
 * A test re-enabled on the last property of an options object: the line
 * closing the object is unchanged (not in the diff), so the visible text ends
 * right after `false`. Modifier tokens are spelled split so the repo's own
 * scans never trip on this file.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { ParsedDiff } from '../../src/domain/diff-parser.js';
import { toPosixPath } from '../../src/domain/types.js';

const SKIP = 'sk' + 'ip';
const ONLY = 'on' + 'ly';

function diffAt(added: readonly (readonly [number, string])[]): ParsedDiff {
  return {
    files: [
      {
        path: toPosixPath('tests/a.spec.ts'),
        status: 'modified',
        addedLines: added.map(([lineNumber, content]) => ({ lineNumber, content })),
        removedLineCount: 1,
        isBinary: false,
        hunkCount: 1,
      },
    ],
  };
}
const hatches = (added: readonly (readonly [number, string])[]) =>
  detectEscapeHatches(diffAt(added), { languages: 'auto', rules: ['test_skip'] }).map((v) => v.line);

describe('P20-2: a test re-enabled on the last options property', () => {
  it('`skip: false` with the unchanged `}, fn);` on the next line is not reported', () => {
    expect(hatches([[5, `it('x', { ${SKIP}: false`]])).toEqual([]);
    expect(hatches([[5, `  ${SKIP}: false`]])).toEqual([]);
    expect(hatches([[5, `  ${ONLY}:`], [6, '    false  ']])).toEqual([]);
  });

  it('an active value or no visible value at the end of the added text is still reported', () => {
    expect(hatches([[5, `it('x', { ${SKIP}: true`]])).toEqual([5]);
    expect(hatches([[5, `it('x', { ${SKIP}:`]])).toEqual([5]);
    expect(hatches([[5, `it('x', { ${SKIP}: false ||`]])).toEqual([5]);
    expect(hatches([[5, `it('x', { ${SKIP}: falsey`]])).toEqual([5]);
    expect(hatches([[5, `it('x', { ${SKIP}: false || true`]])).toEqual([5]);
  });

  it('PBT: only a literal `false` ending the visible value disables the option', () => {
    const value = fc.constantFrom('false', 'true', "'why'", 'cond', 'false || x', '!false', 'false ? 1 : 0', '');
    const tail = fc.constantFrom('', ' }, fn);', ', timeout: 5 }, fn);', ' }');
    fc.assert(
      fc.property(value, tail, (v, t) => {
        const found = hatches([[3, `it('x', { ${SKIP}: ${v}${t}`]]);
        expect(found).toEqual(v === 'false' ? [] : [3]);
      }),
    );
  });
});
