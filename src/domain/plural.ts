/** English count agreement for user-facing text: `noun(1,'file')` → 'file'. */
export function noun(n: number, one: string, many = `${one}s`): string {
  return n === 1 ? one : many;
}

/** `plural(3, 'file')` → '3 files'; `plural(1, 'branch', 'branches')` → '1 branch'. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${noun(n, one, many)}`;
}
