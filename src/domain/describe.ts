/**
 * `specode describe` — a code-to-spec document. The deterministic core of
 * the command: a per-file outline (declarations + decision points) built
 * from masked source text, spec-draft candidates derived from that
 * structure, citation verification for LLM drafts, and the Markdown
 * rendering. Pure module — output depends only on inputs.
 */

import { declaredName, exportedNames, opensBranch } from './change-insight-patterns.js';
import { verifyCitations } from './decision-card.js';
import { mdCode, mdText } from './markdown-safe.js';
import { scanPyLine } from './py-scanner.js';
import type { PyState } from './py-scanner.js';
import { scanTsLine } from './ts-scanner.js';
import type { TsState } from './ts-state.js';
import { comparePaths, isJsxPath, languageForPath } from './types.js';
import type { Language, PosixPath } from './types.js';
import { describeText } from './describe-text.js';
import type { DescribeText } from './describe-text.js';

/** Files handed to the command beyond this count are skipped (over_limit). */
export const MAX_DESCRIBE_FILES = 50;
/** Per-file content cap (chars) before outlining and before any LLM send. */
export const MAX_DESCRIBE_FILE_CHARS = 20_000;
/** Total spec-draft rows in the document (static + verified LLM). */
export const MAX_DESCRIBE_DRAFTS = 50;
/** Snippet of a decision line kept in the outline / draft text. */
const SNIPPET_MAX = 120;

/** A file the command resolved and read (content already LF-normalized). */
export interface DescribeTarget {
  readonly path: PosixPath;
  readonly content: string;
  /** True when the caller cut the content at MAX_DESCRIBE_FILE_CHARS. */
  readonly truncated?: boolean;
}

export interface OutlineDecl {
  readonly name: string;
  readonly line: number;
  readonly exported: boolean;
}

export type DecisionKind = 'branch' | 'return' | 'throw';

export interface DecisionPoint {
  readonly kind: DecisionKind;
  readonly line: number;
  /** Masked code of the line, trimmed and length-capped. */
  readonly snippet: string;
}

export interface FileOutline {
  readonly path: PosixPath;
  readonly language: Language | null;
  readonly lineCount: number;
  readonly truncated: boolean;
  readonly declarations: readonly OutlineDecl[];
  readonly decisions: readonly DecisionPoint[];
}

const TS_RETURN = /(?:^|[^\w$.])return\b/;
const TS_THROW = /(?:^|[^\w$.])throw\b/;
const PY_RETURN = /^\s*return\b/;
const PY_THROW = /^\s*raise\b/;

function snippet(code: string): string {
  const t = code.trim();
  return t.length <= SNIPPET_MAX ? t : `${t.slice(0, SNIPPET_MAX)}…`;
}

/**
 * Structural outline of one file. Comments and strings are masked line by
 * line (the lexer state carries across contiguous lines), so branch words
 * inside them are never decisions. Unknown languages yield an empty
 * outline — describing them is not an error.
 */
export function outlineFile(target: DescribeTarget): FileOutline {
  const path = target.path;
  const language = languageForPath(path);
  const lines = target.content === '' ? [] : target.content.split('\n');
  const lineCount = lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
  const declarations: OutlineDecl[] = [];
  const decisions: DecisionPoint[] = [];
  if (language !== null) {
    const ts: TsState = { inBlockComment: false, jsx: isJsxPath(path) };
    const py: PyState = { inTriple: null, inTripleF: false, fDepth: 0 };
    for (let i = 0; i < lineCount; i++) {
      const raw = lines[i] ?? '';
      const masked = language === 'python' ? scanPyLine(raw, py).code : scanTsLine(raw, ts).code;
      const n = i + 1;
      const name = declaredName(masked, language);
      if (name !== null) {
        declarations.push({ name, line: n, exported: exportedNames(masked, language).some((e) => e.name === name) });
      }
      if (opensBranch(masked, language)) decisions.push({ kind: 'branch', line: n, snippet: snippet(masked) });
      if ((language === 'python' ? PY_RETURN : TS_RETURN).test(masked)) {
        decisions.push({ kind: 'return', line: n, snippet: snippet(masked) });
      }
      if ((language === 'python' ? PY_THROW : TS_THROW).test(masked)) {
        decisions.push({ kind: 'throw', line: n, snippet: snippet(masked) });
      }
    }
  }
  return {
    path,
    language,
    lineCount,
    truncated: target.truncated === true,
    declarations,
    decisions,
  };
}

export interface SpecDraft {
  readonly file: PosixPath;
  readonly line: number;
  readonly text: string;
  readonly source: 'static' | 'llm';
  /** false when the file:line citation cannot be confirmed (LLM items only). */
  readonly verified?: boolean;
}

/** One LLM-supplied description line (verified the same way as drafts). */
export interface DescribeItem {
  readonly file: PosixPath;
  readonly line: number;
  readonly text: string;
  readonly verified?: boolean;
}

const byDraft = (a: SpecDraft, b: SpecDraft): number =>
  comparePaths(a.file, b.file) || a.line - b.line || comparePaths(a.text, b.text);

/**
 * Spec candidates the outline alone supports: one contract draft per
 * exported declaration and one draft per decision point. Grounded by
 * construction (verified: true), sorted, capped.
 */
export function draftsFromOutline(outline: FileOutline, T: DescribeText = describeText('en')): SpecDraft[] {
  const drafts: SpecDraft[] = [];
  for (const d of outline.declarations) {
    if (d.exported) {
      drafts.push({ file: outline.path, line: d.line, text: T.exportDraft(d.name), source: 'static', verified: true });
    }
  }
  for (const d of outline.decisions) {
    drafts.push({ file: outline.path, line: d.line, text: T.decisionDraft(d.kind, d.snippet), source: 'static', verified: true });
  }
  return drafts.sort(byDraft).slice(0, MAX_DESCRIBE_DRAFTS);
}

/**
 * Merge LLM drafts into the static list. An LLM draft is verified only when
 * its file is among `lineCounts` and its line exists there — anything else
 * stays but is marked verified:false. Output stays sorted and capped.
 */
export function mergeDrafts(
  staticDrafts: readonly SpecDraft[],
  llmDrafts: readonly SpecDraft[],
  lineCounts: ReadonlyMap<string, number>,
): SpecDraft[] {
  return [...staticDrafts, ...verifyCitations(llmDrafts, lineCounts)].sort(byDraft).slice(0, MAX_DESCRIBE_DRAFTS);
}

/** Citation check for LLM description items, same rule as mergeDrafts. */
export const verifyItems = verifyCitations<DescribeItem>;

export interface DescribeDocInput {
  readonly files: readonly FileOutline[];
  readonly drafts: readonly SpecDraft[];
  readonly llm: 'llm' | 'fallback' | 'disabled';
  readonly skipped: readonly { readonly path: PosixPath; readonly reason: string }[];
  /** Verified LLM description lines, grouped under their cited file. */
  readonly descriptions?: readonly DescribeItem[];
}

const cite = (file: PosixPath, line: number): string => mdCode(`${file}:${line}`);

/**
 * The Markdown document: a Description section (structural outline, plus
 * LLM lines when present) and a Spec draft section (candidates). Sections
 * always render — an empty run still produces the headings. Deterministic.
 */
export function renderDescribeDoc(input: DescribeDocInput, T: DescribeText = describeText('en')): string {
  const out: string[] = [T.title, '', T.descriptionHeading, ''];
  const descByFile = new Map<string, DescribeItem[]>();
  for (const d of input.descriptions ?? []) {
    const key = d.file as string;
    descByFile.set(key, [...(descByFile.get(key) ?? []), d]);
  }
  const renderFile = (o: FileOutline): void => {
    out.push(`### ${mdCode(o.path)}${o.truncated ? ` ${T.truncatedNote}` : ''}`, '');
    const exported = o.declarations.filter((d) => d.exported);
    if (exported.length === 0 && o.decisions.length === 0) {
      out.push(`- ${T.noOutline}`);
    } else {
      if (exported.length > 0) out.push(`- exports: ${exported.map((d) => mdCode(d.name)).join(', ')}`);
      if (o.decisions.length > 0) out.push(`- decision points: ${o.decisions.length}`);
    }
    for (const d of descByFile.get(o.path as string) ?? []) {
      out.push(`- ${mdText(d.text)} — ${cite(d.file, d.line)}${d.verified === false ? ` ${T.unverified}` : ''}`);
    }
    out.push('');
  };
  for (const f of input.files) renderFile(f);
  out.push(T.draftHeading, '', T.draftIntro, '');
  for (const d of [...input.drafts].sort(byDraft)) {
    out.push(`- ${cite(d.file, d.line)} ${mdText(d.text)}${d.verified === false ? ` ${T.unverified}` : ''}`);
  }
  if (input.skipped.length > 0) {
    out.push('', T.skippedHeading, '');
    for (const s of input.skipped) out.push(`- ${mdCode(s.path)} — ${mdText(s.reason)}`);
  }
  out.push('');
  return `${out.join('\n')}\n`;
}

export type { DescribeText } from './describe-text.js';
