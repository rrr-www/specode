/**
 * Layer boundary sensor: declared `boundaries` rules → per-import violations.
 * Static import extraction over comment/string/regex-masked code (TS/JS +
 * Python), no AST, no extra dependencies. Pure module.
 */

import picomatch from 'picomatch';
import { at, comparePaths, dialectForPath, isJsxPath, languageOfDialect, toPosixPath } from './types.js';
import type { PosixPath, Violation } from './types.js';
import type { BoundaryRule } from './config.js';
import { extractImportsWithMembers } from './import-extract.js';
import type { ImportRefWithMembers } from './import-extract.js';
import { forbidMatches, resolveImport } from './import-resolve.js';

export { extractImports } from './import-extract.js';
export type { ImportKind, ImportRef } from './import-extract.js';
export { resolveImport } from './import-resolve.js';
export type { ResolvedImport } from './import-resolve.js';

export interface SourceFile {
  readonly path: PosixPath;
  readonly content: string;
}

export interface BoundaryViolation extends Violation {
  readonly code: 'BOUNDARY_VIOLATION';
  readonly rule: string;
  readonly imported: string;
  readonly adrRef?: string;
}

/** True when the file is governed by at least one boundary rule. */
export function matchesBoundaryFrom(path: PosixPath, rules: readonly BoundaryRule[]): boolean {
  return rules.some((r) => r.from.some((g) => picomatch.isMatch(path, g, { dot: true })));
}

/**
 * Specifiers an import denotes: itself, plus `..name` for `from .. import
 * name` and `pkg.name` for `from pkg import name` (the name may be a submodule).
 */
function specifiersOf(imp: ImportRefWithMembers): string[] {
  return [
    imp.specifier,
    ...(imp.names ?? []).map((n) => `${imp.specifier}${n}`),
    ...(imp.members ?? []).map((n) => `${imp.specifier}.${n}`),
  ];
}

/** Scan files for forbidden imports. Deterministic: sorted by file/line/rule. */
export function checkBoundaries(
  files: readonly SourceFile[],
  rules: readonly BoundaryRule[],
): BoundaryViolation[] {
  const out: Array<BoundaryViolation & { readonly file: PosixPath; readonly line: number }> = [];
  for (const file of files) {
    const dialect = dialectForPath(file.path);
    if (dialect === null) continue;
    const lang = languageOfDialect(dialect);
    const path = toPosixPath(file.path);
    const matching = rules.filter((r) => r.from.some((g) => picomatch.isMatch(path, g, { dot: true })));
    if (matching.length === 0) continue;
    const srcLines = file.content.split('\n');
    for (const imp of extractImportsWithMembers(file.content, lang, { jsx: isJsxPath(path) })) {
      const resolved = specifiersOf(imp).map((s) => resolveImport(path, s, lang, imp.base));
      for (const rule of matching) {
        let hit: { forbid: string; imported: string } | undefined;
        for (const r of resolved) {
          const forbid = rule.forbidImports.find((f) => forbidMatches(f, r, lang));
          if (forbid !== undefined) {
            hit = { forbid, imported: r.specifier };
            break;
          }
        }
        if (hit === undefined) continue;
        const snippet = at(srcLines, imp.line - 1).trim();
        out.push({
          code: 'BOUNDARY_VIOLATION',
          rule: rule.name,
          file: path,
          line: imp.line,
          imported: hit.imported,
          snippet,
          message: `Boundary '${rule.name}' violated: ${path} imports forbidden '${hit.imported}'`,
          why: `Rule '${rule.name}' forbids '${hit.forbid}' for files matching ${rule.from.join(', ')}${rule.adr !== undefined ? ` (ADR: ${rule.adr})` : ''}.`,
          fix: `Move the dependency behind an interface owned by '${rule.name}' and inject it, instead of importing '${hit.imported}' directly.`,
          ...(rule.adr !== undefined ? { adrRef: rule.adr } : {}),
        });
      }
    }
  }
  return out.sort(
    (a, b) =>
      comparePaths(a.file, b.file) ||
      a.line - b.line ||
      comparePaths(a.rule, b.rule),
  );
}
