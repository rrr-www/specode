/**
 * Extract newly added test names from added lines of spec files. Names are
 * read from real declarations only — comments and strings are masked first.
 * `texts` maps a path to the full new file; with it, additions inside an
 * unchanged block comment or multiline string are recognised too.
 * Pure module.
 */

import { maskLines } from './change-insights.js';
import { dialectForPath, languageOfDialect } from './types.js';
import type { AddedLine, ChangedFile } from './diff-parser.js';

const TEST_NAME_TS = /\b(?:it|test|describe)(?:\.\w+)*\s*\(\s*['"`]([^'"`]+)['"`]/;
const TEST_NAME_PY = /\bdef\s+(test_\w+)\s*\(/;

/**
 * The declaration keyword must sit in real code: with the line's comment and
 * string state masked out, a match whose keyword lies in a blanked span is a
 * commented-out or quoted name, never a live test.
 */
function testNameOn(l: AddedLine, code: string | undefined): string | null {
  const m = TEST_NAME_TS.exec(l.content) ?? TEST_NAME_PY.exec(l.content);
  if (m === null || m[1] === undefined) return null;
  return code === undefined || code.slice(m.index, m.index + 3).trim() !== '' ? m[1] : null;
}

export function extractAddedTestNames(files: readonly ChangedFile[], texts?: ReadonlyMap<string, string>): string[] {
  const names: string[] = [];
  for (const f of files) {
    const dialect = dialectForPath(f.path) ?? (f.oldPath === undefined ? null : dialectForPath(f.oldPath));
    const lang = dialect === null ? null : languageOfDialect(dialect);
    const text = texts?.get(f.path as string);
    const codes =
      lang === null
        ? []
        : text === undefined
          ? maskLines(f.addedLines, lang, f.path)
          : maskLines(text.split('\n').map((content, i) => ({ lineNumber: i + 1, content })), lang, f.path);
    for (const [i, l] of f.addedLines.entries()) {
      const name = testNameOn(l, lang === null ? undefined : text === undefined ? codes[i] : (codes[l.lineNumber - 1] ?? ''));
      if (name !== null) names.push(name);
    }
  }
  return [...new Set(names)].sort();
}
