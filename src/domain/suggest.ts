/**
 * "Did you mean" suggestion: the closest known name to a mistyped command or
 * option, by Levenshtein distance. Deliberately conservative — a hint is
 * printed only at distance ≤ 2 AND strictly below the longer word's length,
 * so `a` → `ci` (a guess, not a typo) stays silent. Deterministic: smallest
 * distance, ties broken lexicographically, never by candidate order.
 */

const MAX_DISTANCE = 2;

/** Levenshtein distance — iterative two-row; names here are ≤ ~20 chars. */
function editDistance(a: string, b: string): number {
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (cur[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length] ?? 0;
}

/** Closest candidate to `input`, or null when nothing is plausibly meant. */
export function suggestName(input: string, candidates: readonly string[]): string | null {
  let best: string | null = null;
  let bestDist = Infinity;
  for (const c of candidates) {
    const d = editDistance(input, c);
    if (d < bestDist || (d === bestDist && best !== null && c < best)) {
      best = c;
      bestDist = d;
    }
  }
  if (best === null || bestDist > MAX_DISTANCE) return null;
  if (bestDist >= Math.max(input.length, best.length)) return null;
  return best;
}
