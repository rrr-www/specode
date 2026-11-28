/**
 * Regex-vs-division decisions for the TS/JS masker. A wrong "regex" verdict
 * blanks real code (a hidden escape hatch) and a wrong "division" verdict lets
 * a quote or `/*` inside a regex body open a literal that swallows real code,
 * so a slash is settled only when one reading is lexically impossible; every
 * other slash is reported as a fork and the masker follows both readings.
 * Pure module.
 */

import { quoteEnd } from './scan-text.js';

/** JS line terminators besides LF (lines are already split on LF). */
export const TERMINATORS = '\r\u2028\u2029';

/** Carried token: a `)` closing a call or a group, or a regex literal — a value. */
export const VALUE = '(v)';
/** Carried token: the `)` closing an `if` / `while` / `for` / `with` head — a statement starts next. */
export const HEAD = '(h)';
/** Carried token: readings that disagree on the previous token were merged. */
export const UNKNOWN = '\u0000';

/** Identifier character; non-ASCII counts so `é / 2` reads as a value. */
export function isWordChar(c: string): boolean {
  const k = c.charCodeAt(0);
  return (k >= 97 && k <= 122) || (k >= 65 && k <= 90) || (k >= 48 && k <= 57) || k === 95 || k === 36 || k > 127;
}

/** Identifier character that is not Unicode white space (NBSP, U+3000, U+2028 … separate tokens). */
export function isNameChar(c: string): boolean {
  return isWordChar(c) && (c.charCodeAt(0) < 128 || !/\s/.test(c));
}

/** Reserved words (never identifiers) after which `/` starts a regex literal. */
const REGEX_AFTER_WORD = new Set([
  'return', 'typeof', 'instanceof', 'in', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else',
]);
/**
 * Tokens after which a token-level lexer cannot tell: `of` / `yield` / `await`
 * are keywords or identifiers; `}` ends a block or an object; `)` with an
 * unseen opener closes a statement head or a value; `!` negates or asserts
 * non-null; `++` / `--` are prefix or postfix; a lone `.` ends a number (`1.`)
 * or a spread; `<` compares (`a < /x/`) or opens an untracked JSX `</a>`.
 */
const AMBIGUOUS = new Set(['of', 'yield', 'await', '}', ')', '!', '++', '--', '.', '<', UNKNOWN]);
/** Punctuators that end a value (division follows). */
const VALUE_PUNCT = new Set([']', "'", '"', '`', VALUE]);

export type SlashContext = 'regex' | 'division' | 'ambiguous';

/**
 * What a `/` means after the token `prev` (a word, a punctuator char, `++`,
 * `--`, `.name` for a property name, or one of the carried tokens above;
 * undefined at the start of input, where the unseen previous line may have
 * ended in a value).
 */
export function slashContext(prev: string | undefined): SlashContext {
  if (prev === undefined || AMBIGUOUS.has(prev)) return 'ambiguous';
  const first = prev.charAt(0);
  if (first === '.') return 'division';
  if (isWordChar(first)) return REGEX_AFTER_WORD.has(prev) ? 'regex' : 'division';
  return VALUE_PUNCT.has(prev) ? 'division' : 'regex';
}

/** Index of the `/` closing a regex literal opened at `start`, or -1 if none on this line. */
export type RegexEnds = (start: number) => number;

/**
 * Regex-literal ends for every start on `line`, from one backward pass that
 * runs on first use: `out[j]` / `cls[j]` hold the closing slash seen from `j`
 * outside / inside a character class. Asking again costs O(1), so a line of
 * unclosed `[` cannot make each slash rescan the rest of the line.
 */
export function regexEnds(line: string): RegexEnds {
  let out: Int32Array | undefined;
  return (start) => {
    if (out === undefined) {
      const n = line.length;
      out = new Int32Array(n + 2).fill(-1);
      const cls = new Int32Array(n + 2).fill(-1);
      for (let j = n - 1; j >= 0; j--) {
        const c = line.charAt(j);
        if (TERMINATORS.includes(c)) continue;
        if (c === '\\') {
          out[j] = at(out, j + 2);
          cls[j] = at(cls, j + 2);
        } else if (c === '[' || c === ']') {
          const next = at(c === '[' ? cls : out, j + 1);
          out[j] = next;
          cls[j] = next;
        } else {
          out[j] = c === '/' ? j : at(out, j + 1);
          cls[j] = at(cls, j + 1);
        }
      }
    }
    return at(out, start + 1);
  };
}

function at(table: Int32Array, j: number): number {
  return table[j] ?? -1;
}

/** Words that may follow a value on its line; any other word, number or string cannot. */
const WORD_AFTER_VALUE = new Set(['in', 'instanceof', 'of', 'as', 'satisfies']);
const STATEMENT_HEAD = /\b(?:if|while|for|with)\b/;
/** Longest run of blanks looked through for the token after a regex candidate. */
const LOOKAHEAD = 64;

function skipBlanks(line: string, from: number): number {
  let j = from;
  while (j < from + LOOKAHEAD && (line.charAt(j) === ' ' || line.charAt(j) === '\t')) j += 1;
  return j;
}

/** Index just past the flags of a regex literal closing at `end`. */
export function flagsEnd(line: string, end: number): number {
  let k = end + 1;
  while (k < line.length && isWordChar(line.charAt(k))) k += 1;
  return k;
}

/** The word starting at `from`, read no further than `max` characters. */
function wordAt(line: string, from: number, max: number): string {
  let k = from;
  while (k < from + max && k < line.length && isWordChar(line.charAt(k))) k += 1;
  return line.slice(from, k);
}

/**
 * A word, number or string starts at `from` (after blanks) that cannot follow
 * a value on the same line: only an operator, a closer or a keyword operator can.
 */
export function cannotFollowValue(line: string, from: number): boolean {
  const j = skipBlanks(line, from);
  const c = line.charAt(j);
  if (c === "'" || c === '"') return true;
  if (c === '' || !isWordChar(c)) return false;
  return !WORD_AFTER_VALUE.has(wordAt(line, j, 12));
}

/** A span ending at `end` in `last` (no `)`) ends in a value under the division reading, so the slash at `end` divides. */
function endsInValue(line: string, end: number, last: string, word: number): boolean {
  if (last === ']' || last === "'" || last === '"') return true;
  if (last === '' || !isWordChar(last)) return false;
  const name = line.slice(word, end).trimEnd();
  return !REGEX_AFTER_WORD.has(name) && !AMBIGUOUS.has(name) && line.charAt(word - 1) !== '.';
}

export type SlashReading = 'regex' | 'division' | 'fork';

/**
 * Settle an ambiguous `/` at `start` whose regex reading closes at `end` and
 * has its flags end at `after`:
 * - `division` when the regex reading is impossible: a word, number or string
 *   follows the literal and its flags (see `cannotFollowValue`);
 * - `regex` when the division reading is impossible: a backslash before any
 *   slash, quote or backtick is plain code under that reading, which no code
 *   can hold (bar a `\u` identifier escape), and a span free of slashes, backticks,
 *   unclosed strings and unmatched `}` that ends in a value (a name, a string,
 *   `]`, or a `)` whose `(` lies in the span and follows no statement keyword)
 *   makes the closing slash a division that `.name`, `)`, `,`, `;`, `]`, `}`,
 *   `:` or `?` cannot follow;
 * - `fork` otherwise: both readings stay alive.
 * `jsx` distrusts quotes, which may be apostrophes in JSX text.
 */
export function resolveSlash(line: string, start: number, end: number, after: number, jsx: boolean): SlashReading {
  if (cannotFollowValue(line, after)) return 'division';
  let last = '';
  let word = 0;
  let quoted = false;
  /** Open `(` / `{` inside the span; `matched`: the last `)` closed one of them. */
  let parens = 0;
  let braces = 0;
  let matched = false;
  for (let j = start + 1; j < end; j++) {
    const c = line.charAt(j);
    if (c === '\\') return quoted || line.charAt(j + 1) === 'u' ? 'fork' : 'regex';
    if (c === '/' || c === '`') return 'fork';
    if (c === "'" || c === '"') {
      const close = quoteEnd(line, c, j + 1);
      if (jsx || close >= end || line.charAt(close) !== c) return 'fork';
      j = close;
      quoted = true;
    } else if (c === '(') {
      parens += 1;
    } else if (c === ')') {
      matched = parens > 0;
      parens -= matched ? 1 : 0;
    } else if (c === '{') {
      braces += 1;
    } else if (c === '}') {
      // Closes a brace opened before the span: maybe a `${…}` or a JSX `{…}`, with text after it.
      if (braces === 0) return 'fork';
      braces -= 1;
    }
    if (c === ' ' || c === '\t') continue;
    if (isWordChar(c) && !isWordChar(line.charAt(j - 1))) word = j;
    last = c;
  }
  const glued = line.charAt(end + 1);
  if (glued === '/' || glued === '*' || glued === '=') return 'fork';
  if (last === ')' ? !matched || STATEMENT_HEAD.test(line.slice(start, end)) : !endsInValue(line, end, last, word)) {
    return 'fork';
  }
  const j = skipBlanks(line, end + 1);
  const next = line.charAt(j);
  if (next === '.') return /[0-9.]/.test(line.charAt(j + 1)) ? 'fork' : 'regex';
  return next !== '' && '),;]}:?'.includes(next) ? 'regex' : 'fork';
}
