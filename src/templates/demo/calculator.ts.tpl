// specode demo — a tiny implementation with a deliberate sharp edge.
//
// divide() does not guard division by zero: nothing in the spec pins what
// should happen there yet. That gap is yours to close in exercise 4 of
// specode-demo/README.md — you decide the behavior, you write the spec,
// and the lock makes the decision stick.

/** Add two numbers. */
export function add(a: number, b: number): number {
  return a + b;
}

/** Divide a by b. What should happen when b is 0? The spec is silent — so far. */
export function divide(a: number, b: number): number {
  return a / b;
}
