/**
 * Strictness of a single-line assertion, read from masked code: what it is
 * about (the subject) and a rank — 2 exact (`toEqual`, `==`,
 * `assertEqual`), 1 partial (`toMatchObject`, `>`, `assertIn`), 0 weak
 * (`toBeDefined`, bare truthiness, `assertIsNotNone`, `toThrow()`). An
 * unknown matcher has no rank and is never compared. Pure module.
 */

import type { Language } from './types.js';

export interface Matcher {
  /** What is asserted on (whitespace removed), namespaced per assertion family. */
  readonly subject: string;
  readonly rank: number;
  /** Short label shown in findings (`toEqual`, `==`, `assertTrue`, …). */
  readonly label: string;
}

export interface Span {
  readonly start: number;
  readonly end: number;
}

const OPEN = '([{';
const CLOSE = ')]}';

/** Index of the bracket closing the one at `open`, or -1 when it is not closed on the line. */
export function closeParen(code: string, open: number): number {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    const c = code.charAt(i);
    if (OPEN.includes(c)) depth += 1;
    else if (CLOSE.includes(c) && --depth === 0) return i;
  }
  return -1;
}

/** First match of sticky `re` at bracket depth 0 from `from` (stops at an unmatched closer). */
export function depthZero(code: string, from: number, re: RegExp): { at: number; end: number } | null {
  let depth = 0;
  for (let i = from; i < code.length; i += 1) {
    const c = code.charAt(i);
    if (depth === 0) {
      re.lastIndex = i;
      if (re.exec(code) !== null) return { at: i, end: re.lastIndex };
    }
    if (OPEN.includes(c)) depth += 1;
    else if (CLOSE.includes(c) && --depth < 0) return null;
  }
  return null;
}

/** Argument spans of the call whose `(` is at `open`; null when it is not closed on the line. */
export function splitArgs(code: string, open: number): Span[] | null {
  const close = closeParen(code, open);
  if (close < 0) return null;
  const out: Span[] = [];
  const inner = code.slice(0, close);
  let start = open + 1;
  while (start <= close) {
    const comma = depthZero(inner, start, /,/y);
    const end = comma === null ? close : comma.at;
    out.push({ start, end });
    start = end + 1;
  }
  return out.filter((s) => code.slice(s.start, s.end).trim() !== '');
}

const squash = (s: string): string => s.replace(/\s+/g, '');

const TS_RANK: Readonly<Record<string, number>> = {
  ...Object.fromEntries(
    ('toBe toEqual toStrictEqual toMatchSnapshot toMatchInlineSnapshot toMatchFileSnapshot toHaveBeenCalledWith ' +
      'toHaveBeenLastCalledWith toHaveBeenNthCalledWith toBeCalledWith toHaveReturnedWith toHaveLastReturnedWith ' +
      'toHaveNthReturnedWith toHaveLength toBeNull toBeUndefined toBeNaN toBeCloseTo toHaveBeenCalledTimes ' +
      'toThrowErrorMatchingSnapshot toThrowErrorMatchingInlineSnapshot').split(' ').map((k) => [k, 2]),
  ),
  ...Object.fromEntries(
    ('toMatchObject toContain toContainEqual toMatch toHaveProperty toBeGreaterThan toBeGreaterThanOrEqual ' +
      'toBeLessThan toBeLessThanOrEqual toBeInstanceOf toBeTypeOf toSatisfy toBeOneOf toHaveBeenCalledOnce').split(' ').map((k) => [k, 1]),
  ),
  ...Object.fromEntries('toBeDefined toBeTruthy toBeFalsy toHaveBeenCalled toBeCalled toHaveReturned'.split(' ').map((k) => [k, 0])),
};
const NODE_RANK: Readonly<Record<string, number>> = {
  equal: 2, strictEqual: 2, deepEqual: 2, deepStrictEqual: 2,
  notEqual: 1, notStrictEqual: 1, notDeepEqual: 1, notDeepStrictEqual: 1, match: 1, doesNotMatch: 1,
  ok: 0, '': 0,
};
const UNITTEST_RANK: Readonly<Record<string, number>> = {
  ...Object.fromEntries(
    ('assertEqual assertEquals assertDictEqual assertListEqual assertTupleEqual assertSetEqual assertSequenceEqual ' +
      'assertMultiLineEqual assertIs assertIsNone assertAlmostEqual assertRaisesRegex assertWarnsRegex').split(' ').map((k) => [k, 2]),
  ),
  ...Object.fromEntries(
    ('assertNotEqual assertIn assertNotIn assertIsInstance assertGreater assertGreaterEqual assertLess assertLessEqual ' +
      'assertRegex assertCountEqual assertIsNot assertRaises assertWarns').split(' ').map((k) => [k, 1]),
  ),
  assertTrue: 0, assertFalse: 0, assertIsNotNone: 0,
};

const THROWS = new Set(['toThrow', 'toThrowError']);

function tsExpect(code: string, raw: string, open: number): Matcher | null {
  const close = closeParen(code, open);
  if (close < 0) return null;
  const rest = /^\s*((?:\.\s*(?:not|resolves|rejects)\b\s*)*)\.\s*([A-Za-z_$][\w$]*)\s*\(\s*(\)?)/.exec(code.slice(close + 1));
  const name = rest?.[2];
  if (rest === null || name === undefined) return null;
  const not = /\bnot\b/.test(rest[1] ?? '');
  const empty = rest[3] === ')';
  // Negation inverts the throw rank: `not.toThrow()` forbids every exception,
  // stricter than `not.toThrow(T)` which forbids only T.
  const rank = THROWS.has(name) ? (not ? (empty ? 2 : 1) : empty ? 0 : 2) : not ? (name === 'toBeDefined' ? 2 : 0) : TS_RANK[name];
  if (rank === undefined) return null;
  const label = `${not ? 'not.' : ''}${name}${THROWS.has(name) ? (empty ? '()' : '(…)') : ''}`;
  return { subject: squash(raw.slice(open + 1, close)), rank, label };
}

function callMatcher(code: string, raw: string, open: number, rankOf: (args: Span[]) => number | undefined, label: string, subject?: string): Matcher | null {
  const args = splitArgs(code, open);
  const first = args?.[0];
  if (args === null || first === undefined) return null;
  const rank = rankOf(args);
  return rank === undefined ? null : { subject: subject ?? squash(raw.slice(first.start, first.end)), rank, label };
}

function tsMatcher(code: string, raw: string): Matcher | null {
  const expect = /(?<![\w$.])expect(?:\.(?:soft|poll))?\s*\(/.exec(code);
  if (expect !== null) return tsExpect(code, raw, expect.index + expect[0].length - 1);
  const node = /(?<![\w$.])assert(?:\.([A-Za-z_$][\w$]*))?\s*\(/.exec(code);
  if (node === null) return null;
  const method = node[1] ?? '';
  const rankOf = (args: Span[]): number | undefined =>
    method === 'throws' || method === 'rejects' ? (args.length >= 2 ? 2 : 0) : NODE_RANK[method];
  return callMatcher(code, raw, node.index + node[0].length - 1, rankOf, method === '' ? 'assert' : `assert.${method}`);
}

const PY_OP = /==|!=|<=|>=|<|>|\bis\s+not\b|\bis\b|\bnot\s+in\b|\bin\b/y;

function pyAssert(code: string, raw: string, from: number): Matcher {
  const comma = depthZero(code, from, /,/y);
  const to = comma === null ? code.length : comma.at;
  const op = depthZero(code.slice(0, to), from, PY_OP);
  const subject = `\0py:${squash(raw.slice(from, op === null ? to : op.at))}`;
  if (op === null) return { subject, rank: 0, label: 'truthiness' };
  const text = code.slice(op.at, op.end).replace(/\s+/g, ' ');
  const rhs = squash(raw.slice(op.end, to));
  if (text === 'is not' && rhs === 'None') return { subject, rank: 0, label: 'is not None' };
  return { subject, rank: text === '==' || text === 'is' ? 2 : 1, label: text };
}

function pyMatcher(code: string, raw: string): Matcher | null {
  const stmt = /^\s*assert(?![\w])/.exec(code);
  if (stmt !== null) return pyAssert(code, raw, stmt[0].length);
  const raises = /(?<![\w.])pytest\.raises\s*\(/.exec(code);
  if (raises !== null) {
    const open = raises.index + raises[0].length - 1;
    const args = splitArgs(code, open) ?? [];
    const exc = args[0] === undefined ? '' : raw.slice(args[0].start, args[0].end).trim();
    const match = args.some((a) => /^\s*match\s*=/.test(code.slice(a.start, a.end)));
    const rank = (exc !== '' && exc !== 'Exception' && exc !== 'BaseException' ? 1 : 0) + (match ? 1 : 0);
    return callMatcher(code, raw, open, () => rank, `pytest.raises(${exc}${match ? ', match=…' : ''})`, '\0raises');
  }
  const unit = /\.(assert[A-Z]\w*)\s*\(/.exec(code);
  if (unit === null || unit[1] === undefined) return null;
  const method = unit[1];
  const m = callMatcher(code, raw, unit.index + unit[0].length - 1, () => UNITTEST_RANK[method], method);
  return m === null ? null : { ...m, subject: `\0py:${m.subject}` };
}

/** Subject and strictness of the first assertion on a masked line; null when unknown or multi-line. */
export function matcherOf(code: string, raw: string, lang: Language): Matcher | null {
  return lang === 'python' ? pyMatcher(code, raw) : tsMatcher(code, raw);
}
