/**
 * Head matching for the test-call scan: whether the token after a test name
 * opens an argument list (past type arguments or a tagged-table template),
 * and whether a `(` … `)` span holds a parameter list — a method signature
 * that merely shares the name — rather than arguments. Pure module.
 */

import { skipWs } from './test-option-object.js';

const isWs = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\r';

/**
 * One lexical pass over the text answering every type-argument question the
 * scan can ask, so no candidate ever rescans a shared range:
 * - `close[i]` pairs each `<` with the `>` that would close it if both were
 *   angle brackets (a `>` right after `=` is `=>` and counts as neither),
 *   else -1. A `<` with no pair is a comparison — rejected without a rescan.
 * - `depth[k]` is the angle depth after `k`: a `=`/`;` at `p` is top level
 *   for the candidate opening at `i` exactly when `depth[p] === depth[i]`.
 * - `low[k]` is the last position before `k` whose `()[]{}` balance is
 *   strictly lower; the `=`/`;` sits outside every group of the candidate at
 *   `i` exactly when `low[p] < i` (its balance is then a running minimum).
 * - `hard[k]` is the next `||`/`&&`/`??` start — logical operators never
 *   appear inside type arguments at any depth — and `soft[k]` the next
 *   `=`/`;` position (`=` of `=>` excluded).
 */
export interface AngleScan {
  readonly close: Int32Array;
  readonly depth: Int32Array;
  readonly low: Int32Array;
  readonly hard: Int32Array;
  readonly soft: Int32Array;
}

export function angleScan(code: string): AngleScan {
  const n = code.length;
  const close = new Int32Array(n).fill(-1);
  const depth = new Int32Array(n);
  const low = new Int32Array(n).fill(-1);
  const hard = new Int32Array(n);
  const soft = new Int32Array(n);
  const angles: number[] = [];
  const lower: number[] = [];
  const balance = new Int32Array(n);
  let d = 0;
  let g = 0;
  for (let k = 0; k < n; k += 1) {
    const c = code.charAt(k);
    if (c === '<') {
      angles.push(k);
      d += 1;
    } else if (c === '>' && code.charAt(k - 1) !== '=') {
      const i = angles.pop();
      if (i !== undefined) close[i] = k;
      d -= 1;
    }
    depth[k] = d;
    if (c === '(' || c === '[' || c === '{') g += 1;
    else if (c === ')' || c === ']' || c === '}') g -= 1;
    balance[k] = g;
    while (lower.length > 0 && (balance[lower[lower.length - 1] ?? k] ?? g) >= g) lower.pop();
    low[k] = lower.length === 0 ? -1 : lower[lower.length - 1] ?? -1;
    lower.push(k);
  }
  let nextHard = n;
  let nextSoft = n;
  for (let k = n - 1; k >= 0; k -= 1) {
    hard[k] = nextHard;
    soft[k] = nextSoft;
    const c = code.charAt(k);
    if ((c === '|' || c === '&' || c === '?') && code.charAt(k + 1) === c) nextHard = k;
    if ((c === '=' && code.charAt(k + 1) !== '>') || c === ';') nextSoft = k;
  }
  return { close, depth, low, hard, soft };
}

/**
 * End just past a type-argument list opening at `from` (the `<`), or -1 when
 * the span is not a plausible type-argument list, all out of `scan`: the `<`
 * must pair with a `>` (`close`), no `||`/`&&`/`??` may sit inside (`hard`),
 * and a `=`/`;` rejects only at the candidate's own top level — `depth` for
 * the angle nesting, `low` for the group floor. So `test<a = b>(c)` and
 * `test<a; b>(c)` are comparisons, while `test<{a: () => T; b: U}>(c)` and
 * `test<<T = K>(x: T) => void>(c)` count.
 */
function typeArgsEnd(code: string, from: number, scan: AngleScan): number {
  const close = scan.close[from] ?? -1;
  if (close < 0 || (scan.hard[from] ?? code.length) < close) return -1;
  for (let p = scan.soft[from] ?? code.length; p < close; p = scan.soft[p] ?? code.length) {
    if (scan.depth[p] === scan.depth[from] && (scan.low[p] ?? -1) < from) return -1;
  }
  return close + 1;
}

/** Opening `(` of a call after optional type arguments or a tagged-table template. */
export function callOpen(code: string, from: number, scan: AngleScan | null): { open: number; tagged: boolean } | undefined {
  let tagged = false;
  let atOpen = from;
  if (code.charAt(atOpen) === '<') {
    // Type arguments sit adjacent to the callee: a space before `<` is a comparison.
    if (scan === null) return undefined;
    const close = scan.close[atOpen] ?? -1;
    if (close < 0) return undefined;
    // A comparison can pair with a far `>`: only a call or a tagged table can follow.
    const after = code.charAt(skipWs(code, close + 1));
    if (after !== '(' && after !== '`') return undefined;
    const end = typeArgsEnd(code, atOpen, scan);
    if (end < 0) return undefined;
    atOpen = skipWs(code, end);
  } else {
    atOpen = skipWs(code, atOpen);
  }
  if (code.charAt(atOpen) === '`') {
    const end = code.indexOf('`', atOpen + 1);
    if (end < 0) return undefined;
    tagged = true;
    atOpen = skipWs(code, end + 1);
  }
  return code.charAt(atOpen) === '(' ? { open: atOpen, tagged } : undefined;
}

/**
 * True when the `(`…`)` span between `open` and `close` holds a parameter
 * list, so the head is a method signature, not a call. A `:` at the top level
 * of a comma-separated segment is a parameter annotation — unless a `?`
 * opened a ternary first (`f(a ? b : c)` is a call), or it follows a `)` so
 * it is the return type of an arrow passed as an argument (`(): void => {}`),
 * or it is an optional `?:`. Colons inside a nested `(`/`[`/`{` group belong
 * to arguments, not to the parameter list.
 */
export function paramAnnotation(code: string, open: number, close: number): boolean {
  let depth = 0;
  let ternary = false;
  for (let k = open + 1; k < close; k += 1) {
    const c = code.charAt(k);
    if (depth === 0) {
      if (c === ',') ternary = false;
      else if (c === '?') {
        if (code.charAt(skipWs(code, k + 1)) !== ':') ternary = true;
      } else if (c === ':' && !ternary) {
        let p = k - 1;
        while (isWs(code.charAt(p))) p -= 1;
        if (code.charAt(p) !== ')') return true;
      }
    }
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
  }
  return false;
}

/**
 * True when a `:` follows the `)` at `close`: a return type, so the head is a
 * method signature, not a call. A `:` after `)` is otherwise only valid as
 * the false branch of a ternary, which needs a `?` before `head` (`?.`, `??`
 * and `?:` do not count). The lookback skips balanced `()`/`[]`/`{}` spans —
 * a closed callback body belongs to an earlier argument, not to the current
 * expression — so a `:` after `)` in a nested conditional still reaches its
 * `?`; an unclosed `(`/`[`/`{`, a `;`, or the start of the text ends it.
 */
export function returnType(code: string, close: number, head: number): boolean {
  if (code.charAt(skipWs(code, close + 1)) !== ':') return false;
  let depth = 0;
  for (let k = head - 1; k >= 0; k -= 1) {
    const c = code.charAt(k);
    if (c === ')' || c === ']' || c === '}') depth += 1;
    else if (c === '(' || c === '[' || c === '{') {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth === 0) {
      if (c === ';') break;
      if (c === '?') {
        const next = code.charAt(skipWs(code, k + 1));
        if (next !== '.' && next !== '?' && next !== ':' && code.charAt(k - 1) !== '?') return false;
      }
    }
  }
  return true;
}
