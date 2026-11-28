/**
 * Decision Card section and machine-table row for the advisory spec-weakening
 * signals. Shown whenever a spec file changed, approved or not: a relock that
 * keeps the test count is exactly what this section makes reviewable.
 * Absent input renders nothing, so older callers get the same card.
 * Paths and details come from the diff: always escaped. Pure module.
 */

import type { SpecWeakeningReport } from './spec-weakening.js';
import type { CardText } from './decision-card-text.js';
import { capped } from './decision-card-insights.js';
import { mdCode } from './markdown-safe.js';

/** `### 🔬 Spec Weakening Signals` — empty when the report is absent (no spec file changed). */
export function renderWeakening(report: SpecWeakeningReport | null | undefined, items: number, t: number, T: CardText): string[] {
  if (report === null || report === undefined) return [];
  const W = T.weakening;
  const lines = [W.heading, '', W.intro, ''];
  if (report.findings.length === 0) lines.push(W.none, '');
  else {
    lines.push(
      ...capped(report.findings, items, (f) => `- ${mdCode(`${f.file}:${f.line}`, t)} — **${W.kind[f.kind]}**: ${mdCode(f.detail, t)}`, 'signals', T),
      '',
    );
  }
  const partial = report.files.filter((f) => f.partial === true).length;
  if (partial > 0) lines.push(W.partial(partial), '');
  return lines;
}

/** Machine-table row; null when no spec file changed. */
export function weakeningRow(report: SpecWeakeningReport | null | undefined, T: CardText): string | null {
  if (report === null || report === undefined) return null;
  return `| ${T.weakening.row} | ${T.weakening.rowValue(report.findings.length)} |`;
}
