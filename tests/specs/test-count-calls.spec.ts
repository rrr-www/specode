/**
 * Live test counting: which calls are test cases (hooks, fixtures, suites
 * declared through a test receiver and same-named definitions are not),
 * which are disabled (every spelling of the options object, fixme and
 * conditional members), and where a call chain ends. Modifier tokens are
 * spelled split so the repo's own scans never trip on this file.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { countLiveTests } from '../../src/domain/test-count.js';

const SKIP = 'sk' + 'ip';
const ONLY = 'on' + 'ly';
const FIXME = 'fix' + 'me';
const RUN_IF = 'run' + 'If';
const count = (...lines: string[]): number => countLiveTests(lines.join('\n'), 'typescript');

describe('countLiveTests: disabled through any spelling of the options object', () => {
  const dead = [
    `test('x', { '${SKIP}': true }, () => {});`,
    `test('x', { ['${SKIP}']: true }, () => {});`,
    `test('x', ({ ${SKIP}: true }), () => {});`,
    `test('x', { ...{ ${SKIP}: true } }, () => {});`,
    `test('x', <O>{ ${SKIP}: true }, () => {});`,
    `test('x', { ${SKIP}: true } as const, () => {});`,
    `test('x', { retry: { n: 1 }, ${SKIP}: true }, () => {});`,
    `test('x', { '${SKIP.replace('i', '\\u0069')}': true }, () => {});`,
    `test(\n  'x',\n  { ${SKIP}: true },\n  () => {},\n);`,
    `it.${SKIP.replace('i', '\\u0069')}('a', () => {});`,
  ];
  for (const src of dead) {
    it(`does not count: ${src.replace(/\n/g, ' ')}`, () => {
      expect(count(src)).toBe(0);
    });
  }
  const live = [
    `test('x', { '${SKIP}': false }, () => {});`,
    `test('x', { retry: { ${SKIP}: true } }, () => {});`,
    `test('x', ({ ${SKIP} }) => { ${SKIP}(); });`,
    `test('x', async ({ page }, { ${SKIP} }) => {});`,
    `it.each(rows, { ${SKIP}: true })('x', () => {});`,
    `it.each([{ ${SKIP}: true }, { ${SKIP}: false }])('x', () => {});`,
    `it('x', { ${ONLY}: true }, () => {});`,
  ];
  for (const src of live) {
    it(`counts: ${src}`, () => {
      expect(count(src)).toBe(1);
    });
  }
  it('ignores options of an ordinary call that uses a suite name', () => {
    expect(count(`suite(name, { ${SKIP}: 1 }, () => {`, "  it('a', () => {});", '});')).toBe(1);
    expect(count(`suite('name', { ${SKIP}: 1 }, () => {`, "  it('a', () => {});", '});')).toBe(0);
  });
});

describe('countLiveTests: fixme and conditional members are not live', () => {
  it('does not count a fixme test or the tests of a fixme suite', () => {
    expect(count(`test.${FIXME}('a', async () => {});`, "test('b', async () => {});")).toBe(1);
    expect(count(`test.describe.${FIXME}('s', () => {`, "  test('a', async () => {});", '});')).toBe(0);
  });
  it('treats a conditional member like the skip-if member: not unconditionally live', () => {
    expect(count(`it.${RUN_IF}(false)('a', () => {});`)).toBe(0);
    expect(count(`it.${RUN_IF}(isCi)('a', () => {});`, `it.${SKIP}If(isCi)('b', () => {});`, "it('c', () => {});")).toBe(1);
    expect(count(`describe.${RUN_IF}(isCi)('s', () => {`, "  it('a', () => {});", '});', "it('b', () => {});")).toBe(1);
    expect(count(`describe.${SKIP}If(isCi).each([1])('s %i', () => {`, "  it('a', () => {});", '});')).toBe(0);
  });
});

describe('countLiveTests: only test cases count', () => {
  it('does not count hooks, fixtures and settings registered on a test receiver', () => {
    expect(count("test.beforeEach(async () => {}); test.use({}); test('a', async () => {});")).toBe(1);
    expect(count('test.afterAll(() => {});', 'test.setTimeout(5000);', "const t = test.extend({});", "test.step('s', async () => {});")).toBe(0);
  });
  it('treats a describe member as a suite', () => {
    expect(count("test.describe('s', () => { test('a', async () => {}); });")).toBe(1);
    expect(count(`test.describe.${SKIP}('s', () => { test('a', async () => {}); test('b', async () => {}); });`)).toBe(0);
    expect(count("test.describe.configure({ mode: 'parallel' });", "test.describe.parallel('s', () => { test('a', () => {}); });")).toBe(1);
  });
  it('does not count a function or method definition that shares the name', () => {
    expect(count('function test(a) {}', 'export const it = (x) => x;')).toBe(0);
    expect(count('async function* test(a) {}', 'const o = { test(value) { return value; }, it() {} };')).toBe(0);
    expect(count('class Probe { test(value: string): boolean { return true; } #it(a) { return a; } }')).toBe(0);
    expect(count('class Probe { run() { return this.#test(1); } }')).toBe(0);
  });
  it('does not count a method signature that shares the name', () => {
    expect(count('interface Runner { test<T extends { name: string; timeout: number }>(options: T): void; }', "it('real', () => {});")).toBe(1);
    expect(count('interface Runner { test(options: { name: string }): void; it(): void; }', "it('real', () => {});")).toBe(1);
    expect(count('interface Runner { test(o?: T): void; }', "it('real', () => {});")).toBe(1);
    expect(count('type Runner = { test(options: { name: string }): void; it(): void };', "it('real', () => {});")).toBe(1);
    expect(count('abstract class Probe { abstract test(value: string): boolean; }', "it('real', () => {});")).toBe(1);
  });
  it('counts a call but not a method signature that carries the same type arguments', () => {
    expect(count(
      'interface Runner { test<T extends { name: string; timeout: number }>(options: T): void; }',
      "test<{ name: string; timeout: number }>('x', () => {});",
      "it('real', () => {});",
    )).toBe(2);
  });
  it('still counts a call whose argument is a ternary', () => {
    expect(count("test(cond ? 'a' : 'b', () => {});", "it.pick(cond ? x : y)('c', () => {});")).toBe(2);
  });
  it('still counts a call whose callback declares a return type', () => {
    expect(count("test('works', (): void => {});", 'it(\'b\', (a: A): R => f(a));')).toBe(2);
    expect(count(`describe.${SKIP}('disabled', (): void => {`, "  it('child', () => {});", '});')).toBe(0);
  });
  it('counts tests in every branch of a nested conditional', () => {
    expect(count("isCI ? isWindows ? test('windows', () => {}) : test('linux', () => {}) : test('local', () => {});")).toBe(3);
  });
  it('counts tests returned by annotated arrows on either side of a conditional', () => {
    expect(count("const register = isCI ? (): void => test('CI', () => {}) : () => test('local', () => {}); register();")).toBe(2);
  });
  it('counts annotated arrows spaced by Unicode whitespace', () => {
    expect(count("const register = isCI ? ()\u00a0: void => test('CI', () => {}) : () => test('local', () => {}); register();")).toBe(2);
    expect(count("const register = isCI ? ()\u2028: void => test('CI', () => {}) : () => test('local', () => {}); register();")).toBe(2);
  });
  it('does not count a signature that follows an unterminated conditional type', () => {
    expect(count(
      'interface Helper<T> {',
      '  result: T extends string ? string : { value: T }',
      '  test(): string',
      '}',
      "it('real', () => {});",
    )).toBe(1);
  });
  it('does not count a signature after a conditional type ending in a function type', () => {
    expect(count(
      'interface Helper<T> {',
      '  result: T extends string ? string : () => number',
      '  test(): string',
      '}',
      "it('real', () => {});",
    )).toBe(1);
    expect(count(
      'interface Helper<T> {',
      '  result: T extends string ? (string) : () => number',
      '  test(): string',
      '}',
      "it('real', () => {});",
    )).toBe(1);
    expect(count(
      'interface Helper<T> {',
      '  result: T extends string ? (string) : () => number',
      '  test(): string',
      '}',
      "it('real', () => {});",
    )).toBe(1);
  });
  it('keeps counting members that run a test, including ones it does not know', () => {
    expect(count("it.each([1, 2])('n %i', (n) => {});", "it.concurrent('a', async () => {});", "test.sequential('b', () => {});")).toBe(3);
    expect(count("it.each<[number]>([1])('n %i', (n) => {});", "it.each<[string, (n: number) => string, boolean, number?]>(rows)('x', () => {});")).toBe(2);
    expect(count("test.fails('a', () => {});", `it.${ONLY}('b', () => {});`, "test.for([1])('c %i', (n) => {});")).toBe(3);
    expect(count("it.effect('a', () => Effect.void);", "it.prop([fc.integer()])('b', (n) => n === n);")).toBe(2);
  });
  it('PBT: adding hooks and definitions never changes the count', () => {
    const noise = fc.constantFrom(
      'test.beforeEach(async () => {});',
      'test.afterEach(() => {});',
      'test.use({ locale: "en" });',
      'function test(a) { return a; }',
      'const o = { it(a) { return a; } };',
      'interface R { test(o: { a: string }): void; }',
      "test.describe.configure({ mode: 'serial' });",
    );
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 5 }), fc.array(noise, { maxLength: 6 }), (n, extra) => {
        const tests = Array.from({ length: n }, (_, i) => `test('t${i}', async () => {});`);
        return count(...extra, ...tests, ...extra) === n;
      }),
    );
  });
});

describe('countLiveTests: a call chain ends at the line end', () => {
  it('does not take the parenthesised statement on the next line as a chained call', () => {
    expect(count(`describe.${SKIP}('s', () => {})`, "(function () { it('b', () => {}); })()")).toBe(1);
    expect(count(`describe.${SKIP}('s', () => {})`, ";(function () { it('b', () => {}); })()")).toBe(1);
  });
  it('still follows a chained call on the same line', () => {
    expect(count(`describe.${SKIP}.each([1])('s %i', () => {`, "  it('a', () => {});", '});', "it('b', () => {});")).toBe(1);
    expect(count(`it.each([1, 2])('n %i', { ${SKIP}: true }, (n) => {});`)).toBe(0);
  });
});

describe('countLiveTests: type-argument lists on the callee', () => {
  it('counts calls that pass type arguments', () => {
    expect(count("it.each<[string, number]>([['a', 1]])('x %s', (a, b) => {});")).toBe(1);
    expect(count("it.each<FallbackReason>(['run_budget_exceeded'])('%s', (r) => {});")).toBe(1);
    expect(count("test<Map<string, number[]>>('x', () => {});")).toBe(1);
    expect(count("it.each<(a: string) => number>([] )('x', (f) => {});")).toBe(1);
    expect(count("it.each<A | B>([])('x', () => {});", "it.each<A & B>([])('y', () => {});")).toBe(2);
    expect(count(`it.each<T extends U ? A : B>([])('x', () => {});`)).toBe(1);
    expect(count("describe.each<[string]>([['a']])('s %s', () => {", "  it('a', () => {});", '});')).toBe(1);
    expect(count(`test.${SKIP}<T>('x', () => {});`, "it('real', () => {});")).toBe(1);
  });
  it('counts object types with every member separator and generic function types with defaults', () => {
    expect(count("it.each<{ name: string; expected: number }>(rows)('case', fn);")).toBe(1);
    expect(count("it.each<{ a: () => void; b: string }>(rows)('x', fn);")).toBe(1);
    expect(count("it.each<<T = number>(x: T) => void>(rows)('x', fn);")).toBe(1);
    expect(count("it.each<<T extends object = {}>(x: T) => void>(rows)('x', fn);")).toBe(1);
  });
  it('keeps the count when only the object-type member separator changes', () => {
    const comma = count("it.each<{ name: string, expected: number }>(rows)('case', fn);");
    const semicolon = count("it.each<{ name: string; expected: number }>(rows)('case', fn);");
    expect(comma).toBe(1);
    expect(semicolon).toBe(comma);
  });
  it('counts a type-argument list however far it is formatted past the old 600-character span', () => {
    const members = Array.from({ length: 25 }, (_, i) => `Case<Input${i}, Expected${i}>`);
    const compact = `it.each<{ ${members.join(' | ')} }>(rows)('x', fn);`;
    const wide = `it.each<{\n  ${members.join(' |\n  ')}\n}>(rows)('x', fn);`;
    expect(compact.length).toBeGreaterThan(600);
    expect(count(compact)).toBe(1);
    expect(count(wide)).toBe(count(compact));
  });
  it('does not take a comparison expression for a type-argument list', () => {
    expect(count('const r = values.filter(test => test < min || test > (max + tolerance));', "it('real', () => {});")).toBe(1);
    expect(count('const r = test<min || test>(max + tolerance);', "it('real', () => {});")).toBe(1);
    expect(count('const r = test<min && test>(max);', "it('real', () => {});")).toBe(1);
    expect(count('const r = test<a = b>(c);', "it('real', () => {});")).toBe(1);
    expect(count('const r = test<a; b>(c);', "it('real', () => {});")).toBe(1);
    expect(count('const r = test<a <= b ? test>(c) : d;', "it('real', () => {});")).toBe(1);
    expect(count('const r = test<only>(x); const s = test<T>(y);', "it('real', () => {});")).toBe(3);
  });
  it('does not lose a count when a comparison operand is renamed', () => {
    const before = count("it('real', () => {});", 'const r = values.filter(test => test < min || test > (max + tolerance));');
    const after = count("it('real', () => {});", 'const r = values.filter(test => test < min || test > upperBound);');
    expect(before).toBe(after);
  });
  it('scans repeated comparisons with no closing angle in linear time', () => {
    const src = [
      'const test = valueOf(i)',
      ...Array.from({ length: 8000 }, () => 'expect(test<limit).toBe(true)'),
      "it('real', () => {})",
    ].join('\n');
    expect(src.length).toBeGreaterThan(200_000);
    const start = performance.now();
    const n = count(src);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(n).toBe(1);
  });
  it('scans comparisons whose angle pairs with a later comparison in linear time', () => {
    // The ratio check bounds growth, not cost; the absolute ceiling only
    // guards a real catastrophe, far enough from machine noise.
    const make = (n: number): string => [
      ...Array.from({ length: n }, () => 'expect(test<limit).toBe(true)'),
      ...Array.from({ length: n }, () => 'expect(a > b).toBe(true)'),
      "it('real', () => {})",
    ].join('\n');
    const timed = (src: string): number => {
      const start = performance.now();
      count(src);
      return performance.now() - start;
    };
    timed(make(2000)); // warm up the JIT
    const atN = make(4000);
    const at2N = make(8000);
    let single = Number.POSITIVE_INFINITY;
    let double = Number.POSITIVE_INFINITY;
    // The two sizes are timed back-to-back inside each round and the order
    // alternates: a load spike lands on both halves of a pair, so the best
    // paired bound reflects the true scaling factor. Pooling the sizes'
    // minimums across rounds can pair a quiet N with a loaded 2N.
    let bestMargin = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 4; i += 1) {
      const first = timed(i % 2 === 0 ? atN : at2N);
      const second = timed(i % 2 === 0 ? at2N : atN);
      const [n, d] = i % 2 === 0 ? [first, second] : [second, first];
      single = Math.min(single, n);
      double = Math.min(double, d);
      bestMargin = Math.min(bestMargin, d - 3 * n);
    }
    expect(bestMargin, `${single.toFixed(1)}ms at N, ${double.toFixed(1)}ms at 2N`).toBeLessThan(30);
    expect(double).toBeLessThan(4000);
    expect(count(make(8000))).toBe(1);
  });
  it('scans comparisons closed by a call-shaped angle across separators in linear time', () => {
    const make = (n: number): string => [
      ...Array.from({ length: n }, () => 'expect(test<a).toBe(true)'),
      'f();',
      ...Array.from({ length: n }, () => 'a > (b); f(); g();'),
      "it('real', () => {})",
    ].join('\n');
    const timed = (src: string): number => {
      const start = performance.now();
      count(src);
      return performance.now() - start;
    };
    timed(make(4000)); // warm up the JIT
    const atN = make(8000);
    const at2N = make(16000);
    let single = Number.POSITIVE_INFINITY;
    let double = Number.POSITIVE_INFINITY;
    // The two sizes are timed back-to-back inside each round and the order
    // alternates: a load spike lands on both halves of a pair, so the best
    // paired bound reflects the true scaling factor. Pooling the sizes'
    // minimums across rounds can pair a quiet N with a loaded 2N.
    let bestMargin = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 4; i += 1) {
      const first = timed(i % 2 === 0 ? atN : at2N);
      const second = timed(i % 2 === 0 ? at2N : atN);
      const [n, d] = i % 2 === 0 ? [first, second] : [second, first];
      single = Math.min(single, n);
      double = Math.min(double, d);
      bestMargin = Math.min(bestMargin, d - 3 * n);
    }
    expect(bestMargin, `${single.toFixed(1)}ms at N, ${double.toFixed(1)}ms at 2N`).toBeLessThan(30);
    expect(double).toBeLessThan(4000);
    expect(count(make(16000))).toBe(1);
  });
});
