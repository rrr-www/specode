/**
 * Static import extraction over comment/string/regex-masked source text
 * (TS/JS + Python), no AST. The whole file is masked line by line and then
 * searched as one string, so statements spanning lines are found; offsets map
 * back to the original text because masking preserves every column.
 * Pure module.
 */

import { scanPyLine, scanTsLine } from './escape-hatch-scanners.js';
import type { PyState, TsState } from './escape-hatch-scanners.js';
import { CALL, factoryLoads } from './import-factory.js';
import { pyDynamicSpecifier } from './import-py-dynamic.js';
import { at } from './types.js';
import type { Language } from './types.js';

export type ImportKind = 'import' | 'export' | 'dynamic' | 'require' | 'python';

export interface ImportRef {
  readonly line: number;
  readonly specifier: string;
  readonly kind: ImportKind;
  /** Imported names of a dot-only relative Python import (`from .. import a`). */
  readonly names?: readonly string[];
  /**
   * Directory a relative specifier resolves against, relative to the
   * importing file's directory, when the loader names one other than the
   * file itself (`createRequire(new URL('../infra/', import.meta.url))`).
   */
  readonly base?: string;
}

export interface ExtractOptions {
  /** Read the source as JSX (`.tsx` / `.jsx`, see `isJsxPath`): text between tags is not code. */
  readonly jsx?: boolean;
}

/** An ImportRef plus the names a Python `from pkg import a, b` pulls out of a module. */
export interface ImportRefWithMembers extends ImportRef {
  /** Imported names when the specifier names a module (`from pkg import a`, `from .pkg import a`). */
  readonly members?: readonly string[];
}

/** Each pattern ends at the opening quote of the specifier; loaders (not `from` / `import 'x'`) need a lone literal argument. */
const TS_QUOTED: ReadonlyArray<readonly [RegExp, ImportKind | 'static']> = [
  [/(?<![\w$.])from\s*(['"])/g, 'static'],
  [/(?<![\w$.])import\s*(['"])/g, 'import'],
  [/(?<![\w$.])import\s*\(\s*(['"`])/g, 'dynamic'],
  [new RegExp(String.raw`(?<![\w$.])require${CALL}`, 'g'), 'require'],
  // Loaders that are not a bare `require(`: `module.require`, `require.main.require`, `process.getBuiltinModule`.
  [new RegExp(String.raw`(?<![\w$])(?:module|main)\s*\??\.\s*require${CALL}`, 'g'), 'require'],
  [new RegExp(String.raw`(?<![\w$])getBuiltinModule${CALL}`, 'g'), 'require'],
];
/**
 * An `import` / `export` keyword that starts a statement. One that is an
 * imported or exported name (`import { export as x }`, `export { x as
 * import }`) or an object key follows `{` / `,` or is followed by `as`, `,`,
 * `}` or `:` instead — except `as from` / `as,`, a default import named `as`.
 */
const TS_STATEMENT_RE = /(?<![\w$.])(?<![{,]\s*)(import|export)(?![\w$])(?!\s*(?:as(?![\w$])(?!\s*(?:from(?![\w$])|,))|[,}:]))/g;

const PY_FROM_RE = /(?<![\w.])from[ \t]+([.\w]+)[ \t]+import(?!\w)[ \t]*(\([^)]*\)|[^\n;]*)/g;
const PY_IMPORT_RE = /(?<![\w.])import[ \t]+([\w., \t]+)/g;
const PY_DYNAMIC_RE = /(?<![\w.])(?:(?:importlib[ \t]*\.[ \t]*)?(import_module)|__import__)\s*\(\s*(['"])/g;
const PY_MODULE_RE = /^([\w.]+)/;

/** An import plus the offset it was found at (for source-order sorting). */
type Located = { readonly pos: number; readonly ref: ImportRef; readonly members?: readonly string[] };

interface Masked {
  readonly code: string;
  readonly original: string;
  /** Offset of each line start, for offset → line mapping. */
  readonly starts: readonly number[];
}

/**
 * Mask the whole file. A line the TS masker marks `uncertain` (more readings
 * than it follows) is still used: the mask may then hide code, so an import
 * on such a line can be missed. Escape-hatch detection (when enabled for the
 * language) reports every such added line as unverifiable, which covers a
 * newly added hidden import as well; boundaries do not report it twice.
 */
function mask(sourceText: string, lang: Language, jsx: boolean): Masked {
  const ts: TsState = { inBlockComment: false, templates: [], jsx };
  const py: PyState = { inTriple: null, inTripleF: false, fDepth: 0 };
  const lines = sourceText.split('\n');
  const starts: number[] = [];
  let offset = 0;
  const code = lines.map((raw) => {
    starts.push(offset);
    offset += raw.length + 1;
    return lang === 'python' ? scanPyLine(raw, py).code : scanTsLine(raw, ts).code;
  });
  return { code: code.join('\n'), original: lines.join('\n'), starts };
}

function lineOf(m: Masked, offset: number): number {
  let lo = 0;
  let hi = m.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (at(m.starts, mid) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** Index of the quote closing the literal opened at `open`, or -1. */
function closeOf(code: string, open: number): number {
  return code.indexOf(code.charAt(open), open + 1);
}

/**
 * Specifier of the literal whose opening quote ends the match, or null when
 * unterminated, empty, or a template with substitutions. With `lone`, the
 * literal must be the whole argument (`,` or `)` follows): `'app.' + name`
 * names no module that can be resolved statically.
 */
function literalAt(m: Masked, open: number, lone: boolean): string | null {
  const q = m.code.charAt(open);
  const close = closeOf(m.code, open);
  if (close < 0) return null;
  const spec = m.original.slice(open + 1, close);
  if (spec.length === 0 || (q === '`' && (spec.includes('${') || spec.includes('\n')))) return null;
  if (lone && !/^\s*[,)]/.test(m.code.slice(close + 1, close + 200))) return null;
  return spec;
}

/** Offsets and kinds of every import/export keyword, in source order. */
function statementKeywords(m: Masked): Array<{ readonly pos: number; readonly kind: ImportKind }> {
  return [...m.code.matchAll(TS_STATEMENT_RE)].map((k) => ({
    pos: k.index,
    kind: k[1] === 'export' ? 'export' : 'import',
  }));
}

/** Kind of a `from '…'` clause: the nearest preceding import/export keyword. */
function staticKind(keywords: ReturnType<typeof statementKeywords>, offset: number): ImportKind {
  let lo = 0;
  let hi = keywords.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at(keywords, mid).pos < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo === 0 ? 'import' : at(keywords, lo - 1).kind;
}

function tsImports(m: Masked): Located[] {
  const refs: Located[] = [];
  const keywords = statementKeywords(m);
  const seen = new Set<number>();
  const add = (open: number, kind: ImportKind, lone: boolean, base = '.'): void => {
    const specifier = seen.has(open) ? null : literalAt(m, open, lone);
    if (specifier === null) return;
    seen.add(open);
    const ref: ImportRef = { line: lineOf(m, open), specifier, kind };
    refs.push({ pos: open, ref: base === '.' ? ref : { ...ref, base } });
  };
  // Factory loads first: where `require` is bound to a factory, its base wins over the caller's directory.
  for (const load of factoryLoads(m.code, m.original)) {
    // A relative name resolves against the loader's base: unknown base, unresolvable name.
    if (load.base !== null) add(load.open, 'require', true, load.base);
    else if (!m.original.startsWith('.', load.open + 1)) add(load.open, 'require', true);
    else seen.add(load.open);
  }
  for (const [re, k] of TS_QUOTED) {
    for (const hit of m.code.matchAll(re)) {
      const open = hit.index + hit[0].length - 1;
      if (k === 'static') add(open, staticKind(keywords, hit.index), false);
      else add(open, k, k !== 'import');
    }
  }
  return refs;
}

function firstWords(list: string): string[] {
  const out: string[] = [];
  for (const segment of list.split(',')) {
    const word = PY_MODULE_RE.exec(segment.trim())?.[1];
    if (word !== undefined) out.push(word);
  }
  return out;
}

function pyImports(m: Masked): Located[] {
  const refs: Located[] = [];
  const fromImportKeywords = new Set<number>();
  // A backslash continuation joins physical lines: blank it (same length, so offsets and line numbers hold).
  const code = m.code.replace(/\\\r?\n/g, (seam) => ' '.repeat(seam.length));
  for (const hit of code.matchAll(PY_FROM_RE)) {
    const specifier = at(hit, 1);
    const imported = firstWords(at(hit, 2).replace(/[()]/g, ''));
    const dotOnly = /^\.+$/.test(specifier);
    const names = dotOnly ? imported : [];
    fromImportKeywords.add(hit.index + hit[0].indexOf('import', 4 + specifier.length));
    const base = { line: lineOf(m, hit.index), specifier, kind: 'python' as const };
    const ref = names.length > 0 ? { ...base, names } : base;
    refs.push(!dotOnly && imported.length > 0 ? { pos: hit.index, ref, members: imported } : { pos: hit.index, ref });
  }
  for (const hit of code.matchAll(PY_IMPORT_RE)) {
    if (fromImportKeywords.has(hit.index)) continue;
    for (const specifier of firstWords(at(hit, 1))) {
      refs.push({ pos: hit.index, ref: { line: lineOf(m, hit.index), specifier, kind: 'python' } });
    }
  }
  const lone = { ...m, code };
  for (const hit of code.matchAll(PY_DYNAMIC_RE)) {
    const open = hit.index + hit[0].length - 1;
    const literal = literalAt(lone, open, true);
    const specifier =
      literal === null ? null : pyDynamicSpecifier(code, m.original, closeOf(code, open), literal, hit[1] !== undefined);
    if (specifier !== null) refs.push({ pos: open, ref: { line: lineOf(m, open), specifier, kind: 'python' } });
  }
  return refs;
}

function locate(sourceText: string, lang: Language, options: ExtractOptions): Located[] {
  const m = mask(sourceText, lang, options.jsx === true);
  const refs = lang === 'python' ? pyImports(m) : tsImports(m);
  return refs.sort((a, b) => a.pos - b.pos);
}

/** Extract import references from source text (comments/strings/regexes ignored). */
export function extractImports(sourceText: string, lang: Language, options: ExtractOptions = {}): ImportRef[] {
  return locate(sourceText, lang, options).map((r) => r.ref);
}

/**
 * `extractImports` plus the members of Python `from <module> import …`: each
 * may itself be a submodule (`from src import adapters` loads `src/adapters`),
 * so boundary rules must be able to check `<module>.<member>` as well.
 */
export function extractImportsWithMembers(
  sourceText: string,
  lang: Language,
  options: ExtractOptions = {},
): ImportRefWithMembers[] {
  return locate(sourceText, lang, options).map((r) => (r.members !== undefined ? { ...r.ref, members: r.members } : r.ref));
}
