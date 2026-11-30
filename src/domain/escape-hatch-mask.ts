/**
 * Line masking for the escape-hatch scan: string/regex literals and ordinary
 * comments are masked before matching code patterns; directive comments are
 * kept separately. Lexer state never survives a gap in the added lines.
 * Pure module.
 */

import { at, isJsxPath } from './types.js';
import type { PosixPath, SourceDialect } from './types.js';
import type { ChangedFile } from './diff-parser.js';
import { scanPyLine, scanTsLine } from './escape-hatch-scanners.js';
import type { PyState, TsState } from './escape-hatch-scanners.js';
import type { TsLineParts } from './ts-scanner.js';
import { unescapeIdentifiers } from './test-option-object.js';

export interface MaskedLine {
  readonly lineNumber: number;
  readonly raw: string;
  readonly parts: TsLineParts;
  /** Masked code with escaped identifiers decoded (same length as `raw`). */
  readonly code: string;
}

export const TS_MASK_TRIGGER = /['"`/\\]/;
export const JSX_MASK_TRIGGER = /['"`/\\<]/;

/**
 * Mask every added line in order. Lexer state never survives a gap: the
 * unseen lines may open or close any literal or comment, and deleting `prev`
 * restarts the TS masker (paren stack, JSX frames and alternative readings).
 * A TS/JS file whose added lines contain no quote, slash, backtick,
 * backslash (escaped identifiers), or JSX opener needs no masking at all:
 * none of those lines can open a literal or comment, so the lexer output is
 * byte-for-byte the input.
 */
export function maskAdded(file: ChangedFile, dialect: SourceDialect, path: PosixPath): MaskedLine[] {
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
  const ts: TsState = { inBlockComment: false, jsx: isJsxPath(path) };
  const py: PyState = { inTriple: null, inTripleF: false, fDepth: 0 };
  let prevLine = -10;
  return file.addedLines.map(({ lineNumber, content: raw }) => {
    if (lineNumber !== prevLine + 1) {
      ts.inBlockComment = false;
      delete ts.templates;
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
export function lookahead(lines: readonly MaskedLine[], i: number, windowLines: number): { code: string; raw: string } {
  let code = '';
  let raw = '';
  for (let k = i + 1; k < lines.length && k <= i + windowLines; k += 1) {
    const line = at(lines, k);
    if (line.lineNumber !== at(lines, k - 1).lineNumber + 1) break;
    code += `\n${line.code}`;
    raw += `\n${line.raw}`;
    if (/[,});]/.test(line.code)) break;
  }
  return { code, raw };
}
