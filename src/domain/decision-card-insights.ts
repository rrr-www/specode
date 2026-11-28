/**
 * Decision Card parts for the optional deterministic insights (changed
 * functions, untested branches, breaking-change candidates) and the audit
 * row. Absent inputs render nothing, so older callers get the same card.
 * Pure module.
 */

import type { AuditFile } from './audit.js';
import type { ChangeInsights, InsightLocation } from './change-insights.js';
import type { CommitSha } from './sha-discipline.js';
import { MAX_REMOVED_LINES } from './diff-file.js';
import { mdCode, mdRich } from './markdown-safe.js';
import { cardText } from './decision-card-text.js';
import type { CardText, ListKind } from './decision-card-text.js';

/** The first `max` entries rendered, plus a truncation note when some were cut. */
export function capped<T>(list: readonly T[], max: number, render: (t: T) => string, kind: ListKind, text: CardText = cardText('en')): string[] {
  const out = list.slice(0, max).map(render);
  const more = list.length - out.length;
  if (more > 0) out.push(text.more(more, kind));
  return out;
}

const at = (l: InsightLocation, t: number): string => mdCode(`${l.file}:${l.line}`, t);

/** Breaking-change candidates and untested branches, for the human-review section. */
export function renderInsightWarnings(
  insights: ChangeInsights | null | undefined,
  items: number,
  t: number,
  text: CardText = cardText('en'),
): string[] {
  if (insights === null || insights === undefined) return [];
  const lines: string[] = [];
  if (insights.breakingChanges.length > 0) {
    lines.push(text.breakingIntro);
    lines.push(...capped(insights.breakingChanges, items, (l) => `- ${at(l, t)} — ${mdRich(l.text, t)}`, 'candidates', text));
    lines.push('');
  }
  if (insights.untestedBranches.length > 0) {
    lines.push(text.untestedIntro);
    lines.push(...capped(insights.untestedBranches, items, (l) => `- ${at(l, t)} ${mdCode(l.text, t)}`, 'branches', text));
    lines.push('');
  }
  return lines;
}

/** `### 🧩 Changed Functions` — empty when nothing was declared on added lines. */
export function renderChangedFunctions(
  insights: ChangeInsights | null | undefined,
  items: number,
  t: number,
  text: CardText = cardText('en'),
): string[] {
  if (insights === null || insights === undefined || insights.changedFunctions.length === 0) return [];
  return [
    text.changedFunctions,
    '',
    ...capped(insights.changedFunctions, items, (l) => `- ${mdCode(l.text, t)} — ${at(l, t)}`, 'functions', text),
    '',
  ];
}

/** Machine-table row summarising the insights; null when they were not computed. */
export function insightsRow(insights: ChangeInsights | null | undefined, text: CardText = cardText('en')): string | null {
  if (insights === null || insights === undefined) return null;
  const m = text.machine;
  const parts = [m.breaking(insights.breakingChanges.length), m.untested(insights.untestedBranches.length)];
  const partial = insights.partialFiles?.length ?? 0;
  // Over MAX_REMOVED_LINES removed lines, later removals were not scanned: "no candidates" would overclaim.
  if (partial > 0) parts.push(m.partial(partial, MAX_REMOVED_LINES));
  return `| ${m.insights} | ${parts.join(' · ')} |`;
}

/**
 * Machine-table row for `.specode/audit.json`; null when the caller did not
 * load it. `shas` are the commits the card is about: in CI the certified PR
 * head and the checked commit (GitHub's merge commit), which `audit` records.
 */
export function auditRow(
  audit: AuditFile | null | undefined,
  shas: readonly (CommitSha | null | undefined)[],
  text: CardText = cardText('en'),
): string | null {
  const m = text.machine;
  if (audit === undefined) return null;
  if (audit === null) return `| ${m.audit} | ${m.notRun} |`;
  if (!shas.some((s) => s !== null && s !== undefined && s === audit.sha)) return `| ${m.audit} | ${m.auditStale} |`;
  const by = (s: string) => audit.findings.filter((f) => f.severity === s).length;
  const counts = (['error', 'warn', 'info'] as const).filter((s) => by(s) > 0).map((s) => `${by(s)} ${s}`);
  const detail = counts.length > 0 ? `${counts.join(' · ')}, ${audit.source}` : audit.source;
  return `| ${m.audit} | ${m.auditFindings(audit.findings.length, detail)} |`;
}
