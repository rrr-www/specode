/**
 * Slop signatures, matched against masked code (string/regex literal
 * contents and comments blanked). This file is detection data: it
 * necessarily spells the signatures it detects.
 * Pure module.
 */

import type { SourceDialect } from './types.js';
import type { SlopRule } from './config.js';

export interface SlopPattern {
  readonly rule: SlopRule;
  /** Dialects the pattern applies to; 'all' scans every source dialect. */
  readonly dialects: 'all' | readonly SourceDialect[];
  /** Masked-code regex. No `g` flag — callers use `.test` once per line. */
  readonly re: RegExp;
  readonly label: string;
  readonly why: string;
  readonly fix: string;
}

const W = {
  debug: 'A leftover debug call ships unintended output or an unexpected halt to users; the spec cannot see it because it changes nothing the tests observe.',
  swallow: 'An empty handler swallows the error silently; failures the spec watches for die before anyone sees them.',
  dup: 'A copy-pasted block diverges silently — a fix in one copy will not reach the other, and the spec cannot tell which copy is right.',
};
const F = {
  debug: 'Delete the debug statement; use a logger when the output is needed.',
  swallow: 'Handle the error (log and rethrow, a fallback, or propagate) or delete the handler.',
  dup: 'Extract the shared block into one function and call it from both places.',
};

const JS: readonly SourceDialect[] = ['ts', 'js'];
const PY: readonly SourceDialect[] = ['python'];

const dbg = (dialects: 'all' | readonly SourceDialect[], re: RegExp, label: string): SlopPattern => ({
  rule: 'debug_leftover',
  dialects,
  re,
  label,
  why: W.debug,
  fix: F.debug,
});
const sw = (dialects: 'all' | readonly SourceDialect[], re: RegExp, label: string): SlopPattern => ({
  rule: 'swallowed_error',
  dialects,
  re,
  label,
  why: W.swallow,
  fix: F.swallow,
});

/** A catch clause opening at line end whose body may close on the next added line. */
export const CATCH_OPEN = /\bcatch\b[^{}]*\{\s*$/;
/** A lone closing brace (plus call/sequence punctuators) — an empty catch body. */
export const CATCH_CLOSE = /^\}\s*[,;)]*\s*$/;
/** An except clause ending in a colon whose body may be pass on the next added line. */
export const EXCEPT_OPEN = /\bexcept\b[^:\n]*:\s*$/;
/** A do-nothing except body. */
export const PASS_BODY = /^(?:pass|\.\.\.)$/;
export const SWALLOWED_WHY = W.swallow;
export const SWALLOWED_FIX = F.swallow;
export const DUPLICATE_WHY = W.dup;
export const DUPLICATE_FIX = F.dup;

export const SLOP_PATTERNS: readonly SlopPattern[] = [
  dbg(JS, /(?<![\w$.])debugger\b/, 'debugger statement'),
  dbg(JS, /\bconsole\s*\.\s*(?:log|debug|trace)\s*\(/, 'console.log/debug/trace call'),
  dbg(PY, /(?<![\w$.])breakpoint\s*\(/, 'breakpoint()'),
  dbg(PY, /\bpdb\s*\.\s*set_trace\s*\(/, 'pdb.set_trace()'),
  dbg(PY, /\b(?:import|from)\s+pdb\b/, 'import pdb'),
  dbg(PY, /(?<![\w$.])print\s*\(/, 'print()'),
  sw(JS, /\bcatch\b\s*(?:\([^)]*\))?\s*\{\s*\}/, 'empty catch block'),
  sw(JS, /\.catch\s*\(\s*(?:\([^)]*\)|[\w$]+)\s*=>\s*\{\s*\}/, 'empty .catch handler'),
  sw(PY, /\bexcept\b[^:\n]*:\s*(?:pass|\.\.\.)\s*$/, 'except: pass'),
];
