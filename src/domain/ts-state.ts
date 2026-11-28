/**
 * Lexer state of the TS/JS masker and the bookkeeping for following more than
 * one reading of an ambiguous line at once. Pure module.
 */

import { HEAD, UNKNOWN, VALUE } from './ts-slash.js';
import type { RegexEnds } from './ts-slash.js';

export interface TsState {
  inBlockComment: boolean;
  /**
   * Stack of open template literals; each element is the `{}` depth of that
   * template's innermost `${…}` (0 = scanning literal text). `${…}` regions
   * are real code and are emitted verbatim so patterns fire inside them.
   */
  templates: number[];
  /**
   * Last significant code token, carried across lines: an identifier/keyword
   * (`.name` when it is a property name), a punctuator char, `++` / `--`, or a
   * carried token of `ts-slash`. Decides whether `/` opens a regex literal or
   * is division. Absent at the start of input; the masker then drops the
   * optional fields below, so callers restart a scan by deleting `prev`.
   */
  prev?: string;
  /**
   * JSX dialect (`.tsx` / `.jsx`): JSX text between tags opens no string,
   * template or comment, and a quote with no closing quote on its line is
   * taken as text, not a string.
   */
  jsx?: boolean;
  /**
   * JSX frames, innermost last (JSX dialect only): 0 = children text of an
   * open element, -1 / -2 = inside an opening / closing tag, n > 0 = an
   * expression container `{…}` scanned as code at `{}` depth n.
   */
  jsxStack?: number[];
  /**
   * Open parentheses, innermost last: `h` = head of `if` / `while` / `for` /
   * `with` (a statement follows its `)`), `v` = call or group (a value), `u` =
   * unknown. A `)` with no entry closes a paren opened before the scan began.
   */
  parens?: string[];
  /**
   * Other readings of the lines so far that are still possible (an ambiguous
   * `/` forked them). Code is masked only where every reading masks it.
   */
  alts?: TsState[];
}

/** One reading of the current line. */
export interface Reading {
  readonly st: TsState;
  /** Next index to scan. */
  i: number;
  /** The previous character continued the identifier held in `st.prev`. */
  inWord: boolean;
  /** Index of the last punctuator, to pair `++` / `--`. */
  lastPunct: number;
}

/** Per-line scratch shared by every reading of the line. */
export interface LineScan {
  readonly line: string;
  /** 1 where some reading keeps the character visible. */
  readonly shown: Uint8Array;
  readonly comments: string[];
  readonly regexEnd: RegexEnds;
  /** Start and result of the last unclosed-quote scan per quote character. */
  readonly unclosed: Map<string, readonly [number, number]>;
  /** Index past the flags of the regex literal closing at each index asked so far. */
  readonly flagEnds: Map<number, number>;
  /** Another reading may still be forked. */
  room: boolean;
  /** A fork was dropped for lack of room: the mask may hide code. */
  uncertain: boolean;
  /** Comment-like JSX text was already collected on this line. */
  textComment: boolean;
}

export function show(x: LineScan, from: number, to: number): void {
  x.shown.fill(1, from, to);
}

export function leave(r: Reading, to: number): undefined {
  r.i = to;
  r.inWord = false;
  return undefined;
}

function copyState(st: TsState): TsState {
  const out: TsState = { inBlockComment: st.inBlockComment, templates: [...st.templates] };
  if (st.prev !== undefined) out.prev = st.prev;
  if (st.jsx !== undefined) out.jsx = st.jsx;
  if (st.jsxStack !== undefined) out.jsxStack = [...st.jsxStack];
  if (st.parens !== undefined) out.parens = [...st.parens];
  return out;
}

/** An independent copy of `r` that can follow the other reading from the same position. */
export function forkReading(r: Reading): Reading {
  return { st: copyState(r.st), i: r.i, inWord: r.inWord, lastPunct: r.lastPunct };
}

/** Same stacks; compared from the top, where stacks that differ usually differ. */
function sameList(a: readonly (number | string)[] | undefined, b: readonly (number | string)[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  if (x.length !== y.length) return false;
  for (let k = x.length - 1; k >= 0; k--) if (x[k] !== y[k]) return false;
  return true;
}

/** Nesting carried by `st`: what a fork has to copy. */
export function nesting(st: TsState): number {
  return st.templates.length + (st.jsxStack?.length ?? 0) + (st.parens?.length ?? 0);
}

/** Both states mask the same way from here on: same comment, template and JSX nesting. */
export function sameMode(a: TsState, b: TsState): boolean {
  return (
    a.inBlockComment === b.inBlockComment && sameList(a.templates, b.templates) && sameList(a.jsxStack, b.jsxStack)
  );
}

/**
 * Fold `b` into `a` (same position, same mode). What they disagree on becomes
 * unknown: the previous token turns ambiguous and the paren stack is dropped,
 * so later slashes fork again instead of trusting one reading.
 */
export function absorb(a: Reading, b: Reading): void {
  if (a.st.prev !== b.st.prev || a.inWord !== b.inWord || a.lastPunct !== b.lastPunct) {
    a.st.prev = UNKNOWN;
    a.inWord = false;
    a.lastPunct = -2;
  }
  if (!sameList(a.st.parens, b.st.parens)) delete a.st.parens;
}

const HEAD_WORDS = new Set(['if', 'while', 'for', 'with']);

/** Record identifier characters: they extend the word held in `st.prev` or start a new one (`.name` after a dot). */
export function noteWord(r: Reading, word: string): void {
  const st = r.st;
  if (r.inWord && st.prev !== undefined) st.prev += word;
  else st.prev = st.prev === '.' ? `.${word}` : word;
  r.inWord = true;
}

/** Record a visible code character that is no identifier character as the carried previous token. */
export function note(r: Reading, c: string, at: number): void {
  const st = r.st;
  if (c === ' ' || c === '\t' || /\s/.test(c)) {
    r.inWord = false;
    return;
  }
  if (c === '(') {
    const known = st.prev === undefined || st.prev === UNKNOWN || st.prev === 'await' ? 'u' : 'v';
    (st.parens ??= []).push(HEAD_WORDS.has(st.prev ?? '') ? 'h' : known);
    st.prev = c;
  } else if (c === ')') {
    const kind = st.parens?.pop();
    st.prev = kind === 'h' ? HEAD : kind === 'v' ? VALUE : c;
  } else if (c === '.' && r.inWord && st.prev !== undefined && /^[0-9]/.test(st.prev)) {
    st.prev += c; // `1.` is a number, not a member access
  } else {
    st.prev = (c === '+' || c === '-') && st.prev === c && r.lastPunct === at - 1 ? c + c : c;
  }
  r.lastPunct = at;
  r.inWord = false;
}
