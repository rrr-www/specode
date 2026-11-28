/**
 * Line signatures for the change insights, matched against masked code
 * (string contents and comments blanked, so offsets match the original).
 * Pure module.
 */

import type { Language } from './types.js';

const ID = String.raw`[A-Za-z_$][\w$]*`;
/** Start of a statement-like position: not part of a longer identifier or a member access. */
const START = String.raw`(?:^|[^\w$.])`;

const TS_DECLS: readonly RegExp[] = [
  new RegExp(String.raw`${START}(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(${ID})`),
  new RegExp(
    String.raw`${START}(?:export\s+)?(?:const|let|var)\s+(${ID})\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|${ID}\s*=>)`,
  ),
  new RegExp(String.raw`${START}(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(${ID})`),
  // A method's parameter list holds no `(`: `setTimeout(function () {` is a call, not a declaration.
  new RegExp(
    String.raw`^\s*(?:(?:public|private|protected|static|async|override|get|set)\s+)*(${ID})\s*\([^()]*\)\s*(?::\s*[^={;()]+)?\{\s*$`,
  ),
];
const PY_DECLS: readonly RegExp[] = [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, /^\s*class\s+([A-Za-z_]\w*)/];

/** Words a method-shaped line can start with that are statements, not declarations. */
const NOT_A_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with', 'else']);

/** Name declared on a masked line, or null. */
export function declaredName(code: string, lang: Language): string | null {
  for (const re of lang === 'python' ? PY_DECLS : TS_DECLS) {
    const name = re.exec(code)?.[1];
    if (name !== undefined && !NOT_A_METHOD.has(name)) return name;
  }
  return null;
}

const TS_BRANCH = new RegExp(String.raw`${START}(?:if\s*\(|switch\s*\(|case\s+[^:]+:|catch\b|else\b)`);
// `case` / `match` are soft keywords: only a line ending in `:` opens a branch (`case = load()` does not).
const PY_BRANCH = /^\s*(?:if\b|elif\b|else\s*:|except\b|(?:case|match)\b.*:\s*$)/;

/** True when a masked line opens a branch (`if`, `else`, `case`, `catch`, …). */
export function opensBranch(code: string, lang: Language): boolean {
  return (lang === 'python' ? PY_BRANCH : TS_BRANCH).test(code);
}

const TS_EXPORT = new RegExp(
  String.raw`^\s*export\s+(?:declare\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?|const|let|var|abstract\s+class|class|interface|type|enum|namespace)\s+(${ID})`,
);
const TS_EXPORT_LIST = /^\s*export\s+(?:type\s+)?\{([^}]*)\}/;
const PY_PUBLIC_DEF = /^(?:async\s+)?(def|class)\s+([A-Za-z]\w*)/;

/** Names of an export-list fragment (`a, b as c` → `a`, `c`). */
function listNames(fragment: string): { kind: string; name: string }[] {
  return fragment
    .split(',')
    .map((part) => part.trim().split(/\s+as\s+/).pop()?.trim() ?? '')
    .filter((n) => /^[A-Za-z_$][\w$]*$/.test(n))
    .map((name) => ({ kind: 'export', name }));
}

/** `export {` (or `export type {`) left open on this line. */
const TS_EXPORT_LIST_OPEN = /^\s*export\s+(?:type\s+)?\{([^}]*)$/;

/**
 * Exported names on each line of a run of masked TS lines, following
 * multi-line `export { … }` lists. A run restarts wherever the line numbers
 * skip; `openAt(lineNumber)` says whether a list is already open there (from
 * git's hunk heading, since `-U0` diffs carry no context lines).
 */
export function exportedNamesByLine(
  codes: readonly string[],
  lineNumbers: readonly number[],
  lang: Language,
  openAt: (lineNumber: number) => boolean,
): (readonly { kind: string; name: string }[])[] {
  if (lang === 'python') return codes.map((c) => exportedNames(c, lang));
  let inList = false;
  let prev = Number.NaN;
  return codes.map((code, i) => {
    const n = lineNumbers[i] ?? 0;
    if (n !== prev + 1) inList = openAt(n);
    prev = n;
    if (inList) {
      const close = code.indexOf('}');
      if (close >= 0) inList = false;
      return listNames(close >= 0 ? code.slice(0, close) : code);
    }
    const open = TS_EXPORT_LIST_OPEN.exec(code);
    if (open !== null) {
      inList = true;
      return listNames(open[1] ?? '');
    }
    return exportedNames(code, lang);
  });
}

/** True when a hunk heading (the line git shows after `@@ … @@`) opens an export list. */
export function headingOpensExportList(heading: string): boolean {
  return TS_EXPORT_LIST_OPEN.test(heading);
}

/** Public names a masked line exports, each with how it is described (`export` / `def` / `class`). */
export function exportedNames(code: string, lang: Language): readonly { kind: string; name: string }[] {
  if (lang === 'python') {
    const m = PY_PUBLIC_DEF.exec(code);
    return m?.[1] !== undefined && m[2] !== undefined ? [{ kind: m[1], name: m[2] }] : [];
  }
  const decl = TS_EXPORT.exec(code)?.[1];
  if (decl !== undefined) return [{ kind: 'export', name: decl }];
  const list = TS_EXPORT_LIST.exec(code)?.[1];
  return list === undefined ? [] : listNames(list);
}

const SQL_DESTRUCTIVE = /\bDROP\s+(?:TABLE|COLUMN|VIEW|INDEX|SCHEMA)\b|\bALTER\s+TABLE\b.*\b(?:DROP|RENAME)\b|\bTRUNCATE\b/i;

/** The destructive statement on an SQL line (comment stripped), or null. */
export function destructiveSql(line: string): string | null {
  const code = line.replace(/--.*$/, '').trim();
  return SQL_DESTRUCTIVE.test(code) ? code : null;
}
