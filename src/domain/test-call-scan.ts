/**
 * One linear pass over masked TS/JS code that finds test/suite calls and the
 * options objects that disable them. Escape-hatch detection and the live test
 * counter both read this result, so "this call is disabled through its
 * options" is decided in exactly one place.
 * `code` is masked (literal contents blanked, same offsets as `raw`); quoted
 * and computed keys are read back from `raw`.
 * Pure module.
 */

import { at } from './types.js';
import { arrowFollows, optionObjectStart, readObject, skipWs } from './test-option-object.js';
import type { OptionHit } from './test-option-object.js';

export type { OptionHit } from './test-option-object.js';

export interface TestCall {
  /** `it`, `test`, `describe`, … (the receiver name). */
  readonly name: string;
  /** Member chain after the name (`['concurrent', 'each']`). */
  readonly mods: readonly string[];
  /** Offset of the name. */
  readonly head: number;
  /** Offset of the first `(`. */
  readonly open: number;
  /** Offset just past the last chained `)` (end of text while unclosed). */
  end: number;
  /** A function/method definition that merely shares the name. */
  decl: boolean;
  /** Disabling option keys found in an argument position after the first. */
  readonly hits: OptionHit[];
}

export interface TestCallScan {
  /** In source order of `head`. */
  readonly calls: readonly TestCall[];
  /** Unmistakable trailing option objects whose call head is not in the text. */
  readonly orphans: readonly OptionHit[];
}

const HEAD_RE = /(?<![\w$.#])(it|test|describe|suite|context|bench|xit|xtest|xdescribe)((?:\s*\.\s*[\w$]+)*)(?=\s*(?:[<(`]))/g;
/** Names that are also ordinary function names: their options need extra evidence. */
const GENERIC = new Set(['suite', 'context', 'bench']);
/** Members whose first call takes a table or a condition; the test call is the chained one. */
const CURRIED = new Set(['each', 'for', 'skipIf', 'runIf']);
const DECL_BEFORE = /(?<![\w$.])function\s*\*?\s*$/;
/** `)(` or `).each(` on the same line: the next call continues the same test call. */
const CHAIN_RE = /[ \t]*(?:\.\s*[\w$]+[ \t]*)*\(/y;
/** A body right after the parameter list (optionally a return type): a method definition, not a call. */
const BODY_RE = /[ \t]*(?::[ \t]*[\w$.<>[\], |]+?)?[ \t]*\{/y;

interface Frame {
  readonly call: TestCall | null;
  /** Arguments of this paren may be test options. */
  readonly options: boolean;
  readonly literalTitle: boolean;
}

const strictValue = (h: OptionHit): boolean => h.value === 'true' || (h.value === 'string' && h.key !== 'only');

/**
 * `suite(name, { skip: 1 })` and `context(app, { only: 'GET' })` are ordinary
 * calls far more often than tests: on those names an option counts only with
 * a literal title or an unmistakable value.
 */
const accepted = (f: Frame, h: OptionHit): boolean => !GENERIC.has(f.call?.name ?? '') || f.literalTitle || strictValue(h);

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
function typeArgsEnd(code: string, from: number): number {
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

/** Opening `(` of a call after optional type arguments or a tagged-table template. */
function callOpen(code: string, from: number): { open: number; tagged: boolean } | undefined {
  let tagged = false;
  let atOpen = from;
  if (code.charAt(atOpen) === '<') {
    // Type arguments sit adjacent to the callee: a space before `<` is a comparison.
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

function collectHeads(code: string): Map<number, { call: TestCall; curried: boolean }> {
  const heads = new Map<number, { call: TestCall; curried: boolean }>();
  for (const m of code.matchAll(HEAD_RE)) {
    if (DECL_BEFORE.test(code.slice(Math.max(0, m.index - 16), m.index))) continue;
    const mods = at(m, 2)
      .split('.')
      .map((s) => s.trim())
      .filter((s) => s !== '');
    const head = callOpen(code, m.index + m[0].length);
    if (head === undefined) continue;
    const call: TestCall = { name: at(m, 1), mods, head: m.index, open: head.open, end: code.length, decl: false, hits: [] };
    heads.set(head.open, { call, curried: !head.tagged && CURRIED.has(mods[mods.length - 1] ?? '') });
  }
  return heads;
}

/** Option hits of the argument starting at `from` (none unless it is an object literal). */
function argumentHits(code: string, raw: string, from: number): { hits: OptionHit[]; end: number } {
  const hits: OptionHit[] = [];
  const start = optionObjectStart(code, from);
  if (start.at < 0) return { hits, end: from };
  const end = readObject(code, raw, start.at, hits, 0);
  // `({ skip }) => …` is a callback's parameter list, not an options object.
  if (start.parens && arrowFollows(code, end)) return { hits: [], end };
  return { hits, end };
}

export function scanTestCalls(code: string, raw: string): TestCallScan {
  const heads = collectHeads(code);
  const orphans: OptionHit[] = [];
  const stack: Frame[] = [];
  let chain: { open: number; call: TestCall } | null = null;
  for (let k = 0; k < code.length; k += 1) {
    const c = code.charAt(k);
    if (c === '(') {
      const head = heads.get(k);
      const call = head?.call ?? (chain !== null && chain.open === k ? chain.call : null);
      if (call !== null) call.end = code.length;
      const first = code.charAt(skipWs(code, k + 1));
      stack.push({ call, options: call !== null && head?.curried !== true, literalTitle: first === "'" || first === '"' || first === '`' });
    } else if (c === '[' || c === '{') {
      stack.push({ call: null, options: false, literalTitle: false });
    } else if (c === ')' || c === ']' || c === '}') {
      const f = stack.pop();
      if (f === undefined || f.call === null || c !== ')') continue;
      f.call.end = k + 1;
      CHAIN_RE.lastIndex = k + 1;
      const next = CHAIN_RE.exec(code);
      chain = next === null ? null : { open: k + next[0].length, call: f.call };
      BODY_RE.lastIndex = k + 1;
      if (next === null && BODY_RE.test(code)) f.call.decl = true;
    } else if (c === ',') {
      const f = stack[stack.length - 1];
      if (f === undefined) {
        // Call head not in the text: only `…, { skip: true })` closing the call counts.
        const arg = argumentHits(code, raw, k + 1);
        if (code.charAt(skipWs(code, arg.end)) === ')') orphans.push(...arg.hits.filter(strictValue));
      } else if (f.call !== null && f.options) {
        f.call.hits.push(...argumentHits(code, raw, k + 1).hits.filter((h) => accepted(f, h)));
      }
    }
  }
  return { calls: [...heads.values()].map((h) => h.call), orphans };
}

/** Members that disable a test or make it conditional. */
export function isDisablingModifier(mod: string): boolean {
  return mod.startsWith('skip') || mod === 'todo' || mod === 'fixme' || mod === 'runIf';
}

/** The call never runs unconditionally: x-prefixed, a disabling member, or a disabling option. */
export function isDisabledCall(call: TestCall): boolean {
  return call.name.startsWith('x') || call.mods.some(isDisablingModifier) || call.hits.some((h) => h.key !== 'only');
}

/** A key can only be spelled with one of these in the original text (literally or through an escape). */
export const OPTION_KEY_TEXT = /skip|only|todo|\\[ux]/;

/**
 * True when a test-option hatch (`skip` / `only` / `todo` key) sits in
 * `[from, to)`. Text from `to` on is lookahead: it is read only to learn the
 * value of a key that ends the scanned line (`skip:` / `false` on the next
 * line), never reported itself. Callers prefilter the text from `from` on
 * with OPTION_KEY_TEXT.
 */
export function hasOptionHatch(code: string, raw: string, from: number, to = code.length): boolean {
  const inLine = (h: OptionHit): boolean => h.at >= from && h.at < to;
  const scan = scanTestCalls(code, raw);
  return scan.orphans.some(inLine) || scan.calls.some((c) => !c.decl && c.hits.some(inLine));
}
