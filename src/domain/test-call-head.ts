/**
 * Head matching for the test-call scan: whether the token after a test name
 * opens an argument list (past type arguments or a tagged-table template),
 * and whether a `(` … `)` span holds a parameter list — a method signature
 * that merely shares the name — rather than arguments. Pure module.
 */

import { skipWs } from './test-option-object.js';

/**
 * End just past a type-argument list opening at `from` (the `<`), or -1 when
 * the span is not a plausible type-argument list. The walk is one linear pass
 * bounded by the text itself, so a long or multi-line type is never cut off.
 * Logical operators (`||`, `&&`, `??`) never appear inside type arguments, so
 * a comparison like `test<min || test>(x)` is rejected; `=>` of a function
 * type is allowed and its `>` does not close the list. Inside the list the
 * `{…}` / `[…]` / `(…)` groups and the angle depth are tracked: `;` separates
 * members of an object type and `=` starts a default inside a group or a
 * nested type-parameter list, so they only reject at the top level, where
 * they mean the `<` was a comparison.
 */
export function typeArgsEnd(code: string, from: number): number {
  let depth = 0;
  let group = 0;
  for (let k = from; k < code.length; k += 1) {
    const c = code.charAt(k);
    if (c === '=' && code.charAt(k + 1) === '>') {
      k += 1; // `=>` inside a function type is not an angle bracket.
    } else if (c === '<') depth += 1;
    else if (c === '>') {
      depth -= 1;
      if (depth === 0) return k + 1;
    } else if ((c === '|' || c === '&' || c === '?') && code.charAt(k + 1) === c) return -1;
    else if (c === '{' || c === '[' || c === '(') group += 1;
    else if (c === '}' || c === ']' || c === ')') group = Math.max(0, group - 1);
    else if ((c === '=' || c === ';') && group === 0 && depth === 1) return -1;
  }
  return -1;
}

/**
 * `close[i]` is the `>` that would pair the `<` at `i` when both were angle
 * brackets (`=>` never counts), or -1 when the `<` has no pair. One stack
 * pass over the whole text replaces the per-candidate search: a `<` with no
 * pair is a comparison, so a repeated `expect(test<limit)` line is rejected
 * in O(1) instead of rescanning to the end of the file.
 */
export function angleClose(code: string): Int32Array {
  const close = new Int32Array(code.length).fill(-1);
  const stack: number[] = [];
  for (let k = 0; k < code.length; k += 1) {
    const c = code.charAt(k);
    if (c === '<') stack.push(k);
    else if (c === '>') {
      const i = stack.pop();
      if (i !== undefined) close[i] = k;
    } else if (c === '=' && code.charAt(k + 1) === '>') k += 1;
  }
  return close;
}

/** Opening `(` of a call after optional type arguments or a tagged-table template. */
export function callOpen(code: string, from: number, close: Int32Array | null): { open: number; tagged: boolean } | undefined {
  let tagged = false;
  let atOpen = from;
  if (code.charAt(atOpen) === '<') {
    // Type arguments sit adjacent to the callee: a space before `<` is a comparison.
    if (close !== null && (close[atOpen] ?? -1) < 0) return undefined;
    atOpen = typeArgsEnd(code, atOpen);
    if (atOpen < 0) return undefined;
    atOpen = skipWs(code, atOpen);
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
 * opened a ternary first (`f(a ? b : c)` is a call) — and `?:` marks an
 * optional parameter. Colons inside a nested `(`/`[`/`{` group belong to
 * arguments, not to the parameter list.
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
      } else if (c === ':' && !ternary) return true;
    }
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
  }
  return false;
}

/**
 * True when a `:` follows the `)` at `close`: a return type, so the head is a
 * method signature, not a call. A `:` after `)` is otherwise only valid as
 * the false branch of a ternary, which needs a `?` before `head` (`?.` and
 * `??` do not count); when no such `?` reaches back to the previous `;`, `{`
 * or `}`, the colon belongs to the signature.
 */
export function returnType(code: string, close: number, head: number): boolean {
  if (code.charAt(skipWs(code, close + 1)) !== ':') return false;
  for (let k = head - 1; k >= 0; k -= 1) {
    const c = code.charAt(k);
    if (c === ';' || c === '{' || c === '}') break;
    if (c !== '?') continue;
    const next = code.charAt(skipWs(code, k + 1));
    if (next !== '.' && next !== '?' && next !== ':' && code.charAt(k - 1) !== '?') return false;
  }
  return true;
}
