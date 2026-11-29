/**
 * Persistent stack for the nesting the TS/JS masker carries (templates, JSX
 * frames, parens). Nodes are never mutated: push and pop are O(1) and share
 * the whole tail, so a forked reading pays nothing for the depth it inherits —
 * copying the arrays per fork made pathological lines superlinear. Pure module.
 */

export interface Nest<T> {
  readonly top: T;
  readonly size: number;
  readonly rest: Nest<T> | undefined;
}

export function nestPush<T>(nest: Nest<T> | undefined, top: T): Nest<T> {
  return { top, size: (nest?.size ?? 0) + 1, rest: nest };
}

/** The stack without its top; popping the empty stack stays empty. */
export function nestPop<T>(nest: Nest<T> | undefined): Nest<T> | undefined {
  return nest?.rest;
}

/** Same stack with a different top element. */
export function nestSetTop<T>(nest: Nest<T>, top: T): Nest<T> {
  return top === nest.top ? nest : { top, size: nest.size, rest: nest.rest };
}

/**
 * Same elements, compared from the top. Equal stacks usually ARE the same
 * nodes (a fork shares them until a reading pushes), so the reference fast
 * path decides almost every call in O(1).
 */
export function sameNest<T>(a: Nest<T> | undefined, b: Nest<T> | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.size !== b.size) return false;
  let x: Nest<T> | undefined = a;
  let y: Nest<T> | undefined = b;
  while (x !== undefined && y !== undefined) {
    if (x === y) return true;
    if (x.top !== y.top) return false;
    x = x.rest;
    y = y.rest;
  }
  return x === y;
}
