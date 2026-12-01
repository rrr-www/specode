/**
 * Output views for the maintenance commands (resolve-threads / learn / gc).
 */

import { formatViolations, paint } from './formatter.js';
import { genericOk, JSON_VERSION, genericReportSchema, jsonViolations, toJsonText } from './json-schema.js';
import type { View } from './dispatch.js';
import { deepText } from './views-deep-text.js';
import type { ResolveThreadsResult } from './commands/resolve-threads.js';
import type { LearnResult } from './commands/learn.js';
import type { GcResult } from './commands/gc.js';
import type { SchemaResult } from './commands/schema.js';
import { yamlQuote } from '../domain/learn.js';

export const resolveThreadsView: View<ResolveThreadsResult> = {
  json: (r) =>
    genericOk('resolve-threads', {
      stats: { resolved: r.resolved.length, skipped: r.skipped, complete: r.complete ? 1 : 0 },
    }),
  text: (r, color, locale) => ({
    stdout: `${paint(color, 'green', '✓')} ${deepText(locale).resolveThreads(r.resolved.length, r.skipped, r.complete)}\n`,
  }),
  exitCode: (r) => r.exitCode,
};

export const learnView: View<LearnResult> = {
  json: (r) =>
    genericOk('learn', {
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

export const schemaView: View<SchemaResult> = {
  json: (r) => `${JSON.stringify(r.document, null, 2)}\n`,
  text: (r) => ({ stdout: `${JSON.stringify(r.document, null, 2)}\n` }),
  exitCode: () => 0,
};
