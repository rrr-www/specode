/**
 * Live test counting: the shared TS lexer decides regex vs division, and an
 * options object disables a test in any argument position after the title
 * (second argument, third argument, or on the call chained after `.each(…)`).
 * Modifier tokens are spelled split so the repo's own scans never trip here.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { countLiveTests } from '../../src/domain/test-count.js';

const SKIP = 'sk' + 'ip';
const count = (...lines: string[]): number => countLiveTests(lines.join('\n'), 'typescript');

describe('countLiveTests: division is not a regex literal', () => {
  const sameLine = [
    "const r = i++ / 2; it('a', () => {}); const q = 1 / 2;",
    "const r = i-- / 2; it('a', () => {}); const q = 1 / 2;",
    "const r = x! / 2; it('a', () => {}); const q = 1 / 2;",
    "const r = { v: 1 }.v / 2; it('a', () => {}); const q = 1 / 2;",
    "const r = a / b; it('a', () => {}); const q = c / d;",
    "const r = f() / 2; it('a', () => {}); const q = g() / 2;",
  ];
  for (const line of sameLine) {
    it(`counts the test on: ${line}`, () => {
      expect(count(line)).toBe(1);
    });
  }
  it('counts tests between divisions that end and start lines', () => {
    expect(count('function half(o) { return o.v }', "/ 2; it('a', () => {}); it('b', () => {}); const z = 4 / 2;")).toBe(2);
  });
  it('still hides test-like text inside real regex literals, strings and comments', () => {
    expect(count("const re = /it('a', () => {})/; it('b', () => {});")).toBe(1);
    expect(count("const s = \"it('a', () => {})\"; // it('c', () => {})", "it('b', () => {});")).toBe(1);
    expect(count("/* it('a', () => {}); */ it('b', () => {});")).toBe(1);
    expect(count("const t = `it('a', () => {})`; it('b', () => {});")).toBe(1);
  });
  it('counts tests inside template interpolations', () => {
    expect(count("const t = `${it('a', () => {})}`;")).toBe(1);
  });
  it('PBT: appending a division line never changes the count', () => {
    const tail = fc.constantFrom('const q = a / b / c;', 'x = i++ / 2 / 3;', 'y = n! / 2 + 4 / 2;', 'z = (a) / 2 / 1;');
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 5 }), tail, (n, t) => {
        const tests = Array.from({ length: n }, (_, i) => `it('t${i}', () => {});`);
        return count(t, ...tests, t) === n && count(`${t} ${tests.join(' ')} ${t}`) === n;
      }),
    );
  });
});

describe('countLiveTests: options object in any argument position', () => {
  it('does not count a test skipped through a third-argument options object', () => {
    expect(count(`it('a', () => {}, { ${SKIP}: true });`, "it('b', () => {});")).toBe(1);
    expect(count(`test('a', async () => { await run(); }, { timeout: 5, ${SKIP}: 'flaky' });`)).toBe(0);
    expect(count("it('a', () => {}, { todo: true });")).toBe(0);
    expect(count("it('a', () => {", '  expect(1).toBe(1);', `}, { ${SKIP}: true });`)).toBe(0);
  });
  it('does not count a table test skipped on the chained call', () => {
    expect(count(`it.each([1, 2])('n %i', { ${SKIP}: true }, (n) => {});`)).toBe(0);
    expect(count(`test.each([[1, 2]])('n', (a, b) => {}, { ${SKIP}: true });`)).toBe(0);
    expect(count("it.each([1, 2])('n %i', (n) => {});")).toBe(1);
  });
  it('does not count tests inside a suite skipped through a trailing or chained options object', () => {
    expect(count("describe('s', () => {", "  it('a', () => {});", `}, { ${SKIP}: true });`, "it('b', () => {});")).toBe(1);
    expect(
      count(`describe.each([1])('s %i', { ${SKIP}: true }, () => {`, "  it('a', () => {});", '});', "it('b', () => {});"),
    ).toBe(1);
    expect(count(`describe.${SKIP}.each([1])('s %i', () => {`, "  it('a', () => {});", '});', "it('b', () => {});")).toBe(1);
  });
  it('keeps counting when the option is false or absent', () => {
    expect(count(`it('a', () => {}, { ${SKIP}: false });`)).toBe(1);
    expect(count("it('a', () => {}, { timeout: 100 });")).toBe(1);
    expect(count(`it.each([1])('n', { ${SKIP}: false }, () => {});`)).toBe(1);
  });
  it('keeps counting tests that use such an object as ordinary data', () => {
    expect(count(`it('a', () => { run(x, { ${SKIP}: true }); });`)).toBe(1);
    expect(count(`it('a', () => ({ ${SKIP}: true }));`)).toBe(1);
    expect(count(`it('a', () => { const o = { ${SKIP}: true }; expect(f(1, o)).toBe(2); });`)).toBe(1);
    expect(count(`it.each([{ ${SKIP}: true, n: 1 }])('n', (c) => {});`)).toBe(1);
    expect(count(`it('a', () => {}, [{ ${SKIP}: true }]);`)).toBe(1);
    expect(count(`it(\`t \${v}\`, () => { run(1, { ${SKIP}: true }); });`)).toBe(1);
    expect(count(`run(a, { ${SKIP}: true });`, "it('a', () => {});")).toBe(1);
  });
  it('handles a template title with an interpolation', () => {
    expect(count(`it(\`t \${v}\`, { ${SKIP}: true }, () => {});`)).toBe(0);
  });
});
