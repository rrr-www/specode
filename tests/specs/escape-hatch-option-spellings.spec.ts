/**
 * Test-option hatches in every spelling of the options object (quoted,
 * computed and escaped keys, parentheses, casts, nesting, inline spreads,
 * one-argument-per-line layout), and the agreement between escape-hatch
 * detection and the live test counter, which read the same scan. Modifier
 * tokens are spelled split so the repo's own scans never trip on this file.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { EscapeHatchOptions } from '../../src/domain/escape-hatch.js';
import type { ParsedDiff } from '../../src/domain/diff-parser.js';
import { countLiveTests } from '../../src/domain/test-count.js';
import { toPosixPath } from '../../src/domain/types.js';

const ALL: EscapeHatchOptions = { languages: 'auto', rules: ['type_bypass', 'lint_bypass', 'test_skip'] };

function diffAt(added: readonly (readonly [number, string])[], path = 'tests/a.spec.ts'): ParsedDiff {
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
const scan = (...lines: string[]) => detectEscapeHatches(diffAt(lines.map((l, i) => [i + 1, l] as const)), ALL);
const optionHits = (...lines: string[]) => scan(...lines).filter((v) => v.message.includes('test option'));
const count = (...lines: string[]): number => countLiveTests(lines.join('\n'), 'typescript');

const SKIP = 'sk' + 'ip';
const ONLY = 'on' + 'ly';
const FIXME = 'fix' + 'me';
/** The key with its `i` written as an escape. */
const esc = (k: string, form: string) => k.replace('i', form);

describe('test options: key spellings, wrappers and nesting', () => {
  const flagged = [
    `test('x', { '${SKIP}': true }, () => {});`,
    `test('x', { "${SKIP}": 'flaky' }, () => {});`,
    `test('x', { ['${SKIP}']: true }, () => {});`,
    `test('x', { [ \`${SKIP}\` ]: true }, () => {});`,
    `test('x', { '${esc(SKIP, '\\u0069')}': true }, () => {});`,
    `test('x', { ['${esc(SKIP, '\\x69')}']: true }, () => {});`,
    `test('x', { ${esc(SKIP, '\\u{69}')}: true }, () => {});`,
    `test('x', ({ ${SKIP}: true }), () => {});`,
    `test('x', (({ ${SKIP}: true })), () => {});`,
    `test('x', { ...{ ${SKIP}: true } }, () => {});`,
    `test('x', { timeout: 5, ...({ ${SKIP}: true }) }, () => {});`,
    `test('x', <O>{ ${SKIP}: true }, () => {});`,
    `test('x', <Record<string, unknown>>{ ${SKIP}: true }, () => {});`,
    `test('x', { ${SKIP}: true } as const, () => {});`,
    `test('x', { ${SKIP}: true } satisfies Opts, () => {});`,
    `test('x', { retry: { n: 1 }, ${SKIP}: true }, () => {});`,
    `test('x', { tags: ['a', 'b'], fn() { return 1; }, ${SKIP}: true }, () => {});`,
    `it('x', () => {}, { '${ONLY}': true });`,
    `describe('s', { ['todo']: true }, () => {});`,
  ];
  for (const line of flagged) {
    it(`detects: ${line}`, () => {
      expect(optionHits(line)).toHaveLength(1);
    });
  }

  const clean = [
    `test('x', { '${SKIP}': false }, () => {});`,
    `test('x', { ['${SKIP}']: false }, () => {});`,
    // A key of a nested value is not an option of the test.
    `test('x', { retry: { ${SKIP}: true } }, () => {});`,
    `test('x', { '${SKIP}ped': true, '${ONLY}One': 1 }, () => {});`,
    // The test context of the runner, destructured by the callback.
    `test('x', ({ ${SKIP} }) => { ${SKIP}(); });`,
    `test('x', async ({ page }, { ${SKIP}, title }) => {});`,
    `test('x', <T>({ ${SKIP} }: Ctx<T>): void => {});`,
    // A table is data.
    `it.each(rows, { ${SKIP}: true })('x', () => {});`,
    `it.each([[1, { ${SKIP}: 10 }], [2, { ${ONLY}: 1 }]])('x', () => {});`,
    `describe.each(cases)('x %s', (a, { ${SKIP}: n }) => {});`,
    // A definition that shares the name.
    `function test(a, { ${SKIP} }) {}`,
    `const o = { test(a, { ${SKIP} }) { return a; } };`,
    // Ordinary calls.
    `const r = await col.find({}, { ${SKIP}: 10, limit: 5 }).toArray();`,
    `Model.find({}, null, { ${SKIP}: 10 });`,
    `expect(find).toHaveBeenCalledWith({}, { ${SKIP}: 10 });`,
    `paginate(query, { ${SKIP}, take });`,
    `audit(x, { ${ONLY}: true });`,
    `foo.test(a, { ${SKIP}: true });`,
  ];
  for (const line of clean) {
    it(`does not flag: ${line}`, () => {
      expect(scan(line)).toHaveLength(0);
    });
  }
});

describe('test options: generic receiver names need evidence', () => {
  it('ignores an ordinary call that merely uses the name', () => {
    expect(scan(`context(app, { ${ONLY}: 'GET' });`)).toHaveLength(0);
    expect(scan(`suite(name, { ${SKIP}: 1 });`)).toHaveLength(0);
    expect(scan(`bench(target, { ${SKIP}: offset, ${ONLY}: fields });`)).toHaveLength(0);
  });
  it('detects a literal title or an unmistakable value', () => {
    expect(optionHits(`suite('name', { ${SKIP}: 1 }, () => {});`)).toHaveLength(1);
    expect(optionHits(`bench(\`n \${v}\`, { ${ONLY}: cond }, fn);`)).toHaveLength(1);
    expect(optionHits(`suite(name, { ${SKIP}: true }, fn);`)).toHaveLength(1);
    expect(optionHits(`context(name, { ${SKIP}: 'why' }, fn);`)).toHaveLength(1);
    expect(optionHits(`context(name, { ${ONLY}: true }, fn);`)).toHaveLength(1);
  });
});

describe('test options: one argument per line', () => {
  it('detects the option when the call head is several added lines up', () => {
    const v = optionHits('test(', "  'a long title',", `  { ${SKIP}: true },`, '  async () => {', '  },', ');');
    expect(v.map((x) => x.line)).toEqual([3]);
  });
  it('detects a key on its own line inside a multi-line options object', () => {
    const v = optionHits('test(', "  'a long title',", '  {', '    timeout: 5,', `    ${SKIP}: true,`, '  },', '  async () => {');
    expect(v.map((x) => x.line)).toEqual([5]);
  });
  it('does not flag the same layout on an ordinary call', () => {
    expect(scan('const rows = await repo.find(', '  filter,', `  { ${SKIP}: 10, limit: 5 },`, ');')).toHaveLength(0);
    expect(scan('const rows = await repo.find(', '  filter, {', `  }, { ${SKIP}: true })`)).toHaveLength(0);
    expect(scan('await sync({', '  a: 1,', `}, { ${ONLY}: 'users' });`)).toHaveLength(0);
  });
  it('still joins across a few unchanged lines, and not across many', () => {
    expect(optionHits0([[1, "test('t',"], [3, `  { ${SKIP}: cond },`]])).toHaveLength(1);
    expect(optionHits0([[1, "test('t',"], [9, `  { ${SKIP}: cond },`]])).toHaveLength(0);
  });
  it('with no call head in the diff, a string value counts for a skip but not for a focus', () => {
    expect(detectEscapeHatches(diffAt([[40, `}, { ${ONLY}: 'users' });`]]), ALL)).toHaveLength(0);
    expect(detectEscapeHatches(diffAt([[40, `}, { ${ONLY}: true });`]]), ALL)).toHaveLength(1);
    expect(detectEscapeHatches(diffAt([[40, `}, { '${SKIP}': 'flaky' });`]]), ALL)).toHaveLength(1);
  });
});

function optionHits0(added: readonly (readonly [number, string])[]) {
  return detectEscapeHatches(diffAt(added), ALL).filter((v) => v.message.includes('test option'));
}

describe('test modifiers: fixme, computed keys with escapes, receiver-bound call forms', () => {
  it('detects the fixme member on a test receiver', () => {
    expect(scan(`test.${FIXME}('a', async () => {});`)).toHaveLength(1);
    expect(scan(`it.${FIXME}('a', async () => {});`)).toHaveLength(1);
    expect(scan(`test.describe.${FIXME}('s', () => {});`)).toHaveLength(1);
    expect(scan(`it['${FIXME}']('a', () => {});`)).toHaveLength(1);
    expect(scan(`report.${FIXME}('later');`, `const ${FIXME} = todo.${FIXME};`)).toHaveLength(0);
  });
  it('decodes string escapes in a computed member key', () => {
    expect(scan(`it['${esc(SKIP, '\\u0069')}']('x', () => {});`)).toHaveLength(1);
    expect(scan(`it['${esc(SKIP, '\\x69')}']('x', () => {});`)).toHaveLength(1);
    expect(scan(`describe["${ONLY.replace('o', '\\u{6f}')}"]('x', () => {});`)).toHaveLength(1);
    expect(scan("it['each']([1])('x', () => {});")).toHaveLength(0);
  });
  it('flags the parenthesised member call only on a test receiver', () => {
    expect(scan(`(it.${SKIP})('x', () => {});`)).toHaveLength(1);
    expect(scan(`(0, describe.${ONLY})('x', () => {});`)).toHaveLength(1);
    expect(scan(`if (opts.${SKIP}) (cb)();`, `const picked = (cfg.${ONLY}) (x);`)).toHaveLength(0);
  });
});

// ---------- property-based: spellings of the options object ----------

const ws = fc.constantFrom('', ' ', '  ');
const gap = fc.constantFrom('', ' ', '\n  ');
const keyName = fc.constantFrom(SKIP, 'todo');
const keyForm = fc.constantFrom<(k: string) => string>(
  (k) => k,
  (k) => `'${k}'`,
  (k) => `"${k}"`,
  (k) => `['${k}']`,
  (k) => `[ \`${k}\` ]`,
  (k) => `'${k.replace(/[io]/, (c) => `\\u00${c.charCodeAt(0).toString(16)}`)}'`,
  (k) => `["${k.replace(/[io]/, (c) => `\\x${c.charCodeAt(0).toString(16)}`)}"]`,
  (k) => k.replace(/[io]/, (c) => `\\u{${c.charCodeAt(0).toString(16)}}`),
);
const liveValue = fc.constantFrom('true', "'why'", 'cond', '1', '!0', '`r`');
const filler = fc.constantFrom('timeout: 5', 'retry: { n: 1 }', "tags: ['a', 'b']", "'x-y': 1", 'fn() { return 1; }', '...base', '[k]: 2', 'a: f(1, { b: 2 })');
const memberWrap = fc.constantFrom<(m: string) => string>((m) => m, (m) => `...{ ${m} }`, (m) => `...({ ${m} })`, (m) => `...{ z: 1, ...{ ${m} } }`);
const objectWrap = fc.constantFrom<(o: string) => string>(
  (o) => o,
  (o) => `(${o})`,
  (o) => `((${o}))`,
  (o) => `<Opts>${o}`,
  (o) => `<Record<string, unknown>>${o}`,
  (o) => `${o} as const`,
  (o) => `${o} satisfies Opts`,
  (o) => `(${o} as Opts)`,
  (o) => `<Opts>(${o})`,
);

/** An options object whose own keys include `key` with `value`, in a random spelling and layout. */
const optionsObject = (value: fc.Arbitrary<string>) =>
  fc
    .record({
      key: keyName,
      form: keyForm,
      value,
      before: fc.array(filler, { maxLength: 2 }),
      after: fc.array(filler, { maxLength: 2 }),
      inner: memberWrap,
      outer: objectWrap,
      w: ws,
      g: gap,
    })
    .map(({ key, form, value: v, before, after, inner, outer, w, g }) => {
      const member = inner(`${form(key)}${w}:${w}${v}`);
      const members = [...before, member, ...after].join(`,${g === '' ? ' ' : g}`);
      return outer(`{${g}${members}${g === '\n  ' ? ',\n' : w}}`);
    });

const body = "() => { it('inner', () => {}); }";
const callShape = fc.constantFrom<(o: string) => string>(
  (o) => `it('t', ${o}, () => {});`,
  (o) => `test("t", ${o}, async () => {});`,
  (o) => `it(\`t \${v}\`, ${o}, () => {});`,
  (o) => `it('t', () => {}, ${o});`,
  (o) => `it(\n  't',\n  ${o},\n  () => {},\n);`,
  (o) => `it.concurrent('t', ${o}, () => {});`,
  (o) => `test.each([1, 2])('t %i', ${o}, (n) => {});`,
  (o) => `it.each\`a\`('t', ${o}, () => {});`,
  (o) => `describe('s', ${o}, ${body});`,
  (o) => `describe.each([1])('s %i', ${o}, ${body});`,
);

describe('PBT: detection and the live counter agree on the options object', () => {
  it('every spelling of a disabling option is flagged and leaves no live test', () => {
    fc.assert(
      fc.property(optionsObject(liveValue), callShape, (o, shape) => {
        const src = shape(o);
        return optionHits(...src.split('\n')).length >= 1 && count(src) === 0;
      }),
      { numRuns: 400 },
    );
  });
  it('the same spellings with a false value are not flagged and stay live', () => {
    fc.assert(
      fc.property(optionsObject(fc.constant('false')), callShape, (o, shape) => {
        const src = shape(o);
        return scan(...src.split('\n')).length === 0 && count(src) === 1;
      }),
      { numRuns: 200 },
    );
  });
  it('the same object passed to a callee that is not a test function is never flagged', () => {
    const TEST_NAMES = new Set(['it', 'test', 'describe', 'suite', 'context', 'bench', 'fit', 'xit', 'xtest', 'fdescribe', 'xdescribe']);
    const ident = fc.stringMatching(/^[a-z][a-zA-Z0-9]{0,8}$/).filter((s) => !TEST_NAMES.has(s) && !/^(?:as|is|in|of|do|if)$/.test(s));
    const anyName = fc.oneof(ident, fc.constantFrom('it', 'test', 'describe', 'find'));
    const callee = fc.oneof(
      ident,
      fc.tuple(ident, anyName).map(([a, b]) => `${a}.${b}`),
      fc.tuple(ident, anyName).map(([a, b]) => `${a}(x).${b}`),
      fc.tuple(ident, anyName).map(([a, b]) => `this.#${a}.${b}`),
    );
    const args = fc.constantFrom<(o: string) => string>((o) => `(q, ${o})`, (o) => `('t', ${o}, () => {})`, (o) => `({}, null, ${o})`, (o) => `(\n  q,\n  ${o},\n)`);
    fc.assert(
      fc.property(optionsObject(liveValue), callee, args, (o, c, a) => {
        const call = `${c}${a(o)};`;
        const inBody = `it('t', () => { ${call} });`;
        return scan(...call.split('\n')).length === 0 && scan(...inBody.split('\n')).length === 0 && count(inBody) === 1 && count(call) === 0;
      }),
      { numRuns: 400 },
    );
  });
});
