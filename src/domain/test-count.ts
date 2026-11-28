/**
 * Live test-case counter for Spec Lock weakening detection.
 * Comments and string literals are masked first, so commented-out tests and
 * tests quoted in strings never count; skipped / todo / fixme / conditional
 * (`skipIf`, `runIf`) / x-prefixed tests, tests disabled through an options
 * object (`{ skip: true }` in an argument position after the title, in any
 * spelling) and tests inside a skipped suite are not live and do not count
 * either. Which calls are tests and which are disabled is read from the scan
 * shared with escape-hatch detection (test-call-scan.ts).
 * Pure module.
 */

import { isDisabledCall, scanTestCalls } from './test-call-scan.js';
import type { TestCall } from './test-call-scan.js';
import { unescapeIdentifiers } from './test-option-object.js';
import { scanTsLine } from './ts-scanner.js';
import type { TsState } from './ts-scanner.js';
import { isJsxPath } from './types.js';

export type TestLanguage = 'typescript' | 'python';

/** Replace [i, end) with spaces, keeping newlines (line structure). */
function blank(src: string, i: number, end: number, out: string[]): number {
  for (let k = i; k < end; k += 1) out.push(src.charAt(k) === '\n' ? '\n' : ' ');
  return end;
}

/**
 * TS/JS: blank comments and the contents of string, template and regex
 * literals (delimiters and `${…}` code stay visible). Uses the shared line
 * scanner, so regex-vs-division is decided exactly as in escape-hatch
 * detection: a `/` that may be division never hides the code after it.
 * `jsx` turns on JSX text (for `.tsx` / `.jsx` only — see `isJsxPath`).
 */
export function maskTs(src: string, jsx = false): string {
  const st: TsState = { inBlockComment: false, templates: [], jsx };
  return src
    .split('\n')
    .map((line) => scanTsLine(line, st).code)
    .join('\n');
}

/** Receivers that declare a test case (a `describe` member makes it a suite: `test.describe(…)`). */
const TEST_NAMES = new Set(['it', 'test', 'xit', 'xtest']);
const SUITE_NAMES = new Set(['describe', 'xdescribe', 'suite', 'context']);
/** Members of a test receiver that register hooks, fixtures or settings, not a test case. */
const NOT_A_TEST = new Set([
  'beforeEach', 'afterEach', 'beforeAll', 'afterAll', 'before', 'after', 'use', 'step', 'extend', 'scoped',
  'setTimeout', 'slow', 'info', 'expect', 'configure',
]);

type CallKind = 'test' | 'suite' | 'other';

function kindOf(call: TestCall): CallKind {
  if (call.decl) return 'other';
  if (SUITE_NAMES.has(call.name)) return 'suite';
  if (!TEST_NAMES.has(call.name) || call.mods.some((m) => NOT_A_TEST.has(m))) return 'other';
  return call.mods.includes('describe') ? 'suite' : 'test';
}

function countTs(content: string, jsx: boolean): number {
  const code = unescapeIdentifiers(maskTs(content, jsx));
  const skipped: [number, number][] = [];
  let count = 0;
  for (const call of scanTestCalls(code, content).calls) {
    const kind = kindOf(call);
    if (kind === 'other') continue;
    const dead = isDisabledCall(call);
    if (kind === 'suite') {
      if (dead) skipped.push([call.open, call.end]);
    } else if (!dead && !skipped.some(([s, e]) => call.head >= s && call.head < e)) {
      count += 1;
    }
  }
  return count;
}

/** Python: blank `#` comments and every string form, incl. triple-quoted. */
export function maskPy(src: string): string {
  const out: string[] = [];
  let quote: string | null = null;
  let i = 0;
  while (i < src.length) {
    const c = src.charAt(i);
    if (quote !== null) {
      if (c === '\\') i = blank(src, i, Math.min(i + 2, src.length), out);
      else if (src.startsWith(quote, i)) {
        i = blank(src, i, i + quote.length, out);
        quote = null;
      } else {
        if (c === '\n' && quote.length === 1) quote = null; // unterminated one-line string
        i = blank(src, i, i + 1, out);
      }
      continue;
    }
    if (c === '#') {
      const e = src.indexOf('\n', i);
      i = blank(src, i, e < 0 ? src.length : e, out);
      continue;
    }
    if (c === '"' || c === "'") {
      quote = src.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      i = blank(src, i, i + quote.length, out);
      continue;
    }
    out.push(c);
    i += 1;
  }
  return out.join('');
}

const PY_DEF_RE = /^\s*(?:async\s+)?def\s+test_\w+\s*\(/;
const PY_CLASS_RE = /^\s*class\b/;
const PY_SKIP_DECORATOR_RE = /(?:^|\.)skip/;

function parenBalance(s: string): number {
  let b = 0;
  for (const c of s) b += c === '(' ? 1 : c === ')' ? -1 : 0;
  return b;
}

function countPy(content: string): number {
  let count = 0;
  let decorators: string[] = [];
  let openParens = 0;
  let skipIndent: number | null = null;
  for (const line of maskPy(content).split('\n')) {
    if (line.trim() === '') continue;
    if (openParens > 0) {
      // Continuation of a multi-line decorator call.
      openParens += parenBalance(line);
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (skipIndent !== null && indent <= skipIndent) skipIndent = null;
    const t = line.trim();
    if (t.startsWith('@')) {
      decorators.push(t.slice(1));
      openParens = Math.max(0, parenBalance(t));
      continue;
    }
    const skippedByDecorator = decorators.some((d) => PY_SKIP_DECORATOR_RE.test(d));
    decorators = [];
    if (PY_CLASS_RE.test(line)) {
      if (skippedByDecorator && skipIndent === null) skipIndent = indent;
      continue;
    }
    if (PY_DEF_RE.test(line) && !skippedByDecorator && skipIndent === null) count += 1;
  }
  return count;
}

/**
 * Live test cases in a spec file (comments, strings and skips excluded).
 * `path` selects the JSX-aware lexer for `.tsx` / `.jsx` files, exactly as
 * escape-hatch detection does; without it the plain TS lexer is used.
 */
export function countLiveTests(content: string, lang: TestLanguage, path?: string): number {
  return lang === 'typescript' ? countTs(content, path !== undefined && isJsxPath(path)) : countPy(content);
}
