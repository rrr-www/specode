/**
 * Shared helpers for architecture tests: file listing and masking. Masking
 * reuses the domain scanner, so comments, string literals and regex literals
 * never trip a code rule (and the rules never trip on documentation).
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { scanTsLine } from '../../src/domain/escape-hatch-scanners.js';
import type { TsState } from '../../src/domain/escape-hatch-scanners.js';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { PosixPath, Violation } from '../../src/domain/types.js';

export const ROOT = join(import.meta.dirname, '..', '..');
export const SRC = join(ROOT, 'src');

export interface SourceText {
  /** Repo-relative POSIX path, e.g. `src/domain/x.ts`. */
  readonly rel: PosixPath;
  readonly content: string;
  /** Same length as `content`; comments and string/regex literal contents blanked. */
  readonly code: string;
}

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;

export function listFiles(dir: string, skipDirs: readonly string[] = []): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (!skipDirs.includes(toPosixPath(relative(ROOT, full)))) out.push(...listFiles(full, skipDirs));
    } else if (SOURCE_EXT.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

export function maskTs(content: string): string {
  const st: TsState = { inBlockComment: false, templates: [] };
  return content
    .split('\n')
    .map((line) => scanTsLine(line, st).code)
    .join('\n');
}

export function readSource(full: string): SourceText {
  const content = readFileSync(full, 'utf8');
  return { rel: toPosixPath(relative(ROOT, full)), content, code: maskTs(content) };
}

/** 1-based line of an offset. */
export function lineAt(text: string, offset: number): number {
  return text.slice(0, offset).split('\n').length;
}

/** Every match of `re` in the masked code, as `file:line snippet` strings. */
export function findIn(src: SourceText, re: RegExp): string[] {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  const lines = src.content.split('\n');
  return [...src.code.matchAll(g)].map((m) => {
    const line = lineAt(src.code, m.index);
    return `${src.rel}:${line} ${lines[line - 1]?.trim() ?? ''}`;
  });
}

/** Run the product's escape-hatch detector over a whole file (every line treated as added). */
export function escapeHatchesIn(src: SourceText): Violation[] {
  const lines = src.content.split('\n');
  return detectEscapeHatches(
    {
      files: [
        {
          path: src.rel,
          status: 'added',
          addedLines: lines.map((content, i) => ({ lineNumber: i + 1, content })),
          removedLineCount: 0,
          isBinary: false,
          hunkCount: 1,
        },
      ],
    },
    { languages: 'auto', rules: ['type_bypass', 'lint_bypass', 'test_skip'] },
  );
}

/**
 * Text of the argument list of the call whose `(` is at `open` in masked code
 * (strings blanked, so parens inside literals are ignored); null if unbalanced.
 */
export function callArgs(code: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return code.slice(open + 1, i);
    }
  }
  return null;
}
