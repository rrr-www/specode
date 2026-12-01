/**
 * Type-bypass signatures that depend on context: the remaining equivalents of
 * the double cast, `any` in type-parameter defaults and type predicates,
 * `any` used as an ordinary variable (never a hatch), hatches split over
 * lines padded with whitespace, and the scan cost on very long lines. Every
 * escape-hatch token is assembled from parts so the repo's own scans never
 * trip on this file.
 */
import { describe, expect, it } from 'vitest';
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
const scan = (...lines: string[]) => detectEscapeHatches(diffAt('src/a.ts', lines.map((l, i) => [i + 1, l] as const)), ALL);

const ANY = 'an' + 'y';
const UNK = 'unk' + 'nown';
const SKIP = 'sk' + 'ip';

describe('double cast: remaining equivalent forms', () => {
  const flagged = [
    `export default (config as ${UNK}) as Config;`,
    `if (n > (x as ${UNK}) as number) {}`,
    `const f = () => (x as ${UNK}) as Foo;`,
    `const ok = a instanceof ((x as ${UNK}) as Ctor);`,
    `const v = <Foo>(x as ${UNK});`,
    `return <Foo>(value as ${UNK});`,
  ];
  for (const line of flagged) {
    it(`detects: ${line}`, () => {
      expect(scan(line)).toHaveLength(1);
    });
  }
  it('detects the cast written over three lines', () => {
    const v = scan('const y = x as', `  ${UNK}`, '  as Foo;');
    expect(v.map((x) => x.line)).toEqual([3]);
  });
  const clean = [
    // A single cast inside a generic call, or of a generic call's result.
    `const y = useMemo<Foo>(<${UNK}>x);`,
    `const y = useMemo<Foo>(x as ${UNK});`,
    `const z = parse<Foo>(x as ${UNK}) as Bar;`,
    `const y = parse(x as ${UNK}) as Foo;`,
    `const z = await load(x as ${UNK}) as Foo;`,
    `const q = new Map<string, ${UNK}>(e) as M;`,
    `const y = (v as Array<${UNK}>) as Foo[];`,
    `if (a > b) f(<${UNK}>x);`,
    `if (a > b) g(x as ${UNK});`,
  ];
  for (const line of clean) {
    it(`does not flag: ${line}`, () => {
      expect(scan(line)).toHaveLength(0);
    });
  }
});

describe(`${ANY}: type-parameter defaults and type predicates`, () => {
  const flagged = [
    `function f<T = ${ANY}[]>(x: T) {}`,
    `function f<T = ${ANY} | null>(x: T) {}`,
    `class A<K, V extends Foo<K> = ${ANY}> {}`,
    `function f<T extends { a: 1 } = ${ANY}>() {}`,
    `const f = <T = ${ANY}>(x: T) => x;`,
    `function f(x: ${UNK}): asserts x is ${ANY} {}`,
    `function g(this: Foo, x: string): x is ${ANY} { return true; }`,
  ];
  for (const line of flagged) {
    it(`detects: ${line}`, () => {
      expect(scan(line).length).toBeGreaterThanOrEqual(1);
    });
  }
  it('detects a default on its own line, with or without the list opener in the diff', () => {
    expect(scan('function f<', `  T = ${ANY},`, '>(x: T) {}').map((x) => x.line)).toEqual([2]);
    expect(detectEscapeHatches(diffAt('src/a.ts', [[9, `  T = ${ANY},`]]), ALL)).toHaveLength(1);
  });
});

describe(`${ANY} as an ordinary variable is not a hatch`, () => {
  const clean = [
    `const [${ANY}, all] = split(xs);`,
    `const [a = ${ANY}, b] = xs;`,
    `const z = cond ? ${ANY} : none;`,
    `const z = [...${ANY}];`,
    `run(...${ANY});`,
    `let a = ${ANY}, b = 2;`,
    `x = ${ANY};`,
    `if (a >= ${ANY}) {}`,
    `const v = xs[${ANY}];`,
    `return [${ANY}, all];`,
    `const ${ANY} = xs.some(Boolean);`,
    `if (${ANY}) run();`,
    `return ${ANY} ? 1 : 2;`,
    `function g(\n  a = ${ANY},\n  b = 1,\n) {}`,
    // Fixed regressions: member names and keys.
    `expect(fn).toHaveBeenCalledWith(expect.${ANY}(Number), [expect.${ANY}(String)]);`,
    `const r = await Promise.${ANY}([a, b]);`,
    `const s = z.object({ a: z.${ANY}(), b: z.array(z.${ANY}()) });`,
    `type K<T extends keyof ${ANY}> = Record<T, string>;`,
    `const o = { all: 1, ${ANY}: 2 }; f({ ${ANY}: true });`,
    `function g(${ANY}: number, all?: string) {}`,
  ];
  for (const line of clean) {
    it(`does not flag: ${line.replace(/\n/g, ' ')}`, () => {
      expect(scan(...line.split('\n'))).toHaveLength(0);
    });
  }
  const stillFlagged = [
    `let x: [${ANY}, string];`,
    `type T = [${ANY}];`,
    `type T = A | [${ANY}, B];`,
    `const m = new Map<string, [${ANY}]>();`,
    `function f(...a: [string, ...${ANY}[]]) {}`,
    `type C<T> = T extends string ? ${ANY} : never;`,
  ];
  for (const line of stillFlagged) {
    it(`still detects the type position: ${line}`, () => {
      expect(scan(line).length).toBeGreaterThanOrEqual(1);
    });
  }
  it('still detects type positions split over lines', () => {
    expect(scan('type T =', `  [${ANY}, string];`).map((x) => x.line)).toEqual([2]);
    expect(scan('type X<T> = T extends string', `  ? ${ANY}`, '  : never;').map((x) => x.line)).toEqual([3]);
    expect(detectEscapeHatches(diffAt('src/a.ts', [[7, `  ? ${ANY} : never;`]]), ALL)).toHaveLength(1);
  });
});

describe('line seam padded with whitespace', () => {
  it('joins when the first line ends in a long run of spaces', () => {
    const v = scan(`const y = x as${' '.repeat(130)}`, `${ANY};`);
    expect(v.map((x) => x.line)).toEqual([2]);
  });
  it('joins when the second line is indented far', () => {
    const v = scan('const y = x as', `${' '.repeat(130)}${ANY};`);
    expect(v.map((x) => x.line)).toEqual([2]);
  });
  it('joins with tabs and a very long first line', () => {
    const v = scan(`const y = [${'1, '.repeat(400)}] && x as\t\t`, `\t\t${ANY};`);
    expect(v.map((x) => x.line)).toEqual([2]);
  });
});

describe('scan cost stays linear on very long lines', () => {
  // Each input took 1 to 7 seconds at 16,000 repetitions before the scans were
  // bounded (quadratic). Wall-clock limits flake under coverage or a loaded CI
  // runner, so the property is checked by scaling instead: doubling the input
  // must not quadruple the time. Linear ≈ 2×; quadratic ≈ 4×.
  const N = 8000;
  const RATIO = 3;
  const SLACK_MS = 15;
  // N and 2N are timed alternately, and each keeps its best of ROUNDS. This
  // lowers the chance that runner load lands on 2N only (when all N runs came
  // first, a spike late in the test hit every 2N run); it does not rule it
  // out, since the two sizes are never timed at once and their bests may come
  // from different rounds.
  const ROUNDS = 5;
  const timeOnce = (path: string, line: string): number => {
    const t0 = performance.now();
    detectEscapeHatches(diffAt(path, [[1, line]]), ALL);
    return performance.now() - t0;
  };
  const scalesLinearly = (path: string, make: (n: number) => string): void => {
    timeOnce(path, make(N / 8)); // warm up the JIT
    const atN = make(N);
    const at2N = make(2 * N);
    let single = Number.POSITIVE_INFINITY;
    let double = Number.POSITIVE_INFINITY;
    // The two sizes are timed back-to-back inside each round and the order
    // alternates: a load spike lands on both halves of a pair, so the best
    // paired bound reflects the true scaling factor. Pooling the sizes'
    // minimums across rounds can pair a quiet N with a loaded 2N.
    let bestMargin = Number.POSITIVE_INFINITY;
    for (let i = 0; i < ROUNDS; i += 1) {
      const first = timeOnce(path, i % 2 === 0 ? atN : at2N);
      const second = timeOnce(path, i % 2 === 0 ? at2N : atN);
      const [n, d] = i % 2 === 0 ? [first, second] : [second, first];
      single = Math.min(single, n);
      double = Math.min(double, d);
      bestMargin = Math.min(bestMargin, d - RATIO * n);
    }
    expect(bestMargin, `${single.toFixed(1)}ms at N, ${double.toFixed(1)}ms at 2N`).toBeLessThan(SLACK_MS);
  };
  it('many option-like objects inside one call', () => {
    scalesLinearly('src/a.ts', (n) => `f(a${`, { ${SKIP}: 1 }`.repeat(n)})`);
    scalesLinearly('tests/a.spec.ts', (n) => `it(a${`, { ${SKIP}: 1 }`.repeat(n)})`);
  });
  it('many casts with no closing paren', () => {
    scalesLinearly('src/a.ts', (n) => `<${UNK}>x `.repeat(n));
  });
  it('many nested test-call heads', () => {
    scalesLinearly('src/a.ts', (n) => `${'it(a, '.repeat(n)}${SKIP}`);
    scalesLinearly('src/a.ts', (n) => `${'it(a, { k: '.repeat(n)}${SKIP}`);
  });
  it('many type aliases, generic openers and long whitespace runs', () => {
    scalesLinearly('src/a.ts', (n) => `${'type a '.repeat(n)}${ANY}`);
    scalesLinearly('src/a.ts', (n) => `${'a<b, c = d, '.repeat(n)}e = ${ANY}`);
    scalesLinearly('src/a.ts', (n) => `x as${' '.repeat(n)}b ${UNK}${' '.repeat(n)}q ${ANY}`);
  });
  it('a long line still yields its hatch', () => {
    const v = detectEscapeHatches(diffAt('tests/a.spec.ts', [[1, `f(a${`, { ${SKIP}: 1 }`.repeat(2000)}); it('x', { ${SKIP}: true }, () => {});`]]), ALL);
    expect(v).toHaveLength(1);
  });
});
