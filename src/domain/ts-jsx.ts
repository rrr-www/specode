/**
 * Minimal JSX tracking for the TS/JS masker (`.tsx` / `.jsx` only): enough to
 * know when the scanner sits in the text between tags, where quotes,
 * backticks, `//` and `/*` are plain characters. Not a JSX parser: a `<` in
 * expression position followed by a name opens a tag, and a tag that turns out
 * to hold a character no tag can hold is dropped again. Where the position may
 * also hold a value, the masker follows the tag and the comparison reading.
 * Pure module.
 */

import { lineTerminatorIndex } from './scan-text.js';
import { nestPop, nestPush, nestSetTop } from './ts-nest.js';
import { isWordChar, slashContext, TERMINATORS } from './ts-slash.js';
import { leave, show } from './ts-state.js';
import type { LineScan, Reading, TsState } from './ts-state.js';

/** Frame: children text of an open element. */
export const TEXT = 0;
/** Frame: inside an opening tag. */
export const OPEN_TAG = -1;
/** Frame: inside a closing tag. */
export const CLOSE_TAG = -2;

/**
 * A type-parameter list of a generic arrow function, not an element:
 * `<T extends U>`, `<T = string>`, `<T,>`, `<K, V>`, `<const T>`. A tag name
 * is never followed by `=` or `,`, and `const` / `in` / `out` before a second
 * name only modify a type parameter.
 */
const GENERIC_HEAD = /^<(?:(?:const|in|out)\s+[\w$]+\s*(?:[>=,]|extends\b)|[\w$.:-]+\s*(?:(?<=\s)extends\b|[=,]))/;
/** Longest tag head inspected for `extends`. */
const HEAD_SPAN = 80;

export function isNameStart(c: string): boolean {
  return c !== '' && isWordChar(c) && !(c >= '0' && c <= '9');
}

/**
 * Whether `<` at `i` opens a tag: a name or `>` (fragment) must follow it.
 * After a value `<` compares (`a <b`, `f(x) <y`, `Map<K>`); where an
 * expression must start it is a tag; after a token that may be either
 * (`}`, `yield`, an unseen `)` …) it is `maybe` and both readings are followed.
 */
export function opensTag(line: string, i: number, prev: string | undefined): boolean | 'maybe' {
  const next = line.charAt(i + 1);
  if (next !== '>' && !isNameStart(next)) return false;
  const context = prev === 'default' ? 'regex' : slashContext(prev);
  if (context === 'division' || GENERIC_HEAD.test(line.slice(i, i + HEAD_SPAN))) return false;
  return context === 'regex' ? true : 'maybe';
}

/** Characters a tag can hold outside its `{…}` attribute values. */
export function isTagChar(c: string): boolean {
  return isWordChar(c) || /[\s.:\-='"{/>]/.test(c);
}

export function topFrame(st: TsState): number | undefined {
  return st.jsxStack?.top;
}

/** `{` or `}` in code: adjust the innermost template `${…}` and JSX container depths. */
export function countBrace(st: TsState, delta: 1 | -1): void {
  const t = st.templates;
  if (t !== undefined) st.templates = nestSetTop(t, t.top + delta);
  const stack = st.jsxStack;
  const frame = stack?.top;
  if (stack === undefined || frame === undefined || frame <= 0) return;
  if (frame + delta === 0) st.jsxStack = nestPop(stack);
  else st.jsxStack = nestSetTop(stack, frame + delta);
}

/** `{` in a tag or in JSX text: a new expression container, scanned as code. */
export function openContainer(st: TsState): void {
  const t = st.templates;
  if (t !== undefined) st.templates = nestSetTop(t, t.top + 1);
  st.jsxStack = nestPush(st.jsxStack, 1);
}

/** `>` closing the tag frame on top of `stack`; `selfClosing` is `/>`. True when it ends a whole element (a value). */
export function closeTag(st: TsState, selfClosing: boolean): boolean {
  const tag = st.jsxStack?.top;
  st.jsxStack = nestPop(st.jsxStack);
  if (tag === OPEN_TAG) {
    if (!selfClosing) st.jsxStack = nestPush(st.jsxStack, TEXT);
    return selfClosing;
  }
  st.jsxStack = nestPop(st.jsxStack); // a closing tag is only entered from its element's text
  return true;
}

/**
 * JSX text — not code: masked like a string, opens no literal; `{` and a tag
 * leave it and stay visible. Where the tag reading was only one of two (see
 * `opensTag`), the comparison reading keeps the same characters visible, so
 * masking here never hides code that reading sees. Comment-like text is also
 * collected.
 */
export function jsxText(x: LineScan, r: Reading, c: string): undefined {
  const { line } = x;
  const i = r.i;
  const next = line.charAt(i + 1);
  if (c === '{') {
    openContainer(r.st);
    r.st.prev = c;
    show(x, i, i + 1);
  } else if (c === '<' && (next === '/' || next === '>' || isNameStart(next))) {
    r.st.jsxStack = nestPush(r.st.jsxStack, next === '/' ? CLOSE_TAG : OPEN_TAG);
    r.st.prev = c;
    show(x, i, i + 1);
  } else if (c === '/' && (next === '/' || next === '*') && !x.textComment) {
    x.textComment = true;
    const close = next === '*' ? line.indexOf('*/', i + 2) : -1;
    x.comments.push(line.slice(i + 2, close < 0 ? lineTerminatorIndex(line, i + 2, TERMINATORS) : close));
  }
  return leave(r, i + 1);
}
