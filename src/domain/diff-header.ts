/**
 * Header-line parsing for unified diffs: path unquoting, `a/` `b/` prefix
 * stripping, and the fallback paths read from `diff --git` and
 * `Binary files … differ` lines. Pure module.
 */

import { decodeGitQuotedPath, gitPath } from './git-path.js';
import { isGovernancePath } from './governance.js';

/**
 * Unquote a header path. Quoted → C-style decode (malformed quoting keeps
 * the inner text verbatim). Unquoted → cut at the first TAB: git ends a
 * whitespace-containing name with a TAB (names with a real TAB are always
 * quoted) and plain patches put a timestamp there. Spaces are kept.
 */
export function unquotePath(raw: string): string {
  if (raw.startsWith('"')) {
    const decoded = decodeGitQuotedPath(raw.trimEnd());
    if (decoded !== null) return decoded;
    const t = raw.trimEnd();
    return t.length >= 2 && t.endsWith('"') ? t.slice(1, -1) : t;
  }
  const tab = raw.indexOf('\t');
  return tab >= 0 ? raw.slice(0, tab) : raw;
}

/** Strip the `a/` `b/` prefix from a ---/+++ path, keep /dev/null marker. */
export function stripPrefix(raw: string): string {
  const t = unquotePath(raw);
  if (t === '/dev/null') return t;
  if (t.startsWith('a/') || t.startsWith('b/')) return t.slice(2);
  return t;
}

export interface GitLinePath {
  readonly path: string;
  /** Both sides name the same file, so the split is certain. */
  readonly exact: boolean;
}

const GIT_LINE = 'diff --git ';
const B_SEP = ' b/';

/** Index of the quote closing a C-quoted token that opens at 0, or -1. */
function closingQuote(s: string): number {
  for (let i = 1; i < s.length; i += 1) {
    const c = s.charAt(i);
    if (c === '\\') i += 1;
    else if (c === '"') return i;
  }
  return -1;
}

function sides(aTok: string, bTok: string): GitLinePath | null {
  const aOk = aTok.startsWith('a/') || aTok.startsWith('"a/');
  const bOk = bTok.startsWith('b/') || bTok.startsWith('"b/');
  if (!aOk || !bOk || aTok.length < 3 || bTok.length < 3) return null;
  const aPath = stripPrefix(aTok);
  const bPath = stripPrefix(bTok);
  // Differing sides: `rename from/to` is authoritative; this is a weak hint.
  return { path: bPath, exact: aPath === bPath };
}

/**
 * Unquoted `a/X b/Y`. A path may itself contain ` b/`, so the line has no
 * unique split in general. Without a rename both sides are the same path,
 * which pins the split by length. Otherwise every ` b/` is a candidate: the
 * first one whose b-side is a governance path wins (a wrong guess must not
 * move a harness file out of the governance check), else the last one.
 */
function unquotedSides(rest: string): GitLinePath | null {
  if (!rest.startsWith('a/')) return null;
  const half = (rest.length - 5) / 2;
  if (Number.isInteger(half) && half >= 1) {
    const p = rest.slice(2, 2 + half);
    if (rest.slice(2 + half) === `${B_SEP}${p}`) return { path: p, exact: true };
  }
  let last: GitLinePath | null = null;
  for (let i = rest.indexOf(B_SEP, 3); i >= 0; i = rest.indexOf(B_SEP, i + 1)) {
    const side = sides(rest.slice(0, i), rest.slice(i + 1));
    if (side === null) continue;
    if (isGovernancePath(gitPath(side.path))) return side;
    last = side;
  }
  return last;
}

/**
 * Fallback path from `diff --git a/X b/Y` for file blocks without ---/+++
 * (binary diffs, mode-only changes, empty files). Null when the line carries
 * no `a/` `b/` pair.
 */
export function gitLinePath(line: string): GitLinePath | null {
  if (!line.startsWith(GIT_LINE)) return null;
  const rest = line.slice(GIT_LINE.length);
  if (rest.startsWith('"')) {
    const close = closingQuote(rest);
    if (close < 0 || rest.charAt(close + 1) !== ' ') return null;
    return sides(rest.slice(0, close + 1), rest.slice(close + 2));
  }
  if (rest.endsWith('"')) {
    const q = rest.lastIndexOf(' "b/');
    return q < 0 ? null : sides(rest.slice(0, q), rest.slice(q + 1));
  }
  return unquotedSides(rest);
}

const BINARY_RE = /^Binary files (.+?) and (.+?) differ$/;

/** Path named by a `Binary files A and B differ` line (the non-/dev/null side), or null. */
export function binaryLinePath(line: string): string | null {
  const b = BINARY_RE.exec(line);
  if (b === null) return null;
  const a = stripPrefix(b[1] ?? '');
  const bb = stripPrefix(b[2] ?? '');
  return a !== '/dev/null' ? a : bb !== '/dev/null' ? bb : a;
}
