/**
 * Names a parameter list actually binds, read from masked TS/JS code (literal
 * contents blanked). Simple parameters, rest parameters and the targets of
 * object / array destructuring are bindings; type annotations, default values,
 * destructuring keys and computed keys are not. TS parameter modifiers
 * (`private readonly x`) are skipped. No AST: unreadable input yields fewer
 * names, never invented ones beyond the parameter heads.
 * Pure module.
 */

const IDENT_RE = /[\w$]+/y;
const MODIFIERS = new Set(['public', 'private', 'protected', 'readonly', 'override']);
const OPEN = '([{';
const CLOSE = ')]}';

function skipWs(s: string, i: number): number {
  while (i < s.length && /\s/.test(s.charAt(i))) i += 1;
  return i;
}

function identAt(s: string, i: number): string | null {
  IDENT_RE.lastIndex = i;
  return IDENT_RE.exec(s)?.[0] ?? null;
}

/**
 * Index of the first character in `stops` at bracket depth 0, or of an
 * unmatched closing bracket. With `angles`, `<…>` nest as well (a type:
 * `Map<K, V>`), and `=>` neither stops nor closes.
 */
function skipTo(s: string, i: number, stops: string, angles: boolean): number {
  let depth = 0;
  for (; i < s.length; i += 1) {
    const c = s.charAt(i);
    if (angles && c === '=' && s.charAt(i + 1) === '>') {
      i += 1;
    } else if (OPEN.includes(c) || (angles && c === '<')) {
      depth += 1;
    } else if (CLOSE.includes(c) || (angles && c === '>')) {
      if (depth === 0) return i;
      depth -= 1;
    } else if (depth === 0 && stops.includes(c)) {
      return i;
    }
  }
  return i;
}

/** Index just past the bracket group opening at `i`. */
function skipGroup(s: string, i: number): number {
  const end = skipTo(s, i + 1, '', false);
  return Math.min(s.length, end + 1);
}

/** Read a binding target (name, `{…}` or `[…]` pattern) at `i`; returns the index after it. */
function target(s: string, i: number, out: Set<string>): number {
  i = skipWs(s, i);
  if (s.startsWith('...', i)) i = skipWs(s, i + 3);
  const c = s.charAt(i);
  if (c === '{') return objectPattern(s, i + 1, out);
  if (c === '[') return arrayPattern(s, i + 1, out);
  const id = identAt(s, i);
  if (id === null) return i;
  out.add(id);
  return i + id.length;
}

/** Past an optional `= default` at `i` (inside a pattern: up to `,` or the closing bracket). */
function skipDefault(s: string, i: number): number {
  i = skipWs(s, i);
  return s.charAt(i) === '=' ? skipTo(s, i + 1, ',', false) : i;
}

/** Elements of an array pattern starting after `[`; returns the index after `]`. */
function arrayPattern(s: string, i: number, out: Set<string>): number {
  while (i < s.length) {
    i = skipWs(s, i);
    const c = s.charAt(i);
    if (c === ']') return i + 1;
    if (c !== ',') i = skipDefault(s, target(s, i, out));
    i = skipTo(s, i, ',', false);
    if (s.charAt(i) !== ',') return Math.min(s.length, i + 1);
    i += 1;
  }
  return i;
}

/** Members of an object pattern starting after `{`; returns the index after `}`. */
function objectPattern(s: string, i: number, out: Set<string>): number {
  while (i < s.length) {
    i = skipWs(s, i);
    const c = s.charAt(i);
    if (c === '}') return i + 1;
    if (s.startsWith('...', i)) {
      i = target(s, i, out);
    } else if (c !== ',') {
      const key = c === '[' ? null : identAt(s, i);
      const after = c === '[' ? skipGroup(s, i) : c === '"' || c === "'" ? s.indexOf(c, i + 1) + 1 || s.length : i + (key?.length ?? 1);
      const k = skipWs(s, after);
      if (s.charAt(k) === ':') i = target(s, k + 1, out);
      else {
        if (key !== null && !/^\d/.test(key)) out.add(key);
        i = k;
      }
      i = skipDefault(s, i);
    }
    i = skipTo(s, i, ',', false);
    if (s.charAt(i) !== ',') return Math.min(s.length, i + 1);
    i += 1;
  }
  return i;
}

/** Names bound by the parameter list `params` (the text between the parentheses). */
export function paramBindings(params: string): Set<string> {
  const out = new Set<string>();
  let i = 0;
  while (i < params.length) {
    i = skipWs(params, i);
    for (let id = identAt(params, i); id !== null && MODIFIERS.has(id); id = identAt(params, i)) {
      const next = skipWs(params, i + id.length);
      if (identAt(params, next) === null && !'{['.includes(params.charAt(next) || ',')) break;
      i = next;
    }
    i = skipWs(params, target(params, i, out));
    if (params.charAt(i) === '?') i = skipWs(params, i + 1);
    if (params.charAt(i) === ':') i = skipTo(params, i + 1, ',=', true);
    if (params.charAt(i) === '=') i = skipTo(params, i + 1, ',', false);
    const comma = skipTo(params, i, ',', false);
    if (comma >= params.length || params.charAt(comma) !== ',') break;
    i = comma + 1;
  }
  return out;
}
