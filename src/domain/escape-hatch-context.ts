/**
 * Context checks for escape-hatch signatures that a regex alone cannot
 * decide: is this `)` a grouping paren, is this `>` the end of a cast, is
 * this `any` in a type position. Each runs against masked code and looks
 * back a bounded distance (BACK); past it the head counts as "not visible".
 * Pure module.
 */

import { decodeEscapes } from './test-option-object.js';

type Confirm = (original: string, match: RegExpExecArray, region: string) => boolean;

/** Furthest a check looks back from its match. */
const BACK = 400;
const SKIP_KEYS = new Set(['skip', 'only', 'skipIf', 'runIf', 'fixme']);

/** `it['skip'](…)`: the key is a string literal, so read it (escapes decoded) from the original text. */
export const computedSkipKey: Confirm = (original, m) => {
  const open = m.index + m[0].length;
  const close = original.indexOf(original.charAt(open - 1), open);
  return close > open && SKIP_KEYS.has(decodeEscapes(original.slice(open, close)));
};

/** Index of the `<` matching the `>` at `gt`, or -1 when none is in reach. */
function angleOpen(region: string, gt: number): number {
  let depth = 0;
  const stop = Math.max(0, gt - BACK);
  for (let k = gt; k >= stop; k -= 1) {
    const c = region.charAt(k);
    if (c === '>' && region.charAt(k - 1) !== '=') depth += 1;
    else if (c === '<' && (depth -= 1) === 0) return k;
    else if (c === ';') return -1;
  }
  return -1;
}

/** The `>` at `gt` closes the type arguments of a call (`parse<Foo>(…)`), not a cast or a comparison. */
function closesTypeArgs(region: string, gt: number): boolean {
  const open = angleOpen(region, gt);
  return open > 0 && /[\w$.\])]/.test(region.charAt(open - 1));
}

/** The `>` the match starts with closes a `<T>` cast: `<Foo><unknown>x`, `<Foo>(x as unknown)`. */
export const afterCast: Confirm = (_original, m, region) => {
  const open = angleOpen(region, m.index);
  return open >= 0 && !/[\w$.\])]/.test(region.charAt(open - 1));
};

/** Keywords a parenthesised expression may follow; any other word before `(` makes it a call. */
const BEFORE_GROUP = new Set([
  'return', 'await', 'yield', 'typeof', 'void', 'throw', 'case', 'in', 'of', 'new', 'delete', 'else', 'do',
  'default', 'instanceof', 'extends', 'export',
]);
const CALLEE_TAIL = /(?:([\w$]+)|[\])]|(>)|\?\.)\s*$/;

/**
 * `(x as unknown) as Foo` is the double cast; `parse(x as unknown) as Foo`
 * casts a call result. True when the first `)` of the match closes a grouping
 * paren (or its opener is not visible).
 */
export const closesGroup: Confirm = (_original, m, region) => {
  const close = m.index + m[0].indexOf(')');
  if (close < m.index) return true;
  let depth = 0;
  const stop = Math.max(0, close - BACK);
  for (let k = close; k >= stop; k -= 1) {
    const c = region.charAt(k);
    if (c === ')') depth += 1;
    else if (c === '(' && (depth -= 1) === 0) {
      const callee = CALLEE_TAIL.exec(region.slice(Math.max(0, k - 80), k));
      if (callee === null) return true;
      if (callee[1] !== undefined) return BEFORE_GROUP.has(callee[1]);
      if (callee[2] === undefined) return false;
      const gt = k - callee[0].length;
      return region.charAt(gt - 1) === '=' || !closesTypeArgs(region, gt);
    }
  }
  return true;
};

const TYPE_WORD = /(?<![\w$.])(?:as|extends|readonly|keyof|satisfies|is)$/;
const ALIAS_HEAD = /(?<![\w$.])type\s+[\w$]+\s*(?:<[^;]*>)?\s*=$/;

/**
 * `[any, …]` is a tuple type only in a type position: after `:` / `<` / `|` /
 * `&` / `,` / `[` / `=>`, a type keyword, or the `=` of a type alias. A
 * binding (`const [any, all] =`), an array literal and an index are code.
 * With nothing before it the context is unknown and the tuple reading wins.
 */
export const tupleInTypePosition: Confirm = (_original, m, region) => {
  const before = region.slice(Math.max(0, m.index - BACK), m.index).replace(/[\s(]+$/, '');
  if (before === '') return true;
  if (/[:<|&,[]$/.test(before) || before.endsWith('=>')) return true;
  return before.endsWith('=') ? ALIAS_HEAD.test(before) : TYPE_WORD.test(before);
};

/** `c ? any : x` is a conditional type only after `extends`; with nothing before it the context is unknown. */
export const inConditionalType: Confirm = (_original, m, region) => {
  const before = region.slice(Math.max(0, m.index - BACK), m.index);
  const statement = before.slice(Math.max(before.lastIndexOf(';'), before.lastIndexOf('{')) + 1);
  return statement.trim() === '' || /(?<![\w$.])extends(?![\w$])/.test(statement);
};

const TYPE_PARAM_CHAR = /[\w$\s,.[\]|&'"`=]/;

/**
 * `= any` is a type-parameter default when an unclosed `<` precedes it
 * (`<T = any[]>`, `<A, B extends X = any>`). When the list opens on a line
 * that is not visible, a line made only of type parameters still counts if
 * `any` ends the parameter (`  T = any,`).
 */
export const inTypeParams: Confirm = (_original, m, region) => {
  let angle = 0;
  let group = 0;
  const stop = Math.max(0, m.index - BACK);
  for (let k = m.index; k >= stop; k -= 1) {
    const c = region.charAt(k);
    if (c === ')' || c === '}') group += 1;
    else if (c === '(' || c === '{') {
      if (group === 0) return false;
      group -= 1;
    } else if (group > 0) continue;
    else if (c === '>' && region.charAt(k - 1) !== '=') angle += 1;
    else if (c === '<') {
      if (angle === 0) return true;
      angle -= 1;
    } else if (!TYPE_PARAM_CHAR.test(c)) return false;
  }
  const before = region.slice(stop, m.index + 1);
  const after = region.slice(m.index + m[0].length).trimStart();
  return stop === 0 && !/(?<![\w$.])(?:let|const|var)(?![\w$])/.test(before) && /^(?:\[\s*\]\s*)*[,>]/.test(after);
};
