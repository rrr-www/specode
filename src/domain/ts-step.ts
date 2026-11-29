/**
 * One lexing step of the TS/JS masker for one reading of a line: consume a
 * token at `r.i`, mark what stays visible and collect comment text. An
 * ambiguous `/` returns a second reading (division) while the first goes on
 * as a regex whose body stays visible. Pure module.
 */

import { lineTerminatorIndex, quoteEnd } from './scan-text.js';
import { nestPop, nestPush } from './ts-nest.js';
import { closeTag, countBrace, isTagChar, jsxText, openContainer, opensTag, topFrame, OPEN_TAG, TEXT } from './ts-jsx.js';
import { cannotFollowValue, flagsEnd, isNameChar, resolveSlash, slashContext, TERMINATORS, VALUE } from './ts-slash.js';
import { forkReading, leave, nesting, note, noteWord, show } from './ts-state.js';
import type { LineScan, Reading, TsState } from './ts-state.js';

/**
 * Words a string literal may follow with no space (`return'x'`, `static'k'`):
 * a quote glued to one of them opens a string. Glued to any other word it may
 * as well be an apostrophe in JSX text (`don't`).
 */
const STRING_AFTER_WORD = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else',
  'yield', 'await', 'from', 'import', 'default', 'extends', 'as', 'satisfies', 'static', 'get', 'set', 'async',
  'public', 'private', 'protected', 'readonly', 'declare', 'abstract', 'override', 'accessor', 'is', 'asserts',
  'module', 'namespace', 'keyof', 'implements', 'export', 'require',
]);

/** Deepest nesting a reading may carry and still fork; beyond this the per-line merge bookkeeping is not worth its cost. */
const MAX_NESTING = 256;

/**
 * A code character that opens no literal: braces, parens and JSX tag
 * punctuation. A `<` that may open a tag or compare returns the comparison
 * reading (`compare` forces that reading).
 */
function plain(x: LineScan, r: Reading, c: string, compare = false): Reading | undefined {
  const st = r.st;
  const jsx = st.jsx === true;
  const frame = jsx ? st.jsxStack?.top : undefined;
  const inTag = frame !== undefined && frame < 0;
  let element = false;
  let other: Reading | undefined;
  if (jsx && inTag && c === '{') {
    openContainer(st);
  } else if (c === '{' || c === '}') {
    countBrace(st, c === '{' ? 1 : -1);
  } else if (jsx && inTag && c === '>') {
    element = closeTag(st, st.prev === '/');
  } else if (jsx && c === '<' && !compare) {
    const tag = opensTag(x.line, r.i, st.prev);
    if (tag === 'maybe') other = branch(x, r, c);
    if (tag !== false) st.jsxStack = nestPush(st.jsxStack, OPEN_TAG);
  }
  show(x, r.i, r.i + 1);
  note(r, c, r.i);
  if (element) st.prev = VALUE;
  r.i += 1;
  return other;
}

/** Fork `r` at an ambiguous `c`: the returned reading takes it as a plain operator character. */
function branch(x: LineScan, r: Reading, c: string): Reading | undefined {
  if (!x.room || nesting(r.st) > MAX_NESTING) {
    x.uncertain = true;
    return undefined;
  }
  const other = forkReading(r);
  plain(x, other, c, true);
  return other;
}

/** Template literal text — masked, but `${` re-enters code mode. */
function templateText(x: LineScan, r: Reading, c: string): undefined {
  const { line } = x;
  const st = r.st;
  const i = r.i;
  if (c === '\\') return leave(r, Math.min(i + 2, line.length));
  if (c === '`') {
    st.templates = nestPop(st.templates);
    show(x, i, i + 1);
    st.prev = '`';
    return leave(r, i + 1);
  }
  if (c === '$' && line.charAt(i + 1) === '{') {
    countBrace(st, 1);
    show(x, i, i + 2);
    st.prev = '{';
    return leave(r, i + 2);
  }
  let k = i + 1;
  while (k < line.length && !'\\`$'.includes(line.charAt(k))) k += 1;
  return leave(r, k);
}

/** End of the quoted string opened at `i`, as `quoteEnd`; a JSX attribute value has no escapes. */
function stringEnd(x: LineScan, c: string, i: number, inTag: boolean): number {
  if (inTag) {
    const close = x.line.indexOf(c, i + 1);
    return close < 0 ? x.line.length : close;
  }
  const known = x.unclosed.get(c);
  if (known !== undefined && i >= known[0] && i < known[1]) return known[1];
  const end = quoteEnd(x.line, c, i + 1);
  if (x.line.charAt(end) !== c) x.unclosed.set(c, [i, end]);
  return end;
}

/**
 * `'` or `"` at `r.i`. In a JSX file a quote never closed on its line is text.
 * A quote glued to an identifier that is no keyword is an apostrophe when the
 * string reading is impossible (unclosed, or a word follows the closing
 * quote) and otherwise forks: the string is masked while the returned reading
 * takes the quote as a plain character.
 */
function quote(x: LineScan, r: Reading, c: string, inTag: boolean): Reading | undefined | false {
  const st: TsState = r.st;
  const i = r.i;
  const end = stringEnd(x, c, i, inTag);
  const closed = x.line.charAt(end) === c;
  if (st.jsx === true && !closed) return false;
  let other: Reading | undefined;
  if (!inTag && r.inWord && st.prev !== undefined && !STRING_AFTER_WORD.has(st.prev)) {
    if (!closed || cannotFollowValue(x.line, end + 1)) return false;
    other = branch(x, r, c);
  }
  if (closed) {
    show(x, i, i + 1);
    show(x, end, end + 1);
  }
  st.prev = c;
  leave(r, closed ? end + 1 : end);
  return other;
}

/** `/` at `r.i` outside a comment opener: a regex literal, a fork, or (returning false) a division. */
function slash(x: LineScan, r: Reading): Reading | undefined | false {
  const { line } = x;
  const st = r.st;
  const i = r.i;
  const context = slashContext(st.prev);
  const end = context === 'division' ? -1 : x.regexEnd(i);
  if (end < 0) return false;
  const k = x.flagEnds.get(end) ?? flagsEnd(line, end);
  x.flagEnds.set(end, k);
  const reading = context === 'regex' ? 'regex' : resolveSlash(line, i, end, k, st.jsx === true);
  if (reading === 'division') return false;
  let other: Reading | undefined;
  if (reading === 'regex') {
    show(x, i, i + 1);
    show(x, end, k);
  } else {
    show(x, i, k);
    other = branch(x, r, '/');
  }
  st.prev = VALUE;
  leave(r, k);
  return other;
}

/** Advance `r` by one token. Returns the division reading when an ambiguous `/` forks. */
export function step(x: LineScan, r: Reading): Reading | undefined {
  const { line } = x;
  const st = r.st;
  const i = r.i;
  if (st.inBlockComment) {
    const end = line.indexOf('*/', i);
    const stop = end < 0 ? line.length : end + 2;
    x.comments.push(line.slice(i, stop));
    if (end >= 0) st.inBlockComment = false;
    return leave(r, stop);
  }
  const c = line.charAt(i);
  if (st.templates?.top === 0) return templateText(x, r, c);
  const frame = topFrame(st);
  if (st.jsxStack !== undefined && frame === TEXT) return jsxText(x, r, c);
  const inTag = frame !== undefined && frame < 0;
  const next = line.charAt(i + 1);
  if (inTag && (!isTagChar(c) || (c === '/' && (next === '/' || next === '*')))) {
    // No tag holds this: it was a comparison or a generic after all.
    st.jsxStack = nestPop(st.jsxStack);
    return undefined;
  }
  if (c === ' ' || isNameChar(c)) {
    // A run of blanks or an identifier: one step.
    const word = c !== ' ';
    let k = i + 1;
    while (k < line.length && (word ? isNameChar(line.charAt(k)) : line.charAt(k) === ' ')) k += 1;
    show(x, i, k);
    if (word) noteWord(r, line.slice(i, k));
    else r.inWord = false;
    r.i = k;
    return undefined;
  }
  if (c === '/' && next === '/') {
    const end = lineTerminatorIndex(line, i + 2, TERMINATORS);
    x.comments.push(line.slice(i + 2, end));
    return leave(r, end);
  }
  if (c === '/' && next === '*') {
    const end = line.indexOf('*/', i + 2);
    x.comments.push(line.slice(i + 2, end < 0 ? line.length : end));
    if (end < 0) st.inBlockComment = true;
    return leave(r, end < 0 ? line.length : end + 2);
  }
  if (c === '/' && !inTag) {
    const other = slash(x, r);
    if (other !== false) return other;
  } else if (c === "'" || c === '"') {
    const other = quote(x, r, c, inTag);
    if (other !== false) return other;
  } else if (c === '`') {
    // Template literal (possibly nested inside a ${…} expression).
    st.templates = nestPush(st.templates, 0);
    show(x, i, i + 1);
    return leave(r, i + 1);
  }
  return plain(x, r, c);
}
