/**
 * Deterministic change insights for the Decision Card, from the diff alone:
 * - functions declared on added lines of source files,
 * - added branches in source files that no changed test file covers,
 * - breaking-change candidates (public exports removed and not re-added in
 *   the same file, destructive SQL on added lines).
 * Advisory only: they never become violations. Pure module.
 */

import type { AddedLine, ChangedFile } from './diff-file.js';
import { declaredName, destructiveSql, exportedNamesByLine, headingOpensExportList, opensBranch } from './change-insight-patterns.js';
import { scanPyLine, scanTsLine } from './escape-hatch-scanners.js';
import type { PyState, TsState } from './escape-hatch-scanners.js';
import { comparePaths, isJsxPath, languageForPath } from './types.js';
import type { Language, PosixPath } from './types.js';

export interface InsightLocation {
  readonly file: PosixPath;
  /** New-file line for added lines; old-file line for removed exports. */
  readonly line: number;
  /** Function name, branch snippet, or breaking-change description. */
  readonly text: string;
}

export interface ChangeInsights {
  readonly changedFunctions: readonly InsightLocation[];
  readonly untestedBranches: readonly InsightLocation[];
  readonly breakingChanges: readonly InsightLocation[];
  /**
   * Source files whose removed lines were cut at MAX_REMOVED_LINES: removed
   * exports past that point were not scanned (absent when there are none).
   */
  readonly partialFiles?: readonly PosixPath[];
}

export const EMPTY_INSIGHTS: ChangeInsights = { changedFunctions: [], untestedBranches: [], breakingChanges: [] };

/** Colocated test files (`x.test.ts`, `test_x.py`, …), whether or not specPaths lists them. */
export const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.py$|(^|\/)conftest\.py$/;

export function isTestFilePath(path: PosixPath): boolean {
  return TEST_FILE_RE.test(path);
}

const SNIPPET_MAX = 120;

/** Masked code of each line; the lexer restarts wherever the diff skips lines. */
export function maskLines(lines: readonly AddedLine[], lang: Language, path: string): string[] {
  const out: string[] = [];
  let ts: TsState = { inBlockComment: false, templates: [], jsx: isJsxPath(path) };
  let py: PyState = { inTriple: null, inTripleF: false, fDepth: 0 };
  let prev = -1;
  for (const l of lines) {
    if (l.lineNumber !== prev + 1) {
      ts = { inBlockComment: false, templates: [], jsx: isJsxPath(path) };
      py = { inTriple: null, inTripleF: false, fDepth: 0 };
    }
    prev = l.lineNumber;
    out.push(lang === 'python' ? scanPyLine(l.content, py).code : scanTsLine(l.content, ts).code);
  }
  return out;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Module name a test would refer to: the file stem, or the directory for an index file. */
function moduleStem(path: string): string {
  const parts = path.split('/');
  const base = (parts[parts.length - 1] ?? '').replace(/\.[^.]+$/, '').replace(/\.d$/, '');
  return base === 'index' || base === '__init__' ? (parts[parts.length - 2] ?? base) : base;
}

/** Stem of a test file without its test affixes (`shipping.spec.ts` → `shipping`). */
function testStem(path: string): string {
  return moduleStem(path).replace(/\.(test|spec)$/, '').replace(/^test_/, '').replace(/_test$/, '');
}

function coveredBy(source: PosixPath, tests: readonly ChangedFile[]): boolean {
  const stem = moduleStem(source);
  const s = escapeRe(stem);
  const ref = new RegExp(
    String.raw`(?:from|import|require\s*\()\s*['"\x60][^'"\x60]*\b${s}(?:\.[\w]+)*['"\x60]|\bfrom\s+[\w.]*\b${s}\s+import\b|^\s*import\s+[\w.]*\b${s}\b`,
  );
  return tests.some((t) => testStem(t.path) === stem || t.addedLines.some((l) => ref.test(l.content)));
}

function sqlInsights(f: ChangedFile): InsightLocation[] {
  const out: InsightLocation[] = [];
  for (const l of f.addedLines) {
    const stmt = destructiveSql(l.content);
    if (stmt !== null) out.push({ file: f.path, line: l.lineNumber, text: `destructive SQL: ${stmt.slice(0, SNIPPET_MAX)}` });
  }
  return out;
}

/** Exported names on each given line, following multi-line `export { … }` lists across hunk headings. */
function namesByLine(f: ChangedFile, lines: readonly AddedLine[], codes: readonly string[], lang: Language, side: 'old' | 'new') {
  const open = new Set(
    (f.hunkHeadings ?? [])
      .filter((h) => headingOpensExportList(h.text))
      .flatMap((h) => {
        const first = side === 'old' ? h.firstOld : h.firstNew;
        return first === undefined ? [] : [first];
      }),
  );
  return exportedNamesByLine(codes, lines.map((l) => l.lineNumber), lang, (n) => open.has(n));
}

/**
 * Exports on removed lines that are not exported again on an added line of
 * the same file or of a new file (a declaration moved or split into a new
 * module). An unrelated export of the same name elsewhere does not hide it.
 */
function removedExports(f: ChangedFile, lang: Language, stillExported: ReadonlySet<string>): InsightLocation[] {
  const removed = f.removedLines ?? [];
  if (removed.length === 0) return [];
  const out: InsightLocation[] = [];
  const seen = new Set<string>();
  namesByLine(f, removed, maskLines(removed, lang, f.path), lang, 'old').forEach((names, i) => {
    for (const e of names) {
      if (stillExported.has(e.name) || seen.has(e.name)) continue;
      seen.add(e.name);
      // Removed lines carry old-file line numbers: point at the old path of a renamed file.
      out.push({ file: f.oldPath ?? f.path, line: removed[i]?.lineNumber ?? 0, text: `${e.kind} \`${e.name}\` removed` });
    }
  });
  return out;
}

/**
 * Analyze the parsed diff. `isSpec` says which paths are spec files; those
 * and colocated test files are never analyzed as source, and their added
 * lines decide which source files count as covered by a test change.
 */
export function analyzeChanges(files: readonly ChangedFile[], isSpec: (p: PosixPath) => boolean): ChangeInsights {
  const isTest = (p: PosixPath): boolean => isSpec(p) || isTestFilePath(p);
  // A deleted test covers nothing: deleting `shipping.test.ts` must not hide a new branch in `shipping.ts`.
  const tests = files.filter((f) => !f.isBinary && f.status !== 'deleted' && isTest(f.path));
  const changedFunctions: InsightLocation[] = [];
  const untestedBranches: InsightLocation[] = [];
  const breakingChanges: InsightLocation[] = [];
  const sources = [...files]
    .sort((a, b) => comparePaths(a.path, b.path))
    .filter((f) => !f.isBinary && !isTest(f.path));
  const masked = new Map<ChangedFile, { lang: Language; added: string[] }>();
  for (const f of sources) {
    const lang = languageForPath(f.path);
    if (lang !== null && !/\.sql$/i.test(f.path)) masked.set(f, { lang, added: maskLines(f.addedLines, lang, f.path) });
  }
  const exportsOf = new Map<ChangedFile, Set<string>>();
  for (const [f, { lang, added }] of masked) {
    exportsOf.set(f, new Set(namesByLine(f, f.addedLines, added, lang, 'new').flatMap((ns) => ns.map((e) => e.name))));
  }
  const inNewFiles = new Set([...exportsOf].flatMap(([f, ns]) => (f.status === 'added' ? [...ns] : [])));
  for (const f of sources) {
    if (/\.sql$/i.test(f.path)) {
      breakingChanges.push(...sqlInsights(f));
      continue;
    }
    const m = masked.get(f);
    if (m === undefined) continue;
    const { lang, added } = m;
    const stillExported = new Set([...inNewFiles, ...(exportsOf.get(f) ?? [])]);
    breakingChanges.push(...removedExports(f, lang, stillExported));
    const covered = coveredBy(f.path, tests);
    const seen = new Set<string>();
    added.forEach((code, i) => {
      const at = f.addedLines[i];
      if (at === undefined) return;
      const name = declaredName(code, lang);
      if (name !== null && !seen.has(name)) {
        seen.add(name);
        changedFunctions.push({ file: f.path, line: at.lineNumber, text: name });
      }
      if (!covered && opensBranch(code, lang)) {
        untestedBranches.push({ file: f.path, line: at.lineNumber, text: at.content.trim().slice(0, SNIPPET_MAX) });
      }
    });
  }
  const partialFiles = sources.filter((f) => f.removedLinesTruncated === true && masked.has(f)).map((f) => f.path);
  return { changedFunctions, untestedBranches, breakingChanges, ...(partialFiles.length > 0 ? { partialFiles } : {}) };
}
