/**
 * Advisory spec-weakening lines printed after the `check` result (stdout).
 * Never a violation and never part of the exit code. Paths and details come
 * from the diff, so they are stripped of control bytes.
 */

import { paint, sanitize } from './formatter.js';
import { coreText } from './views-text.js';
import { cardText } from '../domain/decision-card-text.js';
import type { Locale } from '../domain/locale.js';
import type { SpecWeakeningReport } from '../domain/spec-weakening.js';

const WEAKENING_LISTED = 20;

/** Advisory spec-weakening lines after the check result; empty when there are no signals. */
export function weakeningNotice(report: SpecWeakeningReport | null | undefined, color: boolean, locale: Locale | undefined): string {
  if (report === null || report === undefined || report.findings.length === 0) return '';
  const T = coreText(locale);
  const kind = cardText(locale).weakening.kind;
  const rows = report.findings
    .slice(0, WEAKENING_LISTED)
    .map((f) => `  ${paint(color, 'cyan', sanitize(`${f.file}:${f.line}`))}  ${kind[f.kind]}: ${sanitize(f.detail)}`);
  const more = report.findings.length - rows.length;
  if (more > 0) rows.push(`  ${T.weakeningMore(more)}`);
  return `\n${paint(color, 'yellow', `⚠ ${T.weakeningNotice(report.findings.length)}`)}\n${rows.join('\n')}\n`;
}
