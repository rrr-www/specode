/**
 * Spec gaps: a mutant that survived `specode mutate` is behaviour no test
 * pins down. Each survivor becomes a question a human can answer ("which
 * result is intended here?") on the Decision Card — advisory only, it never
 * changes the verdict. Wording lives in decision-card-text.ts (en / ja).
 * Pure module — no I/O.
 */

import { comparePaths } from './types.js';
import type { CommitSha } from './sha-discipline.js';
import type { MutantKind, MutationReportFile } from './mutation.js';
import { mdCode, mdText } from './markdown-safe.js';
import { capped } from './decision-card-insights.js';
import { cardText } from './decision-card-text.js';
import type { CardText, GapQuestionKey, GapText } from './decision-card-text.js';

export interface SpecGap {
  readonly file: string;
  readonly line: number;
  readonly kind: MutantKind;
  readonly original: string;
  readonly replacement: string;
  readonly question: string;
}

/** Most gaps listed on the card; the rest are summarised in one line. */
export const MAX_CARD_GAPS = 10;

const RELATIONAL = new Set(['<', '<=', '>', '>=']);

type GapSource = { readonly kind: MutantKind; readonly original: string; readonly replacement: string };

/** Which decision a surviving mutant leaves open. */
export function gapQuestionKey(m: GapSource): GapQuestionKey {
  switch (m.kind) {
    case 'comparison':
      return RELATIONAL.has(m.original.trim()) ? 'boundaryValue' : 'inverted';
    case 'logical':
      return 'logical';
    case 'boolean':
      return 'boolean';
    case 'boundary':
      return 'offByOne';
    case 'return_delete':
      return 'earlyReturn';
    case 'arithmetic':
      return 'arithmetic';
  }
}

/** The decision a surviving mutant leaves open, phrased for a human (English by default). */
export function specGapQuestion(m: GapSource, text: GapText = cardText('en').gaps): string {
  return text.question[gapQuestionKey(m)];
}

/**
 * Gaps from the last mutation report — only when it was recorded for
 * `headSha` (a stale report's lines may no longer exist) AND the mutated
 * content can still be confirmed. Mutants are generated from worktree
 * sources under either judge, so commit-bound questions are shown only
 * when the report's recorded `sources` hash still matches the file today
 * (`sourceMatches`). A report whose provenance cannot be confirmed asks
 * nothing. Sorted by file, then line, so the card does not depend on
 * mutant execution order.
 */
export function specGapsFor(
  report: MutationReportFile | null,
  headSha: CommitSha,
  text?: GapText,
  sourceMatches?: ReadonlySet<string>,
): SpecGap[] {
  if (report === null || report.sha !== headSha) return [];
  const confirmed = (file: string): boolean => report.sources !== undefined && sourceMatches?.has(file) === true;
  return report.survivors
    .filter((s) => confirmed(s.file))
    .map((s) => ({ file: s.file, line: s.line, kind: s.kind, original: s.original, replacement: s.replacement, question: specGapQuestion(s, text) }))
    .sort((a, b) => comparePaths(a.file, b.file) || a.line - b.line || comparePaths(a.kind, b.kind) || comparePaths(a.original, b.original));
}

/** Decision Card section; empty when there is nothing to ask. */
export function renderSpecGaps(
  report: MutationReportFile | null,
  headSha: CommitSha,
  items: number,
  t: number,
  T: CardText = cardText('en'),
  sourceMatches?: ReadonlySet<string>,
): string[] {
  const G = T.gaps;
  const gaps = specGapsFor(report, headSha, G, sourceMatches);
  if (gaps.length === 0) return [];
  const shown = (s: string, empty: string) => mdCode(s.trim() === '' ? empty : s.trim(), t);
  return [
    G.heading,
    '',
    G.intro(report?.judge === 'spec' && report?.specScope === 'locked-files'),
    '',
    ...capped(gaps, Math.min(MAX_CARD_GAPS, items), (g) =>
      `- ${mdCode(`${g.file}:${g.line}`, t)} ${shown(g.original, G.blank)} → ${shown(g.replacement, G.removed)} — ${mdText(g.question, t)}`,
    'gaps', T),
    '',
  ];
}
