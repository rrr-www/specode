/**
 * Conservative site filters for mutant generation. Every helper answers
 * "is this site safe to mutate?" and errs on the side of skipping: a mutant
 * that does not parse (or is equivalent by construction) is always "killed"
 * and inflates the score, so a doubtful site is never emitted.
 * Pure module — no I/O.
 */

const REGEX_PREV_CHARS = new Set([...'(,=:[!&|?{};~^%*+-<>']);
const REGEX_PREV_WORDS =
  /\b(return|typeof|case|do|else|in|of|void|yield|await|delete|throw|new|instanceof)\s*$/;

function prevSignificant(s: string, i: number): number {
  let j = i - 1;
  while (j >= 0 && /\s/.test(s.charAt(j))) j -= 1;
  return j;
}

function regexEnd(s: string, from: number): number {
  let inClass = false;
  for (let i = from; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '\\') {
      i += 1;
    } else if (inClass) {
      if (c === ']') inClass = false;
    } else if (c === '[') {
      inClass = true;
    } else if (c === '/') {
      return i;
    }
  }
  return -1;
}

/**
 * Blank TS/JS regex literals in an already comment/string-masked line.
 * Returns null when a regex literal starts but does not end on the line
 * (the caller then skips the line — it cannot be masked safely).
 */
export function maskRegexLiterals(masked: string): string | null {
  let out = masked;
  let i = 0;
  while (i < out.length) {
    if (out.charAt(i) !== '/') {
      i += 1;
      continue;
    }
    const p = prevSignificant(out, i);
    const isRegex =
      p < 0 || REGEX_PREV_CHARS.has(out.charAt(p)) || REGEX_PREV_WORDS.test(out.slice(0, p + 1));
    if (!isRegex) {
      i += 1;
      continue;
    }
    const end = regexEnd(out, i + 1);
    if (end < 0) return null;
    let stop = end + 1;
    while (stop < out.length && /[a-z]/.test(out.charAt(stop))) stop += 1;
    out = `${out.slice(0, i)}${' '.repeat(stop - i)}${out.slice(stop)}`;
    i = stop;
  }
  return out;
}

/**
 * Relational `<` `>` `<=` `>=` are only mutated when surrounded by single
 * spaces on both sides (`a >= b`). This rejects generics (`Map<K, V>`,
 * `f<T>(x)`), JSX tags, shifts (`>>`, `<<`), compound assignments (`>>=`)
 * and unformatted comparisons alike — the latter are skipped as doubtful.
 */
export function isSafeRelational(masked: string, start: number, tok: string, raw?: string): boolean {
  const before = masked.charAt(start - 1);
  const after = masked.charAt(start + tok.length);
  if (before !== ' ' || after !== ' ') return false;
  // A masked space can be a blanked comment or string (`a <//…`, `a <"…"`):
  // when the raw line is given, the flip must be spaced in the source too.
  if (raw !== undefined && (raw.charAt(start - 1) !== ' ' || raw.charAt(start + tok.length) !== ' ')) {
    return false;
  }
  const p = prevSignificant(masked, start);
  return p >= 0 && !'<>=!&|?:(,'.includes(masked.charAt(p));
}

const DECL_BEFORE_COLON = /(\b(const|let|var|readonly|public|private|protected|static)\s+[\w$]+\??|\(\s*[\w$]+\??|\))\s*:\s*$/;

/**
 * `true`/`false` in a type position (`const a: true = true`,
 * `x: boolean | true`, `Foo<false>`) is a literal type, not a value.
 * Returns false for those (and for property access `obj.true`).
 */
export function isValueBoolean(masked: string, start: number, tok: string): boolean {
  const before = masked.slice(0, start);
  const after = masked.slice(start + tok.length);
  if (/\.\s*$/.test(before) || /\?\.\s*$/.test(before)) return false;
  if (/(^|[^|])\|\s*$/.test(before) || /(^|[^&])&\s*$/.test(before)) return false;
  if (/^\s*\|(?!\|)/.test(after) || /^\s*&(?!&)/.test(after)) return false;
  if (/<\s*$/.test(before) || /^\s*>(?!=)/.test(after)) return false;
  if (/^\s*=(?![=>])/.test(after)) return false;
  if (/:\s*$/.test(before)) {
    if (DECL_BEFORE_COLON.test(before) && !/\?(?![:.?])/.test(before)) return false;
  }
  return true;
}

function bracketBalance(s: string): number {
  let n = 0;
  for (const c of s) {
    if (c === '(' || c === '[' || c === '{') n += 1;
    else if (c === ')' || c === ']' || c === '}') n -= 1;
  }
  return n;
}

const DANGLING_END = /[-+*/%=<>&|^!~?:,.([{\\]$/;
const CONTINUATION_START = /^[-+*/%=<>&|^?:.,]/;
const PY_DANGLING_WORD = /\b(and|or|not|in|is|if|else|lambda)$/;

/**
 * True when the `return` statement on this masked line is complete on its
 * own (balanced brackets, no dangling operator, next line does not
 * continue it). `return (` / `return {` / `return a &&` are never complete.
 * Also false when the line is the body of a brace-less `if (...)`/`else`,
 * where blanking it would capture the next statement.
 */
export function isCompleteReturn(
  masked: string,
  prevMasked: string | undefined,
  nextMasked: string | undefined,
  lang: 'typescript' | 'python',
): boolean {
  const body = masked.trim();
  if (bracketBalance(body) !== 0) return false;
  const prev = (prevMasked ?? '').trim();
  if (lang === 'typescript') {
    if (/\)$|\belse$/.test(prev)) return false;
    if (body.endsWith(';')) return true;
  } else if (prev.endsWith('\\')) {
    return false;
  }
  if (DANGLING_END.test(body)) return false;
  if (lang === 'python' && PY_DANGLING_WORD.test(body)) return false;
  const next = (nextMasked ?? '').trim();
  return !CONTINUATION_START.test(next);
}

/** Lines that open a type-only block (`interface X {`, `type X = {`). */
export const TS_TYPE_BLOCK_START =
  /^\s*(export\s+)?(default\s+)?(declare\s+)?(interface|type\s+[\w$]+|enum|const\s+enum)\b/;

/** Net `{` minus `}` on a masked line (for type-block tracking). */
export function braceDelta(masked: string): number {
  let n = 0;
  for (const c of masked) {
    if (c === '{') n += 1;
    else if (c === '}') n -= 1;
  }
  return n;
}

const OPERAND_END = /[\w$)\]'"`]/;
const KEYWORD_BEFORE =
  /(?:^|[^\w$.])(?:function|return|typeof|void|delete|await|yield|case|throw|new|in|of|instanceof|else|do|export|import|from|as|not|and|or|is|lambda|if|elif)$/;
// `static * m()` / `async * m()` declare generator METHODS: the `*` is part
// of the declaration, not an operator. Only when what follows is a method
// name plus `(` — a value (`async * 2`) or a property (`obj.static * 2`) is
// still a real multiplication.
const GEN_METHOD_BEFORE = /(?:^|[^\w$.])(?:static|async)$/;
const GEN_METHOD_AFTER = /^\s*[A-Za-z_$][\w$]*\s*\(/;

/**
 * A single `+ - * / %` is mutated only as a formatted BINARY operator
 * (`a * b`): one space on each side and an operand right before it. This
 * rejects unary signs (`-y`, `= - y`), increments, compound assignments,
 * exponent and floor division (the caller passes whole operator runs, so
 * `**`, `//`, `+=` never reach here as one char), spreads, `*args`, and
 * `export * from` / `yield *` / `function * gen` (keyword before the operator;
 * a property named like one, `cart.of * qty`, is an operand).
 */
export function isBinaryArithmetic(masked: string, start: number, tok: string, raw?: string): boolean {
  if (tok.length !== 1) return false;
  if (masked.charAt(start - 1) !== ' ' || masked.charAt(start + 1) !== ' ') return false;
  // As in isSafeRelational: masked whitespace may be a blanked comment or
  // string, so the raw line (when given) must show real spaces too.
  if (raw !== undefined && (raw.charAt(start - 1) !== ' ' || raw.charAt(start + 1) !== ' ')) return false;
  const p = prevSignificant(masked, start);
  if (p < 0 || !OPERAND_END.test(masked.charAt(p))) return false;
  const before = masked.slice(0, p + 1);
  if (KEYWORD_BEFORE.test(before)) return false;
  if (GEN_METHOD_BEFORE.test(before) && GEN_METHOD_AFTER.test(masked.slice(start + 1))) return false;
  return true;
}
