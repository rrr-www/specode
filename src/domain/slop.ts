/**
 * Slop detection: scans ADDED lines for generated-noise patterns (debug
 * leftovers, commented-out code, swallowed errors, duplicated blocks).
 * Opt-in per rule; masked code decides code patterns, the comment region
 * decides commented-out code, and normalized lines feed the duplicate
 * scan pooled across the whole diff. Pure module.
 */

import { comparePaths, dialectForPath, languageOfDialect, toPosixPath } from './types.js';
import type { Language, PosixPath, SourceDialect, Violation } from './types.js';
import type { SlopRule } from './config.js';
import type { ChangedFile, ParsedDiff } from './diff-parser.js';
import { maskAdded } from './escape-hatch-mask.js';
import { classifyComment } from './slop-comment.js';
import { DUP_WINDOW, findDuplicates } from './slop-duplicate.js';
import type { DupRun } from './slop-duplicate.js';
import {
  CATCH_CLOSE,
  CATCH_OPEN,
  EXCEPT_OPEN,
  PASS_BODY,
  SLOP_PATTERNS,
  SWALLOWED_FIX,
  SWALLOWED_WHY,
  DUPLICATE_FIX,
  DUPLICATE_WHY,
} from './slop-patterns.js';
import type { SlopPattern } from './slop-patterns.js';

export interface SlopOptions {
  /** 'auto' scans every supported extension; a list restricts languages. */
  readonly languages: 'auto' | readonly Language[];
  readonly rules: readonly SlopRule[];
}

type Located = Violation & { file: PosixPath; line: number };

const COMMENT_WHY =
  'Dead code left as comments is generated noise — it rots silently while looking load-bearing.';
const COMMENT_FIX = 'Delete the commented-out lines; git history keeps the old version.';

const normalize = (code: string): string => code.trim().replace(/\s+/g, ' ');
/** A duplicate-block line must carry real code, not a lone brace or comma. */
const isHeavy = (norm: string): boolean => norm.length >= 8 && /[A-Za-z0-9]/.test(norm);

function patternsFor(dialect: SourceDialect, enabled: ReadonlySet<SlopRule>): SlopPattern[] {
  return SLOP_PATTERNS.filter((p) => enabled.has(p.rule) && (p.dialects === 'all' || p.dialects.includes(dialect)));
}

interface FileScan {
  readonly violations: Located[];
  readonly dupRuns: DupRun[];
}

function scanFile(file: ChangedFile, dialect: SourceDialect, patterns: readonly SlopPattern[], enabled: ReadonlySet<SlopRule>): FileScan {
  const out: Located[] = [];
  const dupRuns: DupRun[] = [];
  const path: PosixPath = toPosixPath(file.path);
  const lines = maskAdded(file, dialect, path);
  const report = (lineNumber: number, raw: string, label: string, why: string, fix: string): void => {
    out.push({ code: 'SLOP', file: path, line: lineNumber, snippet: raw.trim(), message: `Slop \`${label}\` added in ${path}`, why, fix });
  };

  let prevLine = -10;
  /** Opener line awaiting its one-line body (catch-open / except-colon), with the body test. */
  let pending: { line: number; raw: string; body: RegExp } | null = null;
  let streakStart = -1;
  let streakLen = 0;
  let streakStrong = false;
  let streakRaw = '';
  let heavy: { firstLine: number; lines: string[] } | null = null;

  const flushComment = (): void => {
    if (streakLen >= 2 || streakStrong) {
      out.push({
        code: 'SLOP',
        file: path,
        line: streakStart,
        snippet: streakRaw,
        message: `Commented-out code added in ${path}`,
        why: COMMENT_WHY,
        fix: COMMENT_FIX,
      });
    }
    streakStart = -1;
    streakLen = 0;
    streakStrong = false;
    streakRaw = '';
  };
  const flushHeavy = (): void => {
    if (heavy !== null && heavy.lines.length >= DUP_WINDOW) {
      dupRuns.push({ file: path, firstLine: heavy.firstLine, lines: heavy.lines });
    }
    heavy = null;
  };

  for (const line of lines) {
    if (line.lineNumber !== prevLine + 1) {
      pending = null;
      flushComment();
      flushHeavy();
    }
    prevLine = line.lineNumber;

    if (line.parts.uncertain === true) {
      pending = null;
      flushComment();
      flushHeavy();
      continue;
    }

    // An opener's body may span comment-only or blank lines — they carry no
    // statements, so the body is still empty if the closer lands after them.
    if (pending !== null) {
      if (pending.body.test(line.code.trim())) {
        report(pending.line, pending.raw, 'empty error handler', SWALLOWED_WHY, SWALLOWED_FIX);
        pending = null;
      } else if (line.code.trim() !== '') {
        pending = null;
      }
    }

    for (const p of patterns) {
      if (p.re.test(line.code)) report(line.lineNumber, line.raw, p.label, p.why, p.fix);
    }

    if (enabled.has('swallowed_error')) {
      if (CATCH_OPEN.test(line.code)) pending = { line: line.lineNumber, raw: line.raw, body: CATCH_CLOSE };
      else if (EXCEPT_OPEN.test(line.code)) pending = { line: line.lineNumber, raw: line.raw, body: PASS_BODY };
    }

    const pureComment = line.code.trim() === '' && line.parts.comments !== '';
    const cls = pureComment && enabled.has('commented_out_code') ? classifyComment(dialect, line.parts.comments) : 'none';
    if (cls !== 'none') {
      if (streakLen === 0) {
        streakStart = line.lineNumber;
        streakRaw = line.raw.trim();
      }
      streakLen += 1;
      streakStrong = streakStrong || cls === 'strong';
    } else {
      flushComment();
    }

    if (enabled.has('duplicate_added_block')) {
      const norm = normalize(line.code);
      if (isHeavy(norm)) {
        if (heavy === null) heavy = { firstLine: line.lineNumber, lines: [] };
        heavy.lines.push(norm);
      } else {
        flushHeavy();
      }
    }
  }
  flushComment();
  flushHeavy();
  return { violations: out, dupRuns };
}

/** Detect slop in the added lines of a parsed diff. */
export function detectSlop(diff: ParsedDiff, options: SlopOptions): Violation[] {
  const enabled = new Set(options.rules);
  if (enabled.size === 0) return [];
  const violations: Located[] = [];
  const dupRuns: DupRun[] = [];
  for (const file of diff.files) {
    if (file.isBinary || file.addedLines.length === 0) continue;
    const dialect = dialectForPath(file.path);
    if (dialect === null) continue;
    const lang = languageOfDialect(dialect);
    if (options.languages !== 'auto' && !options.languages.includes(lang)) continue;
    const patterns = patternsFor(dialect, enabled);
    const scan = scanFile(file, dialect, patterns, enabled);
    violations.push(...scan.violations);
    dupRuns.push(...scan.dupRuns);
  }
  if (enabled.has('duplicate_added_block')) {
    for (const hit of findDuplicates(dupRuns)) {
      violations.push({
        code: 'SLOP',
        file: hit.file,
        line: hit.line,
        snippet: 'duplicate block',
        message: `Identical ${DUP_WINDOW}-line block added ${hit.count} times in the diff`,
        why: DUPLICATE_WHY,
        fix: DUPLICATE_FIX,
      });
    }
  }
  return violations.sort((a, b) => comparePaths(a.file, b.file) || a.line - b.line);
}
