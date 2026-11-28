/**
 * Escape-hatch detection: scans ADDED lines only for type/lint/test bypasses.
 * String/regex literals and ordinary comments are masked before matching code
 * patterns; directive comments (TS directives, lint suppressions, …) are
 * detected inside the comment region. Code patterns run over the line plus a
 * window of the preceding added lines (consecutive, or a few unchanged lines
 * apart) so a hatch split over lines is caught with its context; the
 * test-option scan also reads the next added lines as lookahead, so a key's
 * value on a later line decides it and the hit stays on the key's line.
 * JS-family files use the TS lexer and the `typescript` language filter but
 * skip TypeScript-only type-assertion rules.
 * Pure module.
 */

import { at, comparePaths, dialectForPath, isJsxPath, languageOfDialect, toPosixPath } from './types.js';
import type { Language, PosixPath, SourceDialect, Violation } from './types.js';
import type { EscapeHatchRule } from './config.js';
import type { ChangedFile, ParsedDiff } from './diff-parser.js';
import { scanPyLine, scanTsLine } from './escape-hatch-scanners.js';
import type { PyState, TsState } from './escape-hatch-scanners.js';
import type { TsLineParts } from './ts-scanner.js';
import { PY_PATTERNS, TS_PATTERNS } from './escape-hatch-patterns.js';
import type { PatternDef } from './escape-hatch-patterns.js';
import { unescapeIdentifiers } from './test-option-object.js';

export interface EscapeHatchOptions {
  /** 'auto' scans every supported extension; a list restricts languages. */
  readonly languages: 'auto' | readonly Language[];
  readonly rules: readonly EscapeHatchRule[];
}

/** How far before the current line a regex signature may start (structural scans see the whole window). */
const REACH = 240;

/**
 * True when `p` hits the current line. `region` is the seam window followed
 * by the line, which starts at offset `from`; a match counts when it reaches
 * into the line, so its context (and a head on an earlier line) is visible
 * while a hatch lying wholly in the window is not reported twice.
 */
function matches(p: PatternDef, region: string, original: string, from: number): boolean {
  const re = p.re;
  if (re === undefined) return false;
  re.lastIndex = Math.max(0, from - REACH);
  let m: RegExpExecArray | null;
  while ((m = re.exec(region)) !== null) {
    if (m.index + m[0].length <= from) continue;
    if (p.confirm === undefined || p.confirm(original, m, region)) return true;
  }
  return false;
}

/** Bit set of the `hints` that occur in `text` (bits wrap past 32 hints, which only widens the prefilter). */
function hintMask(text: string, hints: readonly string[]): number {
  let mask = 0;
  for (let i = 0; i < hints.length; i += 1) if (text.includes(at(hints, i))) mask |= 1 << i;
  return mask;
}

const REGEX_META = /[.*+?^${}()|[\]\\]/g;
/** One regex for the first cheap negative answer; exact bits still come from `hintMask`. */
function hintRegex(hints: readonly string[]): RegExp | undefined {
  if (hints.length === 0) return undefined;
  return new RegExp(hints.map((h) => h.replace(REGEX_META, '\\$&')).join('|'));
}

function patternsFor(dialect: SourceDialect, enabled: ReadonlySet<EscapeHatchRule>): PatternDef[] {
  const all = dialect === 'python' ? PY_PATTERNS : TS_PATTERNS;
  return all.filter((p) => enabled.has(p.rule) && !(dialect === 'js' && p.tsOnly === true));
}

/** Seam window: the code of the last few added lines, so a hatch split over lines (or its call head) stays visible. */
const WINDOW_LINES = 10;
const WINDOW_CHARS = 640;
/** Unchanged lines a split hatch may straddle (the diff does not show them). */
const SEAM_GAP = 3;
/** A line the lexer could not mask reliably is reported: detection never gives up silently. */
const UNVERIFIABLE_WHY =
  'This line is too complex for the scanner: more readings of it (regex or division, JSX or comparison) were possible than it follows, so the check for escape hatches on it cannot be guaranteed.';
const UNVERIFIABLE_FIX = 'Split the line into shorter, simpler statements.';

interface Seam {
  /** Masked code / original text of each windowed line, trimmed to the same span. */
  readonly code: string[];
  readonly raw: string[];
  /** Hint bits of each windowed line, so the prefilter never has to build the window. */
  readonly hints: number[];
  /** Line number of the newest windowed line. */
  line: number;
}

const tailOf = (lines: readonly string[]): string => lines.join('\n').slice(-WINDOW_CHARS);

type Located = Violation & { file: PosixPath; line: number };

interface MaskedLine {
  readonly lineNumber: number;
  readonly raw: string;
  readonly parts: TsLineParts;
  /** Masked code with escaped identifiers decoded (same length as `raw`). */
  readonly code: string;
}

const TS_MASK_TRIGGER = /['"`/\\]/;
const JSX_MASK_TRIGGER = /['"`/\\<]/;

/**
 * Mask every added line in order. Lexer state never survives a gap: the
 * unseen lines may open or close any literal or comment, and deleting `prev`
 * restarts the TS masker (paren stack, JSX frames and alternative readings).
 * A TS/JS file whose added lines contain no quote, slash, backtick,
 * backslash (escaped identifiers), or JSX opener needs no masking at all:
 * none of those lines can open a literal or comment, so the lexer output is
 * byte-for-byte the input.
 */
function maskAdded(file: ChangedFile, dialect: SourceDialect, path: PosixPath): MaskedLine[] {
  if (dialect !== 'python') {
    const trigger = isJsxPath(path) ? JSX_MASK_TRIGGER : TS_MASK_TRIGGER;
    if (!file.addedLines.some((l) => trigger.test(l.content))) {
      return file.addedLines.map(({ lineNumber, content: raw }) => ({
        lineNumber,
        raw,
        parts: { code: raw, comments: '' },
        code: raw,
      }));
    }
  }
  const ts: TsState = { inBlockComment: false, templates: [], jsx: isJsxPath(path) };
  const py: PyState = { inTriple: null, inTripleF: false, fDepth: 0 };
  let prevLine = -10;
  return file.addedLines.map(({ lineNumber, content: raw }) => {
    if (lineNumber !== prevLine + 1) {
      ts.inBlockComment = false;
      ts.templates = [];
      delete ts.prev;
      py.inTriple = null;
      py.inTripleF = false;
    }
    prevLine = lineNumber;
    const parts: TsLineParts = dialect === 'python' ? scanPyLine(raw, py) : scanTsLine(raw, ts);
    return { lineNumber, raw, parts, code: dialect === 'python' ? parts.code : unescapeIdentifiers(parts.code) };
  });
}

/**
 * Lookahead for structural scans: the consecutive added lines right after
 * line `i`, up to the first whose code ends a member (`,` `}` `)` `;`), so a
 * value split from its key (`skip:` / `false` on the next line) is known
 * before the key's line is judged.
 */
function lookahead(lines: readonly MaskedLine[], i: number): { code: string; raw: string } {
  let code = '';
  let raw = '';
  for (let k = i + 1; k < lines.length && k <= i + WINDOW_LINES; k += 1) {
    const line = at(lines, k);
    if (line.lineNumber !== at(lines, k - 1).lineNumber + 1) break;
    code += `\n${line.code}`;
    raw += `\n${line.raw}`;
    if (/[,});]/.test(line.code)) break;
  }
  return { code, raw };
}

function scanFile(file: ChangedFile, dialect: SourceDialect, patterns: readonly PatternDef[]): Located[] {
  const out: Located[] = [];
  const path: PosixPath = toPosixPath(file.path);
  // Patterns share few distinct hints: look each one up once per line, as a bit.
  const hints = [...new Set(patterns.flatMap((p) => (p.comment ? [] : p.hint)))];
  const anyHint = hintRegex(hints);
  if (dialect !== 'python' && anyHint !== undefined) {
    const trigger = isJsxPath(path) ? JSX_MASK_TRIGGER : TS_MASK_TRIGGER;
    // Plain generated/ordinary lines dominate large diffs: with neither a
    // lexical trigger nor any signature hint there is no literal, comment,
    // uncertainty, or hatch to find, so the per-line scan can be skipped.
    if (!file.addedLines.some((l) => trigger.test(l.content) || anyHint.test(l.content))) return out;
  }
  const lines = maskAdded(file, dialect, path);
  /**
   * Window of the added lines before the current one that held code. No
   * signature spans a `;` or `}`, so a line ending in one of those empties it.
   * The window survives up to SEAM_GAP unchanged lines (`bridged`); lexer
   * state never does (see maskAdded).
   */
  const seam: Seam = { code: [], raw: [], hints: [], line: 0 };
  const reset = () => {
    seam.code.length = 0;
    seam.raw.length = 0;
    seam.hints.length = 0;
  };
  const needs = patterns.map((p) => p.hint.reduce((mask, h) => mask | (1 << hints.indexOf(h)), 0));
  let bridged = false;
  let prevLine = -10;
  for (const [index, { lineNumber, raw, parts, code }] of lines.entries()) {
    if (lineNumber !== prevLine + 1) bridged = true;
    if (bridged && lineNumber - seam.line > SEAM_GAP + 1) reset();
    prevLine = lineNumber;
    const report = (message: string, why: string, fix: string): void => {
      out.push({ code: 'ESCAPE_HATCH', file: path, line: lineNumber, snippet: raw.trim(), message, why, fix });
    };
    if (parts.uncertain === true) report(`Line too complex to verify for escape hatches in ${path}`, UNVERIFIABLE_WHY, UNVERIFIABLE_FIX);
    const lineHints = anyHint !== undefined && !anyHint.test(code) ? 0 : hintMask(code, hints);
    const present = seam.hints.reduce((all, h) => all | h, lineHints);
    let region: { code: string; raw: string; from: number } | undefined;
    for (const [i, p] of patterns.entries()) {
      let hit: boolean;
      if (p.comment) {
        hit = parts.comments !== '' && p.hint.some((h) => parts.comments.includes(h)) && matches(p, parts.comments, raw, 0);
      } else if (p.scan === undefined ? (present & at(needs, i)) === 0 : p.rawHint?.test(raw) === false) {
        hit = false;
      } else {
        if (region === undefined) {
          const tail = tailOf(seam.code);
          region = seam.code.length === 0 ? { code, raw, from: 0 } : { code: `${tail}\n${code}`, raw: `${tailOf(seam.raw)}\n${raw}`, from: tail.length + 1 };
        }
        if (p.scan === undefined) hit = matches(p, region.code, region.raw, region.from);
        else {
          const ahead = lookahead(lines, index);
          hit = p.scan(region.code + ahead.code, region.raw + ahead.raw, region.from, region.code.length);
        }
      }
      if (!hit) continue;
      report(`Escape hatch \`${p.label}\` added in ${path}`, p.why, p.fix);
    }
    const end = code.trimEnd().length;
    if (end === 0) continue;
    bridged = false;
    if (/[;}]$/.test(code.slice(0, end))) {
      reset();
      continue;
    }
    // Keep the same span of both texts (offsets stay aligned), without the indentation.
    const start = code.length - code.trimStart().length;
    seam.code.push(code.slice(start, end));
    seam.raw.push(raw.slice(start, end));
    seam.hints.push(lineHints);
    if (seam.code.length > WINDOW_LINES) {
      seam.code.shift();
      seam.raw.shift();
      seam.hints.shift();
    }
    seam.line = lineNumber;
  }
  return out;
}

/** Detect escape hatches in the added lines of a parsed diff. */
export function detectEscapeHatches(diff: ParsedDiff, options: EscapeHatchOptions): Violation[] {
  const enabled = new Set(options.rules);
  const violations: Located[] = [];
  for (const file of diff.files) {
    if (file.isBinary || file.addedLines.length === 0) continue;
    const dialect = dialectForPath(file.path);
    if (dialect === null) continue;
    const lang = languageOfDialect(dialect);
    if (options.languages !== 'auto' && !options.languages.includes(lang)) continue;
    const patterns = patternsFor(dialect, enabled);
    if (patterns.length === 0) continue;
    violations.push(...scanFile(file, dialect, patterns));
  }
  return violations.sort((a, b) => comparePaths(a.file, b.file) || a.line - b.line);
}
