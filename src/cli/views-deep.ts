/**
 * Output views for the deep-path and maintenance commands
 * (mutate / evidence / audit / remediate / resolve-threads / learn / gc).
 */

import { formatViolations, paint } from './formatter.js';
import { JSON_VERSION, genericReportSchema, jsonViolations, toJsonText } from './json-schema.js';
import type { View } from './dispatch.js';
import { formatMutationScore } from '../domain/mutation.js';
import { specGapQuestion } from '../domain/spec-gaps.js';
import type { MutateResult } from './commands/mutate.js';
import type { EvidenceResult } from './commands/evidence.js';
import type { AuditResult } from './commands/audit.js';
import { llmWasNotCalled } from './commands/remediate.js';
import type { RemediateResult } from './commands/remediate.js';
import type { ResolveThreadsResult } from './commands/resolve-threads.js';
import type { LearnResult } from './commands/learn.js';
import type { GcResult } from './commands/gc.js';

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
  text: (r, color) => {
    const m = r.report;
    if (dryRun) {
      return { stdout: `${paint(color, 'cyan', '◦')} dry-run — ${r.mutantsPlanned} mutant(s) would run${r.testCommandConfigured ? '' : ` (configure mutation.${r.judge === 'spec' ? 'specCommand' : 'testCommand'} to execute)`}\n` };
    }
    // "(locked specs)" only when the run was restricted to them by construction.
    const locked = r.judge === 'spec' && r.specScope === 'locked-files' ? ' (locked specs)' : '';
    // Surviving mutants are spec gaps a human still has to answer — on a pass
    // too, a score above the threshold does not make them disappear.
    const gaps =
      m.survivors.length === 0
        ? ''
        : '\n' +
          m.survivors
            .slice(0, 10)
            .map((s) => `  ${s.file}:${s.line} [${s.kind}] '${s.original}' → '${s.replacement}'\n  Spec gap: ${specGapQuestion(s)}\n  Fix: ${s.hint}`)
            .join('\n');
    if (m.passed) {
      return {
        stdout:
          `${paint(color, 'green', '✓')} mutation score${locked} ${formatMutationScore(m.score)} — ${m.killed}/${m.total} killed` +
          (m.timeouts > 0 ? `, ${m.timeouts} timeout` : '') +
          (r.reportPath !== undefined ? ` → ${r.reportPath}` : '') +
          gaps +
          '\n',
      };
    }
    return {
      stdout:
        `${paint(color, 'red', '✖')} mutation score${locked} ${formatMutationScore(m.score)} below threshold — ${m.survived} survived, ${m.timeouts} timeout\n` +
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
    if (r.recorded !== undefined) {
      const rec = r.recorded;
      const mark = rec.exitCode === 0 ? paint(color, 'green', '✓') : paint(color, 'red', '✖');
      return { stdout: `${mark} evidence '${rec.kind}' @ ${rec.sha.slice(0, 8)} — exit ${rec.exitCode}, ${rec.durationMs}ms\n` };
    }
    if (r.records.length === 0) {
      return { stdout: 'no evidence recorded — run `specode evidence --kind <name> -- <command...>`\n' };
    }
    return {
      stdout: r.records
        .map((x) => `  ${x.kind.padEnd(12)} ${x.sha.slice(0, 8)}  exit ${x.exitCode}  ${x.recordedAt}  ${x.command.join(' ')}\n`)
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
  text: (r, color) => ({
    stdout: `${paint(color, 'cyan', '◦')} audit (${r.source}) — ${r.findings.length} finding(s) → ${r.reportPath}\n`,
  }),
  exitCode: (r) => r.exitCode,
};

/** One line saying why the LLM produced no patch, with a single-action Fix. */
function llmFallbackLine(r: RemediateResult): string {
  const reason = r.llmFallbackReason;
  if (reason === undefined) return '';
  const what = `${reason}${r.llmFallbackDetail !== undefined ? `: ${r.llmFallbackDetail}` : ''}`;
  if (reason === 'output_truncated') {
    // The provider stopped at the output cap: the call was made (and counted), the patch is unusable.
    return `  LLM: no usable patch (${what}). Fix: raise llm.maxOutputTokensPerCall in specode.yaml (needs human review) or fix the violations manually.\n`;
  }
  if (!llmWasNotCalled(reason)) {
    return `  LLM: no usable patch (${what}). Fix: fix the violations manually, or retry once the provider responds.\n`;
  }
  const fix =
    reason === 'missing_api_key'
      ? 'set SPECODE_LLM_API_KEY and re-run `specode remediate`.'
      : reason === 'input_cap_exceeded' || reason === 'run_budget_exceeded'
        ? 'raise the `llm.*` limit in specode.yaml (needs human review) or fix the violations manually.'
        : 'correct the SPECODE_LLM_PROVIDER / SPECODE_LLM_BASE_URL settings and re-run.';
  return `  LLM: not called (${what}) — no attempt consumed. Fix: ${fix}\n`;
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
    if (r.status === 'clean') {
      return { stdout: `${paint(color, 'green', '✓')} remediate — clean after ${r.editsApplied} edit(s)\n` };
    }
    const head =
      r.status === 'stuck'
        ? `${paint(color, 'red', '✖')} remediate — STUCK (${r.attempts.length} attempts). Human needed.`
        : `${paint(color, 'yellow', '⚠')} remediate — open (${r.attempts.length} attempt(s), ${r.editsApplied} edit(s) applied)`;
    return { stderr: `${head}\n${llmFallbackLine(r)}${formatViolations(r.violations, color, locale)}\n` };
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
  text: (r, color) => ({
    stdout: `${paint(color, 'green', '✓')} resolved ${r.resolved.length} outdated bot thread(s), skipped ${r.skipped}${r.complete ? '' : ' (scan incomplete: page cap reached, re-run to continue)'}\n`,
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
  text: (r, color) => ({
    stdout:
      `${paint(color, 'cyan', '◦')} learn — ${r.scanned} commit(s) scanned, ${r.incidents.length} incident(s), ${r.proposals.length} proposal(s) → ${r.reportPath}\n` +
      (r.issues !== undefined
        ? `  issues: ${r.issues.opened} opened, ${r.issues.alreadyFiled} already filed, ${r.issues.deferred} deferred to a later run\n`
        : '') +
      r.proposals
        .slice(0, 10)
        .map((p) => `  [${p.kind}] ${p.message}\n  Fix: ${p.fix}\n`)
        .join(''),
  }),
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
    if (r.findings.length === 0) return { stdout: `${paint(color, 'green', '✓')} gc — no entropy found\n` };
    let out = `${paint(color, 'yellow', '⚠')} gc — ${r.findings.length} finding(s)\n\n${formatViolations([...r.findings], color, locale)}\n`;
    if (r.exitCode === 0) out += paint(color, 'yellow', `\nmode=observe → findings reported but not blocking (exit 0)\n`);
    return { stdout: out };
  },
  exitCode: (r) => r.exitCode,
};
