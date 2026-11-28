/**
 * Reader for a test-options object literal in masked TS/JS code: finds the
 * `skip` / `only` / `todo` keys of the object itself in every spelling
 * (identifier, quoted, computed, escaped, behind parentheses or a cast,
 * through an inline spread). Every walk is bounded by OPTION_SPAN.
 * Pure module.
 */

export interface OptionHit {
  readonly key: string;
  /** Offset of the key. */
  readonly at: number;
  /** `true`, a string literal, or anything else that is not `false` (incl. shorthand). */
  readonly value: 'true' | 'string' | 'other';
}

/** Longest options object (and cast prefix) that is read; longer ones are cut off. */
const OPTION_SPAN = 600;
const OPTION_KEYS = new Set(['skip', 'only', 'todo']);
const MAX_SPREAD_DEPTH = 2;
const IDENT_RE = /[\w$]+/y;
const STRING_ESCAPE = /\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g;
const ESCAPED_IDENT = /(?:[\w$]|\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]{1,6}\})+/g;

const isWs = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\r';
const isQuote = (c: string): boolean => c === "'" || c === '"' || c === '`';

export function skipWs(code: string, k: number): number {
  while (k < code.length && isWs(code.charAt(k))) k += 1;
  return k;
}

/** Decode `\uXXXX`, `\u{…}` and `\xHH` in the text of a string literal. */
export function decodeEscapes(text: string): string {
  if (!text.includes('\\')) return text;
  return text.replace(STRING_ESCAPE, (esc, braced: string | undefined, u4: string | undefined, x2: string | undefined) => {
    const cp = Number.parseInt(braced ?? u4 ?? x2 ?? '', 16);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : esc;
  });
}

/**
 * Decode `\uXXXX` / `\u{…}` escapes in identifiers of masked code (the only
 * place they can occur there), so an escaped spelling of a modifier matches.
 * Each identifier is padded back to its length to keep every offset.
 */
export function unescapeIdentifiers(code: string): string {
  if (!code.includes('\\u')) return code;
  return code.replace(ESCAPED_IDENT, (tok) => (tok.includes('\\') ? decodeEscapes(tok).padEnd(tok.length) : tok));
}

/** Index just past the bracket group opening at `k`, or `limit` when it does not close before it. */
function skipGroup(code: string, k: number, limit: number): number {
  let depth = 0;
  for (; k < limit; k += 1) {
    const c = code.charAt(k);
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if ((c === ')' || c === ']' || c === '}') && (depth -= 1) <= 0) return k + 1;
  }
  return limit;
}

/** Index of the `,` / `}` ending the member value at `k` (or `limit`). */
function skipValue(code: string, k: number, limit: number): number {
  while (k < limit) {
    const c = code.charAt(k);
    if (c === ',' || c === '}') return k;
    k = c === '(' || c === '[' || c === '{' ? skipGroup(code, k, limit) : k + 1;
  }
  return limit;
}

/** End of a `<Type>` cast prefix opening at `k`, or -1. */
function castEnd(code: string, k: number): number {
  let depth = 0;
  const limit = Math.min(code.length, k + OPTION_SPAN);
  for (; k < limit; k += 1) {
    const c = code.charAt(k);
    if (c === '<') depth += 1;
    else if (c === '>' && code.charAt(k - 1) !== '=' && (depth -= 1) === 0) return k + 1;
    else if (c === ';') return -1;
  }
  return -1;
}

/**
 * Start of the object literal an argument consists of, reading past opening
 * parentheses and `<Type>` casts: `({ … })`, `<Opts>{ … }`. `at` is -1 when
 * the argument is not an object literal.
 */
export function optionObjectStart(code: string, from: number): { at: number; parens: boolean } {
  let k = from;
  let parens = false;
  for (let guard = 0; guard < 8; guard += 1) {
    k = skipWs(code, k);
    const c = code.charAt(k);
    if (c === '{') return { at: k, parens };
    if (c === '(') {
      parens = true;
      k += 1;
    } else if (c === '<') {
      k = castEnd(code, k);
      if (k < 0) break;
    } else break;
  }
  return { at: -1, parens };
}

/** After a parenthesised object: `) =>` or `): T =>` makes it an arrow function's parameters. */
export function arrowFollows(code: string, end: number): boolean {
  let k = end;
  while (k < code.length && (isWs(code.charAt(k)) || code.charAt(k) === ')')) k += 1;
  return code.startsWith('=>', k) || code.charAt(k) === ':';
}

interface Key {
  readonly name: string | null;
  readonly end: number;
  /** A bare identifier (may be a shorthand property). */
  readonly plain: boolean;
}

function quotedText(code: string, raw: string, open: number): { text: string | null; end: number } {
  const close = code.indexOf(code.charAt(open), open + 1);
  return close < 0 ? { text: null, end: code.length } : { text: decodeEscapes(raw.slice(open + 1, close)), end: close + 1 };
}

function readKey(code: string, raw: string, k: number, limit: number): Key {
  const c = code.charAt(k);
  if (isQuote(c)) {
    const q = quotedText(code, raw, k);
    return { name: q.text, end: q.end, plain: false };
  }
  if (c === '[') {
    let j = skipWs(code, k + 1);
    while (code.charAt(j) === '(') j = skipWs(code, j + 1);
    const name = isQuote(code.charAt(j)) ? quotedText(code, raw, j).text : null;
    return { name, end: skipGroup(code, k, limit), plain: false };
  }
  IDENT_RE.lastIndex = k;
  const id = IDENT_RE.exec(code);
  return id === null ? { name: null, end: k, plain: false } : { name: id[0], end: k + id[0].length, plain: true };
}

/**
 * Kind of the member value at `k`. Only a value that is exactly `false` (the
 * member ends right after it) is `false`: `false || true` is an active skip.
 * The visible text may end right after `false` (the line closing the object
 * is unchanged, so not in the diff): the literal is then the whole visible
 * value and counts as `false`. A key with no visible value stays active.
 */
function valueKind(code: string, k: number): OptionHit['value'] | 'false' {
  if (code.startsWith('false', k) && /^[,}]?$/.test(code.charAt(skipWs(code, k + 5)))) return 'false';
  if (/^true(?![\w$])/.test(code.slice(k, k + 5))) return 'true';
  return isQuote(code.charAt(k)) ? 'string' : 'other';
}

/**
 * Read the object literal opening at `open`, pushing a hit for each own
 * `skip` / `only` / `todo` key whose value is not `false`. Nested values are
 * skipped; an inline spread (`...{ … }`) is read as part of the object.
 * Returns the index just past the closing `}` (or where reading stopped).
 */
export function readObject(code: string, raw: string, open: number, out: OptionHit[], depth: number): number {
  const limit = Math.min(code.length, open + OPTION_SPAN);
  let k = open + 1;
  while (k < limit) {
    k = skipWs(code, k);
    const c = code.charAt(k);
    if (c === '}') return k + 1;
    if (c === ',') {
      k += 1;
      continue;
    }
    if (code.startsWith('...', k)) {
      k = skipWs(code, k + 3);
      while (code.charAt(k) === '(') k = skipWs(code, k + 1);
      if (code.charAt(k) === '{' && depth < MAX_SPREAD_DEPTH) k = readObject(code, raw, k, out, depth + 1);
      k = skipValue(code, k, limit);
      continue;
    }
    const key = readKey(code, raw, k, limit);
    const after = skipWs(code, key.end);
    const next = code.charAt(after);
    if (key.name !== null && OPTION_KEYS.has(key.name)) {
      if (key.plain && (next === ',' || next === '}')) out.push({ key: key.name, at: k, value: 'other' });
      else if (next === ':') {
        const value = valueKind(code, skipWs(code, after + 1));
        if (value !== 'false') out.push({ key: key.name, at: k, value });
      }
    }
    k = skipValue(code, Math.max(after, k + 1), limit);
  }
  return limit;
}
