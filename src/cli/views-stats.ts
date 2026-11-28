/**
 * Output view of `specode stats`: one schema-validated JSON document, or a
 * short terminal summary in the output language (stats-text.ts). Subjects
 * and reasons come from git history and are sanitized before printing.
 */

import { paint, sanitize } from './formatter.js';
import { JSON_VERSION, toJsonText } from './json-schema.js';
import { statsReportSchema } from './json-schema-stats.js';
import { statsStrings } from './stats-text.js';
import type { StatsStrings } from './stats-text.js';
import type { Locale } from '../domain/locale.js';
import type { View } from './dispatch.js';
import { unsafeStateWarning } from './commands/state-store.js';
import { LOCK_FILE, EVIDENCE_FILE, MUTATION_REPORT_FILE } from './pipeline-io.js';
import { formatMutationScore } from '../domain/mutation.js';
import type { LockHistoryEntry, StatsReport } from '../domain/stats.js';
import type { StateStatus } from '../domain/stats-state.js';
import { toPosixPath } from '../domain/types.js';
import type { StatsResult } from './commands/stats.js';
import { AUDIT_FILE } from './commands/audit.js';
import { REMEDIATE_FILE } from './commands/remediate.js';
import { LEARN_FILE } from './commands/learn.js';

/** Entries shown per list in the terminal; `--json` has them all. */
export const STATS_TEXT_ROWS = 10;

const oneLine = (s: string): string => sanitize(s).replace(/\s+/g, ' ').trim();
const signed = (n: number): string => (n > 0 ? `+${n}` : String(n));
const delta = (n: number | null): string => (n === null ? '' : ` (${signed(n)})`);

function entryLines(e: LockHistoryEntry, t: StatsStrings, color: boolean): string[] {
  const head = `    ${paint(color, 'cyan', e.sha.slice(0, 7))}  ${e.date.slice(0, 10)}  `;
  if (e.status !== 'ok') return [`${head}${paint(color, 'yellow', t.unreadable[e.status])}  ${oneLine(e.subject)}`];
  const tests = `${t.tests_} ${e.tests ?? 0}${delta(e.testsDelta)}`;
  const reason = oneLine(e.reason ?? '');
  return [
    `${head}${t.files} ${e.files ?? 0}${delta(e.filesDelta)}  ${(e.testsDelta ?? 0) < 0 ? paint(color, 'red', tests) : tests}  ${oneLine(e.subject)}`,
    `      ${t.reason}: ${reason === '' ? paint(color, 'yellow', t.emptyReason) : reason}`,
  ];
}

function list(entries: readonly LockHistoryEntry[], t: StatsStrings, color: boolean): string[] {
  const shown = entries.slice(0, STATS_TEXT_ROWS).flatMap((e) => entryLines(e, t, color));
  return entries.length > STATS_TEXT_ROWS ? [...shown, `    ${t.more(entries.length - STATS_TEXT_ROWS)}`] : shown;
}

function lockSection(r: StatsReport, t: StatsStrings, color: boolean): string[] {
  const l = r.lock;
  const out = [paint(color, 'bold', t.heading(l.commits))];
  if (l.commits === 0) return [...out, `  ${t.noHistory}`];
  out.push(
    `  ${t.counts({ relocks: l.relocks, emptyReasons: l.emptyReasons, decreases: l.testDecreases.length, unparsable: l.unparsable, deleted: l.deleted, unavailable: l.unavailable })}`,
  );
  if (l.firstTests !== null && l.lastTests !== null) out.push(`  ${t.tests(l.firstTests, l.lastTests, l.lastTests - l.firstTests)}`);
  out.push(`  ${t.window(l.window.max, l.window.since === null ? null : oneLine(l.window.since), l.window.truncated)}`);
  if (l.testDecreases.length > 0) out.push('', `  ${paint(color, 'yellow', t.decreasesHeading)}`, ...list(l.testDecreases, t, color));
  out.push('', `  ${t.recentHeading}`, ...list(l.history, t, color));
  return out;
}

function stateLine(t: StatsStrings, name: keyof StatsStrings['section'], file: string, status: StateStatus, ok: () => string): string {
  return `  ${t.stateLine(t.section[name], toPosixPath(file), status === 'ok' ? ok() : t.status[status])}`;
}

function stateSection(r: StatsReport, t: StatsStrings): string[] {
  const { remediation: rem, learn, evidence: ev, mutation: mut, audit } = r;
  const outcomes = Object.entries(rem.outcomes).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`);
  return [
    stateLine(t, 'remediation', REMEDIATE_FILE, rem.status, () =>
      [t.attempts(rem.attempts), ...(outcomes.length > 0 ? [`(${outcomes.join(', ')})`] : []), ...(rem.halt !== null ? [t.halted(rem.halt)] : [])].join(' '),
    ),
    stateLine(t, 'learn', LEARN_FILE, learn.status, () =>
      [
        t.incidents(learn.incidents.revert + learn.incidents.hotfix, learn.incidents.revert, learn.incidents.hotfix),
        t.proposals(learn.proposals.promote_tier2 + learn.proposals.spec_gap, learn.proposals.promote_tier2, learn.proposals.spec_gap),
        t.scanned(learn.scanned),
      ].join(', '),
    ),
    stateLine(t, 'evidence', EVIDENCE_FILE, ev.status, () => t.records(ev.records, ev.passing, ev.failing)),
    stateLine(t, 'mutation', MUTATION_REPORT_FILE, mut.status, () => t.mutation(formatMutationScore(mut.score ?? 0), mut.killed, mut.survived)),
    stateLine(t, 'audit', AUDIT_FILE, audit.status, () => t.audit(audit.findings, audit.errors, audit.source ?? '')),
  ];
}

export function renderStatsText(r: StatsResult, color: boolean, locale: Locale): { stdout: string; stderr: string } {
  const t = statsStrings(locale);
  const stdout = [...lockSection(r.report, t, color), '', ...stateSection(r.report, t)].join('\n');
  const stderr = r.unsafeState.map(unsafeStateWarning).map((w) => `warning: ${w.code}: ${w.message} — Fix: ${w.fix}\n`).join('');
  return { stdout: `${stdout}\n`, stderr };
}

export const statsView: View<StatsResult> = {
  json: (r) =>
    toJsonText(statsReportSchema, {
      version: JSON_VERSION,
      command: 'stats',
      ok: true,
      violations: [],
      ...r.report,
      lock: { path: LOCK_FILE, ...r.report.lock, testDecreases: [...r.report.lock.testDecreases], history: [...r.report.lock.history] },
      warnings: r.unsafeState.map(unsafeStateWarning),
    }),
  text: (r, color, locale) => renderStatsText(r, color, locale ?? 'en'),
  exitCode: (r) => r.exitCode,
};
