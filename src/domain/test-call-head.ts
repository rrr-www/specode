/**
 * Head matching for the test-call scan: whether the token after a test name
 * opens an argument list (past type arguments or a tagged-table template),
 * and whether a `(` … `)` span holds a parameter list — a method signature
 * that merely shares the name — rather than arguments. Pure module.
 */

import { skipWs } from './test-option-object.js';

const isWs = (c: string): boolean => /\s/u.test(c);

/**
 * One lexical pass resolving every `<` to the end just past its
 * type-argument list, or -1, so no candidate ever rescans a shared range:
 * - `<`s stack in order and a `>` pops the innermost one (a `>` right after
 *   `=` is `=>` and counts as neither). The pair closes the `<`'s span.
 * - A `||`/`&&`/`??` rejects every still-open `<`: logical operators never
 *   sit inside type arguments at any depth.
 * - A `=`/`;` (`=` of `=>` excluded) rejects every still-open `<` for which
 *   it sits at that candidate's own top level — same angle depth `d`, and
 *   outside every group: `low`, the last position whose `()[]{}` balance is
 *   strictly lower, before the `<`. So `test<a = b>(c)` and `test<a; b>(c)`
 *   are comparisons, while `test<{a: () => T; b: U}>(c)` and
 *   `test<<T = K>(x: T) => void>(c)` count.
 * Buckets index open `<`s by angle depth so each separator reaches exactly
 * the candidates it invalidates; every `<` resolves once.
 */
export function angleScan(code: string): Int32Array {
  const n = code.length;
  const end = new Int32Array(n).fill(-1);
  const balance = new Int32Array(n);
  const angles: number[] = [];
  const lower: number[] = [];
  const open = new Set<number>();
  const buckets = new Map<number, number[]>();
  let d = 0;
  let g = 0;
  for (let k = 0; k < n; k += 1) {
    const c = code.charAt(k);
    if (c === '<') {
      angles.push(k);
      d += 1;
      open.add(k);
      const bucket = buckets.get(d);
      if (bucket === undefined) buckets.set(d, [k]);
      else bucket.push(k);
    } else if (c === '>' && code.charAt(k - 1) !== '=') {
      const i = angles.pop();
      if (i !== undefined && open.delete(i)) end[i] = k + 1;
      const bucket = buckets.get(d);
      if (bucket !== undefined && bucket[bucket.length - 1] === i) bucket.pop();
      d -= 1;
    }
    if (c === '(' || c === '[' || c === '{') g += 1;
    else if (c === ')' || c === ']' || c === '}') g -= 1;
    balance[k] = g;
    while (lower.length > 0 && (balance[lower[lower.length - 1] ?? k] ?? g) >= g) lower.pop();
    const lowK = lower.length === 0 ? -1 : (lower[lower.length - 1] ?? -1);
    lower.push(k);
    if (c === ';' || (c === '=' && code.charAt(k + 1) !== '>')) {
      const bucket = buckets.get(d);
      while (bucket !== undefined && bucket.length > 0 && (bucket[bucket.length - 1] ?? -1) > lowK) {
        open.delete(bucket.pop() ?? -1);
      }
    } else if ((c === '|' || c === '&' || c === '?') && code.charAt(k + 1) === c) {
      open.clear();
    }
  }
  return end;
}

/** Opening `(` of a call after optional type arguments or a tagged-table template. */
export function callOpen(code: string, from: number, scan: Int32Array | null): { open: number; tagged: boolean } | undefined {
  let tagged = false;
  let atOpen = from;
  if (code.charAt(atOpen) === '<') {
    // Type arguments sit adjacent to the callee: a space before `<` is a comparison.
    if (scan === null) return undefined;
    const end = scan[atOpen] ?? -1;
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
 * the false branch of a ternary, which needs a `?` that is not already
 * claimed (`?.`, `??` and `?:` do not count). The lookback skips balanced
 * `()`/`[]`/`{}` spans — a closed callback body belongs to an earlier
 * argument — and tracks the ternary pairing at this level: each `:` is
 * claimed by the next unclaimed `?` to its left, so a `?` that already owns
 * a conditional type or an inner ternary's `:` cannot reach the colon after
 * `)`; an unclaimed `?` can. A `:` that introduces an arrow's return type
 * (`(): T =>`) never joins that pairing — it is spotted by the `=>` already
 * passed on this level together with the parameter list right before it.
 * An `=>` whose own parameter list sits between it and the `:` (`? P :
 * () => x`) belongs to a nested arrow, so its `:` stays in the pairing.
 * An unclosed `(`/`[`/`{`, a `;`, or the start of the text ends it.
 */
export function returnType(code: string, close: number, head: number): boolean {
  if (code.charAt(skipWs(code, close + 1)) !== ':') return false;
  let depth = 0;
  let pending = 0;
  let arrow = false;
  for (let k = head - 1; k >= 0; k -= 1) {
    const c = code.charAt(k);
    if (c === ')' || c === ']' || c === '}') depth += 1;
    else if (c === '(' || c === '[' || c === '{') {
      if (depth === 0) break;
      depth -= 1;
      if (depth === 0 && arrow && c === '(' && code.charAt(skipWs(code, k + 1)) === ')') arrow = false;
    } else if (depth === 0) {
      if (c === ';') break;
      if (c === ':') {
        let p = k - 1;
        while (isWs(code.charAt(p))) p -= 1;
        if (arrow && code.charAt(p) === ')') arrow = false;
        else pending += 1;
      } else if (c === '>' && code.charAt(k - 1) === '=') arrow = true;
      else if (c === '?') {
        const next = code.charAt(skipWs(code, k + 1));
        if (next !== '.' && next !== '?' && next !== ':' && code.charAt(k - 1) !== '?') {
          if (pending === 0) return false;
          pending -= 1;
        }
      }
    }
  }
  return true;
}
