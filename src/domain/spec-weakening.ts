/**
 * Spec weakening (advisory): changes to spec files that keep the live test
 * count — so Spec Lock's count check passes, and a relock or an approved
 * spec change accepts them — but weaken what the tests check:
 * - `assertions_removed`: fewer assertions in a file than before,
 * - `matcher_weakened`: a strict check on a subject replaced by a weaker one
 *   on the same subject (`toEqual` → `toBeDefined`, `==` → truthiness),
 * - `expected_value_changed`: the same assertion with only an expected
 *   literal rewritten (`toBe(4)` → `toBe(5)`).
 * Removed and added lines are paired conservatively (identical lines first,
 * then same shape, then same subject), so moved code is never a finding.
 * Comments and strings are masked first. Findings never become violations.
 * Linear in the diff size. Pure module.
 */

import type { AddedLine, ChangedFile } from './diff-file.js';
import { maskLines } from './change-insights.js';
import { lineFacts } from './spec-weakening-lines.js';
import type { LineFacts, Matcher } from './spec-weakening-lines.js';
import { comparePaths, dialectForPath, languageOfDialect } from './types.js';
import type { Language, PosixPath } from './types.js';

export type WeakeningKind = 'assertions_removed' | 'matcher_weakened' | 'expected_value_changed';

export interface WeakeningFinding {
  /** Old path for a removed-line anchor of a renamed or deleted file, else the new path. */
  readonly file: PosixPath;
  /** New-file line when anchored on an added line, else the old-file line. */
  readonly line: number;
  readonly kind: WeakeningKind;
  /** `toEqual → toBeDefined`, `4 → 5`, `-3 / +1` (assertions removed / added): code only, never prose. */
  readonly detail: string;
}

export interface WeakeningFileStats {
  readonly file: PosixPath;
  readonly assertionsRemoved: number;
  readonly assertionsAdded: number;
  /** Removed lines were missing or cut at MAX_REMOVED_LINES: removals were not all seen. */
  readonly partial?: true;
}

export interface SpecWeakeningReport {
  readonly findings: readonly WeakeningFinding[];
  readonly files: readonly WeakeningFileStats[];
}

const DETAIL_MAX = 60;
const short = (s: string): string => (s.length > DETAIL_MAX ? `${s.slice(0, DETAIL_MAX - 1)}…` : s);

interface Side {
  readonly line: AddedLine;
  readonly facts: LineFacts;
  used: boolean;
}

const lex = (text: string, lang: Language, path: string): string[] =>
  maskLines(text.split('\n').map((content, i) => ({ lineNumber: i + 1, content })), lang, path);

/**
 * Reconstruct the pre-image of a `-U0` diff: the new text minus added lines
 * gives the unchanged sequence; removed lines slot back at their old line
 * numbers. Null when the inputs disagree (the text is not this diff's
 * post-image), so callers fall back to masking the diff lines alone.
 */
export function reconstructOldText(newText: string, added: readonly AddedLine[], removed: readonly AddedLine[]): string | null {
  const newLines = newText.split('\n');
  const addedSet = new Set(added.map((l) => l.lineNumber));
  if (addedSet.size !== added.length || added.some((l) => l.lineNumber < 1 || l.lineNumber > newLines.length)) return null;
  const unchanged = newLines.filter((_, i) => !addedSet.has(i + 1));
  const old: string[] = [];
  let ui = 0;
  let prev = 0;
  let lastRemoved = 0;
  for (const r of removed) {
    if (r.lineNumber <= prev) return null;
    while (prev + 1 < r.lineNumber) {
      const u = unchanged[ui++];
      if (u === undefined) return null;
      old.push(u);
      prev += 1;
    }
    old.push(r.content);
    prev = r.lineNumber;
    lastRemoved = r.lineNumber;
  }
  while (ui < unchanged.length) {
    const u = unchanged[ui++];
    if (u === undefined) return null;
    old.push(u);
    prev += 1;
  }
  return lastRemoved > 0 && prev < lastRemoved ? null : old.join('\n');
}

/**
 * Removed lines contiguous from line 1 are the old file's head — lexing
 * just those lines still gives exact comment state for them (a deleted
 * file's removed lines cover the whole old file this way). Null when the
 * first line is not line 1 or a line number is skipped.
 */
function removedHeadText(removedLines: readonly AddedLine[]): string | null {
  let prev = 0;
  for (const l of removedLines) {
    if (l.lineNumber !== prev + 1) return null;
    prev = l.lineNumber;
  }
  return removedLines.length === 0 ? null : removedLines.map((l) => l.content).join('\n');
}

/**
 * Facts for one side's diff lines. With `text` the whole file is lexed so
 * comment and string state is exact; without it the diff lines are masked
 * alone and a gap mid-comment is read as code (caller marks the file partial).
 */
function sides(lines: readonly AddedLine[], lang: Language, path: string, text: string | undefined): Side[] {
  if (text !== undefined) {
    const codes = lex(text, lang, path);
    return lines.map((line) => ({ line, facts: lineFacts(codes[line.lineNumber - 1] ?? '', line.content, lang), used: false }));
  }
  const codes = maskLines(lines, lang, path);
  return lines.map((line, i) => ({ line, facts: lineFacts(codes[i] ?? '', line.content, lang), used: false }));
}

/** Queue of unused added lines per key; the returned function pops the first one still unused. */
function bucket(added: readonly Side[], key: (s: Side) => string | null): (k: string) => Side | undefined {
  const m = new Map<string, { items: Side[]; next: number }>();
  for (const s of added) {
    const k = key(s);
    if (k === null) continue;
    const q = m.get(k);
    if (q === undefined) m.set(k, { items: [s], next: 0 });
    else q.items.push(s);
  }
  return (k) => {
    const q = m.get(k);
    while (q !== undefined && q.next < q.items.length) {
      const s = q.items[q.next];
      q.next += 1;
      if (s !== undefined && !s.used) return s;
    }
    return undefined;
  };
}

const unused = (xs: readonly Side[]): Side[] => xs.filter((s) => !s.used);
const pair = (a: Side, b: Side): void => {
  a.used = true;
  b.used = true;
};

/** Literals of the expected region that differ between a paired removed and added line. */
function changedValue(r: LineFacts, a: LineFacts): string | null {
  for (let i = a.regionFrom; i < a.regionTo; i += 1) {
    // Same shape → same literal count, so both sides have index i.
    const before = r.literals[i] ?? '';
    const after = a.literals[i] ?? '';
    if (before !== after) return `${short(before)} → ${short(after)}`;
  }
  return null;
}

function pairLines(path: PosixPath, removed: readonly Side[], added: readonly Side[]): WeakeningFinding[] {
  const out: WeakeningFinding[] = [];
  const at = (s: Side, kind: WeakeningKind, detail: string): WeakeningFinding => ({ file: path, line: s.line.lineNumber, kind, detail });
  // 1. Identical lines (whitespace and comments aside): moved or re-indented code.
  const exact = (s: Side): string => `${s.facts.shape}\0${s.facts.literals.join('\0')}`;
  const sameLine = bucket(added, exact);
  for (const r of removed) {
    const a = sameLine(exact(r));
    if (a !== undefined) pair(r, a);
  }
  // 2. Same shape and same input literals: only the expected value can differ.
  const shapeKey = (s: Side): string => `${s.facts.shape}\0${s.facts.literals.slice(0, s.facts.regionFrom).join('\0')}`;
  const sameShape = bucket(unused(added), shapeKey);
  for (const r of unused(removed)) {
    const a = sameShape(shapeKey(r));
    if (a === undefined) continue;
    pair(r, a);
    const value = changedValue(r.facts, a.facts);
    if (value !== null) out.push(at(a, 'expected_value_changed', value));
  }
  // 3. Same subject: an equally strict check elsewhere compensates; only then is a weaker one a finding.
  const withMatcher = (xs: readonly Side[]): { s: Side; m: Matcher }[] =>
    xs.flatMap((s) => (s.facts.matcher === null ? [] : [{ s, m: s.facts.matcher }]));
  const addedRanked = withMatcher(unused(added));
  const bySubject = bucket(addedRanked.map((x) => x.s), (s) => `${s.facts.matcher?.rank}\0${s.facts.matcher?.subject}`);
  const take = (m: Matcher, ranks: readonly number[]): Side | undefined => {
    for (const k of ranks) {
      const a = bySubject(`${k}\0${m.subject}`);
      if (a !== undefined) return a;
    }
    return undefined;
  };
  const left = withMatcher(unused(removed));
  for (const { s, m } of left) {
    const a = take(m, [0, 1, 2].filter((k) => k >= m.rank));
    if (a !== undefined) pair(s, a);
  }
  for (const { s, m } of left.filter((x) => !x.s.used)) {
    const a = take(m, [1, 0].filter((k) => k < m.rank));
    if (a === undefined) continue;
    pair(s, a);
    out.push(at(a, 'matcher_weakened', `${m.label} → ${a.facts.matcher?.label}`));
  }
  return out;
}

function analyzeFile(f: ChangedFile, lang: Language, newText: string | undefined): { stats: WeakeningFileStats; findings: WeakeningFinding[] } {
  const added = sides(f.addedLines, lang, f.path, newText).filter((s) => s.facts.assertions > 0);
  const assertionsAdded = added.reduce((n, s) => n + s.facts.assertions, 0);
  if (f.removedLines === undefined && f.removedLineCount > 0) {
    return { stats: { file: f.path, assertionsRemoved: 0, assertionsAdded, partial: true }, findings: [] };
  }
  const removedLines = f.removedLines ?? [];
  // The old file is rebuilt from the new text plus the diff; when it cannot
  // be, comment state on removed lines is unverified, so the file is partial.
  const reconstructed =
    newText !== undefined && f.removedLinesTruncated !== true ? reconstructOldText(newText, f.addedLines, removedLines) : null;
  const oldText = reconstructed ?? removedHeadText(removedLines) ?? undefined;
  const partial = oldText === undefined && removedLines.length > 0;
  const removed = sides(removedLines, lang, f.oldPath ?? f.path, oldText).filter((s) => s.facts.assertions > 0);
  const assertionsRemoved = removed.reduce((n, s) => n + s.facts.assertions, 0);
  const findings = pairLines(f.path, removed, added);
  if (assertionsRemoved > assertionsAdded) {
    const anchor = unused(removed)[0] ?? removed[0];
    findings.push({
      file: f.oldPath ?? f.path,
      line: anchor?.line.lineNumber ?? 0,
      kind: 'assertions_removed',
      detail: `-${assertionsRemoved} / +${assertionsAdded}`,
    });
  }
  const partialFlag = f.removedLinesTruncated === true || partial ? { partial: true as const } : {};
  return { stats: { file: f.path, assertionsRemoved, assertionsAdded, ...partialFlag }, findings };
}

function compareFindings(a: WeakeningFinding, b: WeakeningFinding): number {
  return comparePaths(a.file, b.file) || a.line - b.line || comparePaths(a.kind, b.kind) || comparePaths(a.detail, b.detail);
}

/**
 * Weakening signals in the changed spec files (`isSpec` on the new or the
 * old path). Null when no spec file changed; spec files no scanner reads
 * (Markdown, snapshots) and binary files are skipped.
 */
export function analyzeSpecWeakening(
  files: readonly ChangedFile[],
  isSpec: (p: PosixPath) => boolean,
  texts?: ReadonlyMap<string, string>,
): SpecWeakeningReport | null {
  const specs = files.filter((f) => isSpec(f.path) || (f.oldPath !== undefined && isSpec(f.oldPath)));
  if (specs.length === 0) return null;
  const stats: WeakeningFileStats[] = [];
  const findings: WeakeningFinding[] = [];
  for (const f of specs) {
    const dialect = dialectForPath(f.path) ?? (f.oldPath === undefined ? null : dialectForPath(f.oldPath));
    if (f.isBinary || dialect === null) continue;
    const r = analyzeFile(f, languageOfDialect(dialect), texts?.get(f.path as string));
    stats.push(r.stats);
    findings.push(...r.findings);
  }
  return { findings: findings.sort(compareFindings), files: stats.sort((a, b) => comparePaths(a.file, b.file)) };
}
