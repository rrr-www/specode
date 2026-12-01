/**
 * `suggestName` — the pure did-you-mean matcher behind the CLI's typo hints.
 * The comparison is a bounded, case-insensitive edit distance: at most two
 * edits still counts as a typo worth suggesting; anything farther returns
 * undefined so the caller can show the full list instead of a misleading
 * guess. The first candidate in the given order wins a tie, which keeps the
 * answer deterministic.
 */

/** At most this many edits still counts as a typo worth suggesting. */
const MAX_EDITS = 2;

/**
 * Levenshtein distance between `a` and `b`, early-exited as soon as the
 * distance can no longer fit within `cap` (returns cap + 1 in that case).
 * Callers pass `cap` below the current best distance, so ties and worse
 * candidates cost almost nothing to rule out.
 */
function editDistance(a: string, b: string, cap: number): number {
  if (cap < 0 || Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        (prev[j] ?? 0) + 1,
        (cur[j - 1] ?? 0) + 1,
      );
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > cap) return cap + 1;
    prev = cur;
  }
  return prev[b.length] ?? cap + 1;
}

/**
 * Closest candidate within MAX_EDITS edits of `input` (case-insensitive), or
 * undefined when nothing is close enough — including empty input and an
 * empty candidate list.
 */
export function suggestName(input: string, candidates: readonly string[]): string | undefined {
  const typed = input.trim().toLowerCase();
  if (typed === '') return undefined;
  let best: string | undefined;
  let bestDistance = MAX_EDITS + 1;
  for (const candidate of candidates) {
    const distance = editDistance(typed, candidate.toLowerCase(), bestDistance - 1);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}
