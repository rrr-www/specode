/**
 * Mutant generation for diff-scoped mutation testing: minimal safe mutants
 * over changed lines only (comparison/logical/boolean flips, ±1 offsets,
 * early-return deletion). Deterministic generation, ordering, sampling.
 * Pure module — no I/O.
 */

import { scanTsLine, scanPyLine } from './escape-hatch-scanners.js';
import type { TsState, PyState } from './escape-hatch-scanners.js';
import { at, isJsxPath } from './types.js';
import type { Language, PosixPath } from './types.js';
import type { Mutant, MutantKind } from './mutation.js';
import {
  braceDelta,
  isBinaryArithmetic,
  isCompleteReturn,
  isSafeRelational,
  isValueBoolean,
  maskRegexLiterals,
  TS_TYPE_BLOCK_START,
} from './mutation-sites.js';

interface Candidate {
  readonly start: number;
  readonly end: number;
  readonly original: string;
  readonly replacement: string;
  readonly kind: MutantKind;
}

const TS_SKIP_LINE = /^\s*(import|export\s+type|interface|type|declare|enum)\b/;
const PY_SKIP_LINE = /^\s*(import|from)\b/;
const TS_CMP_RE = /===|!==|==|!=|>=|<=|=>|>|</g;
const TS_LOG_RE = /&&|\|\|/g;
const TS_BOOL_RE = /\btrue\b|\bfalse\b/g;
const PY_LOG_RE = /\band\b|\bor\b/g;
const PY_BOOL_RE = /\bTrue\b|\bFalse\b/g;
const OFFSET_RE = /([+-])(\s*)1(?![\w.])/g;
const RETURN_RE = /^\s*return\b/;
// Whole operator runs (`**`, `//`, `+=`, `->`…): only a lone char is a candidate.
const ARITH_RE = /[-+*/%]+=?/g;
const ARITH_FLIP: Record<string, string> = { '+': '-', '-': '+', '*': '/', '/': '*', '%': '*' };
// `a - 1` / `a + 1` is already a boundary (±1) mutant: never duplicate it.
const OFFSET_AHEAD = /^\s*1(?![\w.])/;

const CMP_FLIP: Record<string, string> = {
  '>': '>=',
  '<': '<=',
  '>=': '>',
  '<=': '<',
  '===': '!==',
  '!==': '===',
  '==': '!=',
  '!=': '==',
};

type SiteMap = (tok: string, masked: string, start: number) => { rep: string; kind: MutantKind } | null;

function collect(out: Candidate[], re: RegExp, masked: string, map: SiteMap): void {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(masked)) !== null) {
    const r = map(m[0], masked, m.index);
    if (r === null) continue;
    out.push({
      start: m.index,
      end: m.index + m[0].length,
      original: m[0],
      replacement: r.rep,
      kind: r.kind,
    });
  }
}

function tsComparison(tok: string, masked: string, start: number, raw: string): { rep: string; kind: MutantKind } | null {
  const rep = CMP_FLIP[tok];
  if (rep === undefined) return null; // `=>` (arrow) never mutates
  if (/[<>]/.test(tok) && !isSafeRelational(masked, start, tok, raw)) return null;
  return { rep, kind: 'comparison' };
}

function arithmetic(tok: string, masked: string, start: number, raw: string): { rep: string; kind: MutantKind } | null {
  const rep = ARITH_FLIP[tok];
  if (rep === undefined || !isBinaryArithmetic(masked, start, tok, raw)) return null;
  if ((tok === '+' || tok === '-') && OFFSET_AHEAD.test(masked.slice(start + 1))) return null;
  return { rep, kind: 'arithmetic' };
}

function offsetFlip(m: string): string {
  const sign = m[0] === '+' ? '-' : '+';
  return `${sign}${m.slice(1)}`;
}

interface LineCtx {
  readonly masked: string;
  readonly raw: string;
  readonly prev: string | undefined;
  readonly next: string | undefined;
  readonly lang: Language;
}

function lineCandidates(ctx: LineCtx): Candidate[] {
  const { masked, raw, lang } = ctx;
  const out: Candidate[] = [];
  if (lang === 'typescript') {
    collect(out, TS_CMP_RE, masked, (tok, m, start) => tsComparison(tok, m, start, raw));
    collect(out, TS_LOG_RE, masked, (tok) => ({
      rep: tok === '&&' ? '||' : '&&',
      kind: 'logical',
    }));
    collect(out, TS_BOOL_RE, masked, (tok, m, start) =>
      isValueBoolean(m, start, tok) ? { rep: tok === 'true' ? 'false' : 'true', kind: 'boolean' } : null,
    );
  } else {
    collect(out, PY_LOG_RE, masked, (tok) => ({
      rep: tok === 'and' ? 'or' : 'and',
      kind: 'logical',
    }));
    collect(out, PY_BOOL_RE, masked, (tok) => ({
      rep: tok === 'True' ? 'False' : 'True',
      kind: 'boolean',
    }));
  }
  collect(out, OFFSET_RE, masked, (tok) => ({ rep: offsetFlip(tok), kind: 'boundary' }));
  collect(out, ARITH_RE, masked, (tok, m, start) => arithmetic(tok, m, start, raw));
  if (RETURN_RE.test(masked) && isCompleteReturn(masked, ctx.prev, ctx.next, lang)) {
    const indent = masked.slice(0, masked.length - masked.trimStart().length);
    out.push({
      start: 0,
      end: raw.length,
      original: raw,
      replacement: lang === 'python' ? `${indent}pass` : '',
      kind: 'return_delete',
    });
  }
  // Stable sort: same-start candidates keep generation order.
  return out.sort((a, b) => a.start - b.start);
}

/** Mask every line (comments, strings, TS regex literals); null = unmaskable. */
function maskLines(lines: readonly string[], lang: Language, jsx: boolean): (string | null)[] {
  const ts: TsState = { inBlockComment: false, templates: [], jsx };
  const py: PyState = { inTriple: null, inTripleF: false, fDepth: 0 };
  return lines.map((raw) =>
    lang === 'typescript' ? maskRegexLiterals(scanTsLine(raw, ts).code) : scanPyLine(raw, py).code,
  );
}

/**
 * Generate minimal mutants restricted to `changedLines`.
 * Comments, string/regex literals, import lines, type declarations and
 * type-only blocks (`interface X {...}`) never mutate; doubtful sites
 * (generics, JSX, shifts, type annotations, multi-line returns) are skipped.
 */
export function generateMutants(
  filePath: PosixPath,
  sourceText: string,
  changedLines: ReadonlySet<number>,
  lang: Language,
): Mutant[] {
  const out: Mutant[] = [];
  const skip = lang === 'typescript' ? TS_SKIP_LINE : PY_SKIP_LINE;
  const lines = sourceText.split('\n');
  // JSX text is not code (`.tsx` / `.jsx`); an `uncertain` line only loses mutation sites, so it is not flagged.
  const maskedLines = maskLines(lines, lang, isJsxPath(filePath));
  let typeDepth = 0;
  for (const [i, raw] of lines.entries()) {
    const masked = at(maskedLines, i);
    const lineNo = i + 1;
    if (lang === 'typescript' && masked !== null) {
      const inTypeBlock = typeDepth > 0 || TS_TYPE_BLOCK_START.test(masked);
      if (inTypeBlock) typeDepth = Math.max(0, typeDepth + braceDelta(masked));
      if (inTypeBlock) continue;
    }
    if (masked === null || !changedLines.has(lineNo) || masked.trim() === '' || skip.test(masked)) continue;
    const ctx: LineCtx = {
      masked,
      raw,
      prev: maskedLines[i - 1] ?? undefined,
      next: maskedLines[i + 1] ?? undefined,
      lang,
    };
    for (const c of lineCandidates(ctx)) {
      out.push({
        id: `L${lineNo}C${c.start}`,
        file: filePath,
        line: lineNo,
        start: c.start,
        end: c.end,
        original: c.original,
        replacement: c.replacement,
        kind: c.kind,
        description: `${c.kind}: '${c.original}' → '${c.replacement}'`,
      });
    }
  }
  return out;
}

/** Apply a mutant: splice `replacement` into `[start, end)` of its line. */
export function applyMutant(sourceText: string, mutant: Mutant): string {
  const lines = sourceText.split('\n');
  const idx = mutant.line - 1;
  if (idx < 0 || idx >= lines.length) return sourceText;
  const raw = at(lines, idx);
  lines[idx] = `${raw.slice(0, mutant.start)}${mutant.replacement}${raw.slice(mutant.end)}`;
  return lines.join('\n');
}

/**
 * Deterministic cap: non-arithmetic mutants come first — priority files
 * before the rest — then every arithmetic mutant (priority files first
 * again), preserving generation order within each group. Arithmetic only
 * fills what the budget leaves AFTER all other sites, so a priority file's
 * arithmetic mutant can never crowd out another file's comparison /
 * logical / boundary / return site.
 */
export function selectMutants(
  mutants: readonly Mutant[],
  max: number,
  isPriority?: (file: PosixPath) => boolean,
): Mutant[] {
  const rank = (m: Mutant): number =>
    (m.kind === 'arithmetic' ? 2 : 0) + (isPriority === undefined || isPriority(m.file) ? 0 : 1);
  return [0, 1, 2, 3].flatMap((r) => mutants.filter((m) => rank(m) === r)).slice(0, max);
}
