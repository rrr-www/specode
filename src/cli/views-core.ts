/**
 * Output views for the core commands (init / lock / check / card / ci).
 * JSON goes through the strict schemas in json-schema.ts.
 */

import { formatViolations, paint } from './formatter.js';
import { formatWarning } from './errors.js';
import { hookText } from './hook-text.js';
import { coreText } from './views-text.js';
import { weakeningNotice } from './views-weakening.js';
import { genericOk, JSON_VERSION, jsonViolations, toJsonText } from './json-schema.js';
import { cardReportSchema, checkReportSchema, ciReportSchema, lockReportSchema } from './json-schema-reports.js';
import { toSarifDocument } from '../domain/sarif.js';
import { VERSION } from '../version.js';
import type { View } from './dispatch.js';
import type { InitResult } from './commands/init.js';
import type { LockResult } from './commands/lock.js';
import type { CheckResult } from './commands/check.js';
import type { CardResult } from './commands/card.js';
import type { CiResult } from './commands/ci.js';
import type { CompletionResult } from './commands/completion.js';

export const initView: View<InitResult> = {
  json: (r) =>
    genericOk('init', {
      mode: r.mode,
      stats: { filesWritten: r.written.length, filesSkipped: r.skipped.length },
      ...(r.warnings.length > 0 ? { warnings: r.warnings.map((w) => ({ code: w.code, message: w.message, why: w.why, fix: w.fix })) } : {}),
    }),
  text: (r, color, locale) => {
    const T = coreText(locale);
    const check = paint(color, 'cyan', 'specode check');
    const lock = paint(color, 'cyan', 'specode lock');
    const help = paint(color, 'cyan', 'specode help <command>');
    const next = r.written.includes('.specode.lock.json') ? T.nextLocked(check, lock) : T.nextUnlocked(check, lock);
    return {
      stdout:
        `${paint(color, 'green', '✓')} ${T.initDone(r.mode)}\n` +
        r.written.map((w) => `  + ${w}`).join('\n') +
        (r.skipped.length > 0 ? `\n  ${T.skipped}: ${r.skipped.join(', ')}` : '') +
        `\n\n${T.next}: ${next}\n      ${T.nextHelp(help)}\n` +
        (r.written.includes('specode-demo/README.md') ? `      ${T.nextExample}\n` : ''),
      stderr: r.warnings.map((w) => formatWarning({ code: w.code, file: w.file, ...hookText(locale).settingsWarning(w) }, color, locale)).join(''),
    };
  },
  exitCode: () => 0,
};

export const lockView: View<LockResult> = {
  json: (r) =>
    toJsonText(lockReportSchema, {
      version: JSON_VERSION,
      command: 'lock',
      ok: true,
      violations: [],
      stats: { fileCount: r.fileCount, testTotal: r.testTotal },
      path: r.path,
      added: [...r.added],
      removed: [...r.removed],
      changed: [...r.changed],
      ...(r.reason !== '' ? { reason: r.reason } : {}),
    }),
  text: (r, color, locale) => {
    const T = coreText(locale);
    const delta = r.added.length + r.removed.length + r.changed.length;
    let out =
      `${paint(color, 'green', '✓')} ${T.lockWritten(r.path, r.fileCount, r.testTotal, delta > 0 ? T.lockDelta(r.added.length, r.removed.length, r.changed.length) : '')}` +
      '\n';
    if (r.fileCount === 0) {
      out += paint(color, 'yellow', T.lockEmpty);
    }
    return { stdout: out };
  },
  exitCode: () => 0,
};

export const checkView: View<CheckResult> = {
  sarif: (r) => `${JSON.stringify(toSarifDocument(r.pipeline.violations, { toolVersion: VERSION }), null, 2)}\n`,
  json: (r) => {
    const p = r.pipeline;
    return toJsonText(checkReportSchema, {
      version: JSON_VERSION,
      command: 'check',
      ok: r.exitCode === 0,
      mode: p.config.mode,
      ...(p.headSha !== null ? { headSha: p.headSha } : {}),
      riskTier: p.risk.tier,
      violations: jsonViolations(p.violations),
      stats: {
        filesChanged: p.diff.files.length,
        specFilesLocked: p.specFiles.length,
        specLockViolations: p.specLock?.violations.length ?? 0,
        escapeHatches: p.escapeViolations.length,
        boundaryViolations: p.boundaryViolations.length,
        evidenceViolations: p.evidenceViolations.length,
        // Optional in the v1 contract: emitted only when the policy is
        // configured, so strict consumers never see an unexpected key.
        ...(p.config.specSeparation !== undefined ? { specSeparationViolations: p.specSeparationViolations.length } : {}),
        ...(p.config.slop.rules.length > 0 ? { slopViolations: p.slopViolations.length } : {}),
        durationMs: p.durationMs,
      },
      // Always emitted (empty when clean): consumers branch on content,
      // never on whether the key exists.
      specWeakening: { findings: [...(p.specWeakening?.findings ?? [])], files: [...(p.specWeakening?.files ?? [])] },
      ...(p.uncoveredSpecFiles.length > 0 ? { uncoveredSpecFiles: [...p.uncoveredSpecFiles] } : {}),
    });
  },
  text: (r, color, locale) => {
    const T = coreText(locale);
    const p = r.pipeline;
    const active = p.violations.filter((v) => v.acknowledged !== true);
    if (active.length === 0) {
      return {
        stdout:
          `${paint(color, 'green', '✓')} ${T.checkPassed(p.risk.tier, p.diff.files.length, p.durationMs)}` +
          (p.config.mode === 'observe' ? paint(color, 'dim', T.observeSuffix) : '') +
          '\n' +
          weakeningNotice(p.specWeakening, color, locale),
      };
    }
    let out = `${paint(color, 'red', '✖')} ${T.checkFailed(active.length, p.risk.tier, p.durationMs)}\n\n${formatViolations(active, color, locale)}\n`;
    if (p.config.mode === 'observe') {
      const note = r.exitCode === 0 ? T.observeNonBlocking : T.observeGovernance;
      out += paint(color, 'yellow', `\n${note}\n`);
    }
    return { stdout: out + weakeningNotice(p.specWeakening, color, locale) };
  },
  exitCode: (r) => r.exitCode,
};

export const cardView: View<CardResult> = {
  json: (r) =>
    toJsonText(cardReportSchema, {
      version: JSON_VERSION,
      command: 'card',
      ok: r.exitCode === 0,
      ...(r.headSha !== null ? { headSha: r.headSha } : {}),
      violations: jsonViolations(r.violations),
      stats: { llm: r.llm === 'llm' ? 1 : 0 },
      verdict: r.verdict,
      ...(r.outputPath === undefined ? { markdown: r.markdown } : { outputPath: r.outputPath }),
    }),
  text: (r, color, locale) => ({
    stdout:
      r.outputPath !== undefined
        ? `${paint(color, 'green', '✓')} ${coreText(locale).cardWritten(r.outputPath, r.verdict)}\n`
        : r.markdown,
  }),
  exitCode: (r) => r.exitCode,
};

export const ciView: View<CiResult> = {
  json: (r) =>
    toJsonText(ciReportSchema, {
      version: JSON_VERSION,
      command: 'ci',
      ok: r.exitCode === 0,
      violations: jsonViolations(r.violations),
      stats: { commentCreated: r.comment === 'created' ? 1 : 0 },
      verdict: r.verdict,
      comment: r.comment,
      cardState: r.cardState,
      ...(r.commentAction !== undefined ? { commentAction: r.commentAction } : {}),
      commitStatus: r.commitStatus,
      allowSpecChange: r.allowSpecChange,
      riskTier: r.riskTier,
      autoMerge: r.autoMerge,
      ...(r.autoMergeDisarm !== undefined ? { autoMergeDisarm: r.autoMergeDisarm } : {}),
      baseRef: r.baseRef,
      certifiedSha: r.certifiedSha,
      warnings: [...r.warnings],
      ...(r.markdown !== undefined ? { markdown: r.markdown } : {}),
    }),
  text: (r, _color, locale) => ({
    stdout:
      // forge:none posts no comment — the card itself goes to the job log.
      (r.markdown !== undefined ? `${r.markdown}\n\n` : '') +
      coreText(locale).ciSummary({
        verdict: r.verdict,
        state: r.cardState,
        comment: r.commentAction ?? r.comment,
        allowSpecChange: r.allowSpecChange,
        baseRef: r.baseRef,
        certifiedSha: r.certifiedSha,
        warnings: r.warnings.length,
      }) + '\n',
  }),
  exitCode: (r) => r.exitCode,
};

export const completionView: View<CompletionResult> = {
  json: (r) => genericOk('completion', { shellName: r.shellName, script: r.script }),
  text: (r) => ({ stdout: r.script }),
  exitCode: () => 0,
};
