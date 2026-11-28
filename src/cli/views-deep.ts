/**
 * Output views for the deep-path and maintenance commands
 * (mutate / evidence / audit / remediate / resolve-threads / learn / gc).
 */

import { formatViolations, paint } from './formatter.js';
import { JSON_VERSION, genericReportSchema, jsonViolations, toJsonText } from './json-schema.js';
import type { View } from './dispatch.js';
import { formatMutationScore } from '../domain/mutation.js';
import { specGapQuestion } from '../domain/spec-gaps.js';
import { cardText } from '../domain/decision-card-text.js';
import { deepText } from './views-deep-text.js';
import type { MutateResult } from './commands/mutate.js';
import type { EvidenceResult } from './commands/evidence.js';
import type { AuditResult } from './commands/audit.js';
import type { RemediateResult } from './commands/remediate.js';
import type { ResolveThreadsResult } from './commands/resolve-threads.js';
import type { LearnResult } from './commands/learn.js';
import type { GcResult } from './commands/gc.js';
import { yamlQuote } from '../domain/learn.js';
import type { Locale } from '../domain/locale.js';

export const mutateView = (dryRun: boolean): View<MutateResult> => ({
  json: (r) =>
    toJsonText(genericReportSchema, {
      version: JSON_VERSION,
      command: 'mutate',
      ok: r.exitCode === 0,
      violations: [],
      stats: {
        mutantsPlanned: r.mutantsPlanned,
        total: r.report.total,
        killed: r.report.killed,
        survived: r.report.survived,
        timeouts: r.report.timeouts,
        score: r.report.score,
      },
      judge: r.judge,
      survivors: r.report.survivors.map((s) => ({ ...s, question: specGapQuestion(s) })),
      ...(r.reportPath !== undefined ? { reportPath: r.reportPath } : {}),
    }),
  text: (r, color, locale) => {
    const T = deepText(locale);
    const m = r.report;
    if (dryRun) {
      const missing = r.testCommandConfigured ? null : r.judge === 'spec' ? 'specCommand' : 'testCommand';
      return { stdout: `${paint(color, 'cyan', '◦')} ${T.dryRun(r.mutantsPlanned, missing)}\n` };
    }
    // "(locked specs)" only when the run was restricted to them by construction.
    const locked = r.judge === 'spec' && r.specScope === 'locked-files';
    // Surviving mutants are spec gaps a human still has to answer — on a pass
    // too, a score above the threshold does not make them disappear.
    const gaps =
      m.survivors.length === 0
        ? ''
        : '\n' +
          m.survivors
            .slice(0, 10)
            .map((s) => `  ${s.file}:${s.line} [${s.kind}] '${s.original}' → '${s.replacement}'\n  ${T.specGap}: ${specGapQuestion(s, cardText(locale).gaps)}\n  ${T.fix}: ${T.mutationHint(s.original, s.replacement, s.file, s.line)}`)
            .join('\n');
    if (m.passed) {
      return {
        stdout: `${paint(color, 'green', '✓')} ${T.mutationPassed(formatMutationScore(m.score), m.killed, m.total, m.timeouts, r.reportPath, locked)}${gaps}\n`,
      };
    }
    return {
      stdout:
        `${paint(color, 'red', '✖')} ${T.mutationFailed(formatMutationScore(m.score), m.survived, m.timeouts, locked)}\n` +
        gaps.slice(1) +
        '\n',
    };
  },
  exitCode: (r) => r.exitCode,
});

export const evidenceView: View<EvidenceResult> = {
  json: (r) =>
    toJsonText(genericReportSchema, {
      version: JSON_VERSION,
      command: 'evidence',
      ok: r.exitCode === 0,
      violations: jsonViolations(r.violations),
      stats: { records: r.records.length },
    }),
  text: (r, color, locale) => {
    const T = deepText(locale);
    if (r.recorded !== undefined) {
      const rec = r.recorded;
      const mark = rec.exitCode === 0 ? paint(color, 'green', '✓') : paint(color, 'red', '✖');
      return { stdout: `${mark} ${T.evidenceRecorded(rec.kind, rec.sha.slice(0, 8), rec.exitCode, rec.durationMs)}\n` };
    }
    if (r.records.length === 0) {
      return { stdout: `${T.noEvidence}\n` };
    }
    return {
      stdout: r.records
        .map((x) => `${T.evidenceRow(x.kind, x.sha.slice(0, 8), x.exitCode, x.recordedAt, x.command.join(' '))}\n`)
        .join(''),
      stderr: r.violations.map((v) => `${formatViolations([v], color, locale)}\n`).join(''),
    };
  },
  exitCode: (r) => r.exitCode,
};

export const auditView: View<AuditResult> = {
  json: (r) =>
    toJsonText(genericReportSchema, {
      version: JSON_VERSION,
      command: 'audit',
      ok: true,
      violations: [],
      stats: { findings: r.findings.length },
      reportPath: r.reportPath,
    }),
  text: (r, color, locale) => ({
    stdout: `${paint(color, 'cyan', '◦')} ${deepText(locale).audit(r.source, r.findings.length, r.reportPath)}\n`,
  }),
  exitCode: (r) => r.exitCode,
};

/** One line saying why the LLM produced no patch, with a single-action Fix. */
function llmFallbackLine(r: RemediateResult, locale: Locale | undefined): string {
  return r.llmFallbackReason === undefined ? '' : deepText(locale).llmFallbackLine(r.llmFallbackReason, r.llmFallbackDetail);
}

export const remediateView: View<RemediateResult> = {
  json: (r) =>
    toJsonText(genericReportSchema, {
      version: JSON_VERSION,
      command: 'remediate',
      ok: r.exitCode === 0,
      violations: jsonViolations(r.violations),
      stats: { attempts: r.attempts.length, editsApplied: r.editsApplied },
      ...(r.llmFallbackReason !== undefined ? { llmFallbackReason: r.llmFallbackReason } : {}),
      ...(r.llmFallbackDetail !== undefined ? { llmFallbackDetail: r.llmFallbackDetail } : {}),
    }),
  text: (r, color, locale) => {
    const T = deepText(locale);
    if (r.status === 'clean') {
      return { stdout: `${paint(color, 'green', '✓')} ${T.remediateClean(r.editsApplied)}\n` };
    }
    const head =
      r.status === 'stuck'
        ? `${paint(color, 'red', '✖')} ${T.remediateStuck(r.attempts.length)}`
        : `${paint(color, 'yellow', '⚠')} ${T.remediateOpen(r.attempts.length, r.editsApplied)}`;
    return { stderr: `${head}\n${llmFallbackLine(r, locale)}${formatViolations(r.violations, color, locale)}\n` };
  },
  exitCode: (r) => r.exitCode,
};

export const resolveThreadsView: View<ResolveThreadsResult> = {
  json: (r) =>
    toJsonText(genericReportSchema, {
      version: JSON_VERSION,
      command: 'resolve-threads',
      ok: true,
      violations: [],
      stats: { resolved: r.resolved.length, skipped: r.skipped, complete: r.complete ? 1 : 0 },
    }),
  text: (r, color, locale) => ({
    stdout: `${paint(color, 'green', '✓')} ${deepText(locale).resolveThreads(r.resolved.length, r.skipped, r.complete)}\n`,
  }),
  exitCode: (r) => r.exitCode,
};

export const learnView: View<LearnResult> = {
  json: (r) =>
    toJsonText(genericReportSchema, {
      version: JSON_VERSION,
      command: 'learn',
      ok: true,
      violations: [],
      stats: {
        scanned: r.scanned,
        incidents: r.incidents.length,
        proposals: r.proposals.length,
        ...(r.issues !== undefined
          ? { issuesOpened: r.issues.opened, issuesAlreadyFiled: r.issues.alreadyFiled, issuesDeferred: r.issues.deferred }
          : {}),
      },
      reportPath: r.reportPath,
      incidents: [...r.incidents],
      proposals: [...r.proposals],
    }),
  text: (r, color, locale) => {
    const T = deepText(locale);
    return {
      stdout:
        `${paint(color, 'cyan', '◦')} ${T.learn(r.scanned, r.incidents.length, r.proposals.length, r.reportPath)}\n` +
        (r.issues !== undefined ? T.learnIssues(r.issues.opened, r.issues.alreadyFiled, r.issues.deferred) : '') +
        r.proposals
          .slice(0, 10)
          .map((p) => {
            const quoted = p.glob === undefined ? undefined : yamlQuote(p.glob);
            return `  [${p.kind}] ${T.learnProposalMessage(p.kind, p.incidentSha, p.path)}\n  ${T.fix}: ${T.learnProposalFix(p.kind, p.path, quoted)}\n`;
          })
          .join(''),
    };
  },
  exitCode: (r) => r.exitCode,
};

export const gcView: View<GcResult> = {
  json: (r) =>
    toJsonText(genericReportSchema, {
      version: JSON_VERSION,
      command: 'gc',
      ok: r.exitCode === 0,
      violations: jsonViolations(r.findings),
      stats: { findings: r.findings.length },
    }),
  text: (r, color, locale) => {
    const T = deepText(locale);
    if (r.findings.length === 0) return { stdout: `${paint(color, 'green', '✓')} ${T.gcClean}\n` };
    let out = `${paint(color, 'yellow', '⚠')} ${T.gcFindings(r.findings.length)}\n\n${formatViolations([...r.findings], color, locale)}\n`;
    if (r.exitCode === 0) out += paint(color, 'yellow', `\n${T.gcObserve}\n`);
    return { stdout: out };
  },
  exitCode: (r) => r.exitCode,
};
