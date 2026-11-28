/**
 * Escape-hatch signatures, matched against masked code (string/regex literal
 * contents and comments blanked) or against comment text. This file is
 * detection data: it necessarily spells the signatures it detects.
 * Pure module.
 */

import type { EscapeHatchRule } from './config.js';
import { afterCast, closesGroup, computedSkipKey, inConditionalType, inTypeParams, tupleInTypePosition } from './escape-hatch-context.js';
import { OPTION_KEY_TEXT, hasOptionHatch } from './test-call-scan.js';

export interface PatternDef {
  readonly rule: EscapeHatchRule;
  /** Must carry the `g` flag (all matches are enumerated). Absent when `scan` decides. */
  readonly re?: RegExp;
  /**
   * Structural scanner used instead of `re`: true when a hit lies in
   * `[from, to)` of the masked `code` (`raw` is the original, same offsets).
   * Text from `to` on is the following added lines, read as lookahead only.
   */
  readonly scan?: (code: string, raw: string, from: number, to: number) => boolean;
  /** Prefilter for `scan`, tested against the original line (a quoted key is masked in the code). */
  readonly rawHint?: RegExp;
  /** true → match against comment region; false → against masked code. */
  readonly comment: boolean;
  /** TypeScript-only (type-assertion syntax); skipped for plain JS files. */
  readonly tsOnly?: boolean;
  /**
   * Extra check at the match: against the ORIGINAL text (masked and original
   * share offsets) for signatures whose key sits inside a string literal, or
   * against the masked `region` for signatures that depend on bracket structure.
   */
  readonly confirm?: (original: string, match: RegExpExecArray, region: string) => boolean;
  /** Cheap prefilter: the scanned text must contain one of these substrings to be worth matching. */
  readonly hint: readonly string[];
  readonly label: string;
  readonly why: string;
  readonly fix: string;
}

const W = {
  type: 'It weakens the type system and hides defects the spec cannot see.',
  lint: 'It suppresses lint checks locally instead of fixing the root cause.',
  test: 'It silently disables or narrows tests, weakening the executable spec.',
  tautology: 'An assertion that is always true passes without checking any behaviour.',
};
const F = {
  type: 'Give the value a precise type (or `unknown` plus narrowing) instead of bypassing the checker.',
  lint: 'Fix the underlying lint issue and delete the suppression comment.',
  test: 'Remove the skip/focus modifier so the test runs unconditionally, fixing the test if it fails.',
  tautology: 'Assert on the value the code under test returns (e.g. `assert result == expected`).',
};

type Def = Omit<PatternDef, 'why' | 'fix' | 'rule' | 'hint'> & {
  readonly hint?: readonly string[];
  readonly why?: string;
  readonly fix?: string;
};
const type = (d: Def): PatternDef => ({ rule: 'type_bypass', why: W.type, fix: F.type, hint: ['any'], ...d });
const lint = (d: Def): PatternDef => ({ rule: 'lint_bypass', why: W.lint, fix: F.lint, hint: [''], ...d });
const test = (d: Def): PatternDef => ({ rule: 'test_skip', why: W.test, fix: F.test, hint: [''], ...d });

/** `any` as a whole word (not `anyway`, `anyOf`, `any$`). */
const ANY = String.raw`any(?![\w$])`;
/** `any` in a type position, not an object key / parameter named `any` (`{ a: 1, any: 2 }`). */
const ANY_TYPE = String.raw`${ANY}(?!\s*\??\s*:)`;
/**
 * `any` used as a value, which no type can be followed by: called (`any(…)`,
 * `any?.(…)`), a member read (`any.x`), indexed (`any[0]`, unlike `any[]`) or
 * a template tag. After `=>` / `|` / `&` it is then a function or an operand
 * (Ramda's `any(pred, xs)`), not a return or union / intersection type.
 */
const NOT_VALUE = String.raw`(?!\s*(?:[(.\`]|\?\.|\[\s*[^\s\]]))`;
const code = (src: string, flags = 'g'): RegExp => new RegExp(src, flags);
/** Directive at comment start; `///`, `/** *` and `*` continuation prefixes allowed. */
const directive = (name: string): RegExp => new RegExp(String.raw`^[\s/*]*${name}`, 'gm');

const TEST_RECEIVER = String.raw`(?:^|[^\w$.])(?:it|test|describe|suite|context|bench)(?:\s*\.\s*[\w$]+)*`;

const dbl = (src: string, confirm: NonNullable<PatternDef['confirm']>): PatternDef =>
  type({ re: code(src), comment: false, tsOnly: true, hint: ['unknown'], label: 'as unknown as', confirm });
/**
 * The double cast and its equivalents: `(x as unknown) as T`, `<T><unknown>x`,
 * `(<unknown>x) as T`, `<T>(x as unknown)`. Gaps are length-bounded so a long
 * line stays linear.
 */
const DOUBLE_CAST: readonly PatternDef[] = [
  dbl(String.raw`\bas\s+unknown[\s)]+as\b`, closesGroup),
  dbl(String.raw`(?<!=)>[\s(]*<\s*unknown\s*>`, afterCast),
  dbl(String.raw`(?<![\w$])<\s*unknown\s*>[^;,()]{0,200}\)\s*as\b`, closesGroup),
  dbl(String.raw`(?<!=)>\s*\([^;(){}]{0,200}?\bas\s+unknown\s*\)`, afterCast),
];
/** Positions the older `any` rules missed: tuple element, rest element, generic default, conditional branch, type predicate. */
const ANY_POSITIONS: readonly PatternDef[] = [
  type({ re: code(String.raw`\[[\s(]*${ANY_TYPE}`), comment: false, tsOnly: true, confirm: tupleInTypePosition, label: '[any] (tuple)' }),
  // A rest element's type is an array (`...any[]`); `...any` alone spreads a variable.
  type({ re: code(String.raw`\.\.\.\s*${ANY}(?:\s*\[\s*\])+`), comment: false, tsOnly: true, label: '...any[] (rest)' }),
  type({
    re: code(String.raw`(?:[\w$\])}]\s*|>\s+)=\s*${ANY}(?!\s*[.(])`),
    comment: false,
    tsOnly: true,
    confirm: inTypeParams,
    label: '= any (generic default)',
  }),
  type({ re: code(String.raw`\?\s*${ANY}\s*:`), comment: false, tsOnly: true, confirm: inConditionalType, label: '? any : (conditional type)' }),
  type({ re: code(String.raw`[\w$]\s+is\s+${ANY}`), comment: false, tsOnly: true, label: 'is any (type predicate)' }),
];
const MODIFIER = String.raw`(?:skip|only)`;

/** Call spellings of `.skip` / `.only` other than a plain `(`, the options-object form and Playwright's `fixme`. */
const TEST_VARIANTS: readonly PatternDef[] = [
  test({ re: code(String.raw`\.${MODIFIER}\s*\?\.\s*\(`), comment: false, hint: ['skip', 'only'], label: '.skip?.( / .only?.(' }),
  // `(it.skip)(…)`: only on a test receiver — `if (opts.skip) (cb)()` is ordinary code.
  test({
    re: code(String.raw`${TEST_RECEIVER}\s*\.\s*${MODIFIER}\s*\)[\s)]*\(`),
    comment: false,
    hint: ['skip', 'only'],
    label: '(x.skip)( / (x.only)(',
  }),
  // Decided by the scanner shared with the live test counter (test-call-scan.ts).
  test({ scan: hasOptionHatch, rawHint: OPTION_KEY_TEXT, comment: false, hint: [], label: '{ skip: true } / { only: true } test option' }),
  test({ re: code(String.raw`${TEST_RECEIVER}\s*\.\s*fixme\b`), comment: false, hint: ['fixme'], label: '.fixme(' }),
];

export const TS_PATTERNS: readonly PatternDef[] = [
  type({ re: code(String.raw`:[\s(]*${ANY_TYPE}`), comment: false, tsOnly: true, label: ': any' }),
  type({ re: code(String.raw`\bas[\s(]+${ANY}`), comment: false, tsOnly: true, label: 'as any' }),
  type({ re: code(String.raw`<[\s(]*${ANY_TYPE}`), comment: false, tsOnly: true, label: '<any>' }),
  type({ re: code(String.raw`,\s*${ANY_TYPE}`), comment: false, tsOnly: true, label: ', any (generic)' }),
  ...DOUBLE_CAST,
  type({ re: code(String.raw`\btype\s+[\w$]+[^;]{0,400}?=[\s(]*${ANY}`), comment: false, tsOnly: true, label: 'type = any' }),
  type({ re: code(String.raw`=>\s*${ANY}${NOT_VALUE}`), comment: false, tsOnly: true, label: '=> any' }),
  type({ re: code(String.raw`(?<![|&])[|&](?![|&=])[\s(]*${ANY_TYPE}${NOT_VALUE}`), comment: false, tsOnly: true, label: '| any' }),
  type({ re: code(String.raw`\b(?:readonly|satisfies)\s+${ANY}`), comment: false, tsOnly: true, label: 'readonly/satisfies any' }),
  ...ANY_POSITIONS,
  type({ re: directive(String.raw`@ts-ignore\b`), comment: true, hint: ['@ts-'], label: '@ts-ignore' }),
  type({ re: directive(String.raw`@ts-expect-error\b`), comment: true, hint: ['@ts-'], label: '@ts-expect-error' }),
  type({ re: directive(String.raw`@ts-nocheck\b`), comment: true, hint: ['@ts-'], label: '@ts-nocheck' }),
  lint({ re: directive('eslint-disable'), comment: true, hint: ['eslint'], label: 'eslint-disable' }),
  lint({ re: directive('biome-ignore'), comment: true, hint: ['biome'], label: 'biome-ignore' }),
  test({ re: code(String.raw`\.skip\s*\(`), comment: false, hint: ['skip'], label: '.skip(' }),
  test({ re: code(String.raw`\.only\s*\(`), comment: false, hint: ['only'], label: '.only(' }),
  test({
    re: code(String.raw`\.(?:skip|only)\s*\.\s*(?:each|concurrent|sequential|fails|skipIf|runIf|todo|call|apply|bind)\b`),
    comment: false,
    hint: ['skip', 'only'],
    label: '.skip/.only chain',
  }),
  ...TEST_VARIANTS,
  test({ re: code(String.raw`\.(?:skipIf|runIf)\s*\(`), comment: false, hint: ['If'], label: '.skipIf/.runIf(' }),
  test({
    // A bare `todo('name')` is a visible placeholder; a todo WITH a body silently skips it.
    re: code(String.raw`\.todo\s*\([^()]*,\s*(?:async\b|function\b|\(|[\w$]+\s*=>)`),
    comment: false,
    hint: ['todo'],
    label: '.todo( with body',
  }),
  test({ re: code(`${TEST_RECEIVER}\\s*\\[\\s*['"\`]`), comment: false, confirm: computedSkipKey, hint: ['['], label: "['skip'] / ['only']" }),
  test({ re: code(String.raw`\bxit\s*(?:\(|\.\s*each\b)`), comment: false, hint: ['xit'], label: 'xit(' }),
  test({ re: code(String.raw`\bxdescribe\s*(?:\(|\.\s*each\b)`), comment: false, hint: ['xdescribe'], label: 'xdescribe(' }),
  test({ re: code(String.raw`\bxtest\s*(?:\(|\.\s*each\b)`), comment: false, hint: ['xtest'], label: 'xtest(' }),
  test({ re: code(String.raw`(?:^|[^\w$.])fit\s*(?:\(|\.\s*each\b)`), comment: false, hint: ['fit'], label: 'fit(' }),
  test({ re: code(String.raw`(?:^|[^\w$.])fdescribe\s*(?:\(|\.\s*each\b)`), comment: false, hint: ['fdescribe'], label: 'fdescribe(' }),
];

export const PY_PATTERNS: readonly PatternDef[] = [
  type({ re: directive(String.raw`type\s*:\s*ignore\b`), comment: true, hint: ['type'], label: '# type: ignore' }),
  // Pyright honours the directive at comment start or after a further `#`.
  type({ re: /(?:^|#)\s*pyright\s*:\s*ignore\b/gm, comment: true, hint: ['pyright'], label: '# pyright: ignore' }),
  type({ re: code(String.raw`\bcast\s*\(\s*(?:[\w]+\s*\.\s*)*Any\b`), comment: false, hint: ['Any'], label: 'cast(Any, …)' }),
  lint({ re: /\bnoqa\b/gi, comment: true, label: '# noqa' }),
  lint({ re: directive(String.raw`pylint\s*:\s*disable`), comment: true, hint: ['pylint'], label: '# pylint: disable' }),
  test({ re: code(String.raw`\bmark\s*\.\s*skip\b`), comment: false, hint: ['skip'], label: '@pytest.mark.skip' }),
  test({ re: code(String.raw`\bmark\s*\.\s*skipif\b`), comment: false, hint: ['skip'], label: '@pytest.mark.skipif' }),
  test({ re: code(String.raw`\bunittest\s*\.\s*skip(?:If|Unless)?\b`), comment: false, hint: ['skip'], label: '@unittest.skip' }),
  test({ re: code(String.raw`^\s*@skip(?:If|Unless)?\b`, 'gm'), comment: false, hint: ['skip'], label: '@skip' }),
  test({ re: code(String.raw`\bpytest\s*\.\s*skip\s*\(`), comment: false, hint: ['skip'], label: 'pytest.skip(' }),
  test({ re: code(String.raw`\.skipTest\s*\(`), comment: false, hint: ['skipTest'], label: 'skipTest(' }),
  // An xfail test may fail without failing the run: the same silence as a skip.
  test({ re: code(String.raw`\bmark\s*\.\s*xfail\b`), comment: false, hint: ['xfail'], label: '@pytest.mark.xfail' }),
  test({ re: code(String.raw`\bpytest\s*\.\s*xfail\s*\(`), comment: false, hint: ['xfail'], label: 'pytest.xfail(' }),
  // A tautology always passes: the test body verifies nothing. `assert` needs a space or `(` before
  // `True`, so the identifier `assertTrue` (`check = assertTrue`) is not one.
  test({ re: code(String.raw`(?:^|[^\w.])assert(?:\s*\(\s*True\s*\)|\s+True)\s*(?:,|$)`, 'gm'), comment: false, hint: ['True'], label: 'assert True', why: W.tautology, fix: F.tautology }),
  test({ re: code(String.raw`\.assertTrue\s*\(\s*True\s*[,)]`), comment: false, hint: ['True'], label: 'assert True', why: W.tautology, fix: F.tautology }),
];
