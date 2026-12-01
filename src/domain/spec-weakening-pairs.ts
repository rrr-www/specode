/**
 * Removed/added line pairing for spec-weakening.ts: lexes each side's diff
 * lines into facts, then pairs them conservatively — identical lines first,
 * then same shape, then same subject — so moved code is never a finding.
 * Pure module.
 */

import type { AddedLine } from './diff-file.js';
import { maskLines } from './change-insights.js';
import { lineFacts } from './spec-weakening-lines.js';
import type { LineFacts, Matcher } from './spec-weakening-lines.js';
import type { Language, PosixPath } from './types.js';
import type { WeakeningFinding, WeakeningKind } from './spec-weakening.js';

const DETAIL_MAX = 60;
const short = (s: string): string => (s.length > DETAIL_MAX ? `${s.slice(0, DETAIL_MAX - 1)}…` : s);

export interface Side {
  readonly line: AddedLine;
  readonly facts: LineFacts;
  used: boolean;
}

const lex = (text: string, lang: Language, path: string): string[] =>
  maskLines(text.split('\n').map((content, i) => ({ lineNumber: i + 1, content })), lang, path);

/**
 * Facts for one side's diff lines. With `text` the whole file is lexed so
 * comment and string state is exact; without it the diff lines are masked
 * alone and a gap mid-comment is read as code (caller marks the file partial).
 */
export function sides(lines: readonly AddedLine[], lang: Language, path: string, text: string | undefined): Side[] {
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

export const unused = (xs: readonly Side[]): Side[] => xs.filter((s) => !s.used);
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

export function pairLines(path: PosixPath, removed: readonly Side[], added: readonly Side[]): WeakeningFinding[] {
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
