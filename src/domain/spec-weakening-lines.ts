/**
 * Per-line facts for spec-weakening detection, read from masked code (string
 * contents and comments blanked, same length as the raw line): how many
 * assertions the line makes, its literals, and — for a single-line assertion
 * — the asserted subject and how strict the check is. Pure module.
 */

import type { Language } from './types.js';
import { closeParen, depthZero, matcherOf, splitArgs } from './spec-weakening-matchers.js';
import type { Matcher } from './spec-weakening-matchers.js';

export type { Matcher } from './spec-weakening-matchers.js';

export interface LineFacts {
  /** Assertion calls / statements on the line. */
  readonly assertions: number;
  /** Code with every literal replaced by `#` and whitespace removed. */
  readonly shape: string;
  /** Raw text of each literal, in order. */
  readonly literals: readonly string[];
  /** Index of the first literal inside the expected-value region (literals before it are the input). */
  readonly regionFrom: number;
  /** Index just past the last literal of the expected-value region. */
  readonly regionTo: number;
  readonly matcher: Matcher | null;
}

const TS_COUNT = [/(?<![\w$.])expect(?:\.(?:soft|poll))?\s*\(/g, /(?<![\w$.])assert(?:\.[A-Za-z_$][\w$]*)?\s*\(/g];
const PY_COUNT = [/(?<![\w.])assert(?![\w])/g, /\.assert[A-Z]\w*\s*\(/g, /(?<![\w.])pytest\.raises\s*\(/g];

function countAssertions(code: string, lang: Language): number {
  let n = 0;
  for (const re of lang === 'python' ? PY_COUNT : TS_COUNT) n += code.match(re)?.length ?? 0;
  return n;
}

const KEYWORD_LITERALS = new Set(['true', 'false', 'null', 'undefined', 'None', 'True', 'False']);
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)n?[jJ]?/y;
const IDENT = /[A-Za-z_$][\w$]*/y;
/** A `-` after one of these (or at line start) is a sign, not a subtraction. */
const SIGN_CONTEXT = '([{,=:!<>?&|+-*/%';

interface Token {
  readonly start: number;
  readonly end: number;
}

function prevNonSpace(code: string, i: number): string {
  for (let k = i - 1; k >= 0; k -= 1) if (code.charAt(k) !== ' ' && code.charAt(k) !== '\t') return code.charAt(k);
  return '';
}

function numberAt(code: string, i: number): number {
  NUMBER.lastIndex = i;
  return NUMBER.exec(code) === null ? i : NUMBER.lastIndex;
}

/** Literal spans of a masked line: quoted strings, numbers (with a sign), keyword literals. */
function literalTokens(code: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < code.length) {
    const c = code.charAt(i);
    if (c === "'" || c === '"' || c === '`') {
      const close = code.indexOf(c, i + 1);
      const end = close < 0 ? code.length : close + 1;
      out.push({ start: i, end });
      i = end;
    } else if (/[A-Za-z_$]/.test(c)) {
      IDENT.lastIndex = i;
      IDENT.exec(code);
      const end = IDENT.lastIndex;
      if (KEYWORD_LITERALS.has(code.slice(i, end)) && !/[\w$.]/.test(code.charAt(i - 1))) out.push({ start: i, end });
      i = end;
    } else if (c === '-' && /[\d.]/.test(code.charAt(i + 1)) && (prevNonSpace(code, i) === '' || SIGN_CONTEXT.includes(prevNonSpace(code, i)))) {
      const end = numberAt(code, i + 1);
      if (end > i + 1) out.push({ start: i, end });
      i = Math.max(end, i + 1);
    } else if (/[\d.]/.test(c)) {
      const end = numberAt(code, i);
      if (end > i) out.push({ start: i, end });
      i = Math.max(end, i + 1);
    } else {
      i += 1;
    }
  }
  return out;
}

/** Character range of the expected value: after `expect(…)`, the comparison, or the first argument. */
function expectedRegion(code: string, lang: Language): [number, number] {
  const expect = /(?<![\w$.])expect(?:\.(?:soft|poll))?\s*\(/.exec(code);
  if (lang === 'typescript' && expect !== null) {
    const close = closeParen(code, expect.index + expect[0].length - 1);
    return close < 0 ? [0, 0] : [close + 1, code.length];
  }
  const stmt = lang === 'python' ? /^\s*assert(?![\w])/.exec(code) : null;
  if (stmt !== null) {
    const from = stmt[0].length;
    const comma = depthZero(code, from, /,/y);
    const to = comma === null ? code.length : comma.at;
    const op = depthZero(code, from, /==|!=|<=|>=|<|>|\bis\b|\bin\b/y);
    return op === null || op.at >= to ? [0, 0] : [op.end, to];
  }
  const call = lang === 'python'
    ? /\.assert[A-Z]\w*\s*\(|(?<![\w.])pytest\.raises\s*\(/.exec(code)
    : /(?<![\w$.])assert(?:\.[A-Za-z_$][\w$]*)?\s*\(/.exec(code);
  if (call === null) return [0, 0];
  const args = splitArgs(code, call.index + call[0].length - 1);
  const second = args?.[1];
  return second === undefined ? [0, 0] : [second.start, second.end];
}

/** Facts of one masked line (`raw` is the original line, same length). */
export function lineFacts(code: string, raw: string, lang: Language): LineFacts {
  const assertions = countAssertions(code, lang);
  const tokens = literalTokens(code);
  let shape = '';
  let last = 0;
  for (const t of tokens) {
    shape += `${code.slice(last, t.start)}#`;
    last = t.end;
  }
  shape = (shape + code.slice(last)).replace(/\s+/g, '');
  const [from, to] = assertions > 0 ? expectedRegion(code, lang) : [0, 0];
  const regionFrom = tokens.filter((t) => t.start < from).length;
  const regionTo = tokens.filter((t) => t.start < to).length;
  return {
    assertions,
    shape,
    literals: tokens.map((t) => raw.slice(t.start, t.end)),
    regionFrom,
    regionTo: Math.max(regionFrom, regionTo),
    matcher: assertions > 0 ? matcherOf(code, raw, lang) : null,
  };
}
