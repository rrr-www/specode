/**
 * Decision Card body sections. Every untrusted string (LLM output, paths,
 * test names, violation text) goes through markdown-safe.ts, and every list
 * honours a RenderBudget so the card can be shrunk deterministically.
 * Fixed wording comes from decision-card-text.ts in the card's locale.
 * Pure module.
 */

import type { Violation } from './types.js';
import type { DecisionCardInput } from './decision-card.js';
import { shortSha } from './sha-discipline.js';
import { formatMutationScore } from './mutation.js';
import { mdCode, mdRich, mdText } from './markdown-safe.js';
import { auditRow, capped, insightsRow, renderChangedFunctions, renderInsightWarnings } from './decision-card-insights.js';
import { cardText } from './decision-card-text.js';
import { renderWeakening, weakeningRow } from './decision-card-weakening.js';
import type { CardText } from './decision-card-text.js';
import { localizeViolation } from './i18n.js';
import { testLinkGaps } from './spec-test-link.js';
import { renderSpecGaps } from './spec-gaps.js';
import { renderDocLinks } from './doc-link.js';

export interface RenderBudget {
  /** Max entries per informational list (LLM items, risks, spec files, tests). */
  readonly items: number;
  /** Max violations listed. */
  readonly violations: number;
  /** Max chars of any single untrusted string. */
  readonly text: number;
}

export function allViolations(input: DecisionCardInput): readonly Violation[] {
  return [
    ...input.specLock.violations,
    ...input.escapeHatchViolations,
    ...input.boundaryViolations,
    ...input.evidenceViolations,
    ...(input.specSeparationViolations ?? []),
    ...input.sha.violations,
  ];
}

function violationRow(raw: Violation, t: number, T: CardText, input: DecisionCardInput): string {
  const v = localizeViolation(raw, input.locale ?? 'en');
  const loc = v.file !== undefined ? `${v.file}${v.line !== undefined ? `:${v.line}` : ''}` : T.repo;
  const ack = v.acknowledged === true ? T.acknowledged : '';
  return `- **${/^[A-Z0-9_]+$/.test(v.code) ? v.code : mdText(v.code, 64)}** ${mdCode(loc, t)} — ${mdRich(v.message, t)}${ack}\n  - ${T.why}: ${mdRich(v.why, t)}\n  - ${T.fix}: ${mdRich(v.fix, t)}`;
}

function renderSpecChanges(input: DecisionCardInput, b: RenderBudget, T: CardText): string[] {
  const lines: string[] = [T.specChanges, ''];
  const llm = input.llmSpec;
  if (llm !== null && llm.source === 'llm' && llm.items.length > 0) {
    lines.push(T.llmNote, '');
    lines.push(
      ...capped(llm.items, b.items, (it) => {
        const badge = it.verified === false ? T.unverifiedCitation : '';
        const testRef = it.testRef !== undefined ? ` → ${mdCode(it.testRef, b.text)}` : '';
        const link = it.testLink !== undefined ? T.testLink[it.testLink] : '';
        return `- ${mdText(it.summary, b.text)} — ${mdCode(`${it.file}:${it.line}`, b.text)}${testRef}${link}${badge}`;
      }, 'items', T),
    );
    lines.push('');
    if (llm.risks.length > 0) {
      lines.push(T.llmRisks);
      lines.push(...capped(llm.risks, b.items, (r) => `- ${mdText(r, b.text)}`, 'risks', T));
      lines.push('');
    }
    return lines;
  }
  if (input.changedSpecFiles.length === 0 && input.addedTestNames.length === 0) {
    lines.push(T.noSpecChanges, '');
    return lines;
  }
  lines.push(...capped(input.changedSpecFiles, b.items, (p) => `- ${T.specChanged}: ${mdCode(p, b.text)}`, 'specFiles', T));
  lines.push(...capped(input.addedTestNames, b.items, (n) => `- ${T.testAdded}: ${mdCode(n, b.text)}`, 'tests', T));
  lines.push('');
  return lines;
}

function renderRiskWarnings(input: DecisionCardInput, b: RenderBudget, T: CardText): string[] {
  const violations = allViolations(input);
  const lines: string[] = [T.humanReview, ''];
  if (input.remediation?.stuck === true && violations.some((v) => v.acknowledged !== true)) {
    lines.push(T.remediationStopped(input.remediation.attempts), '');
  }
  if (input.risk.tier === 'tier2') {
    const tier2Files = input.risk.files.filter((f) => f.tier === 'tier2');
    lines.push(T.tier2Intro);
    lines.push(
      ...capped(tier2Files, Math.min(10, b.items), (f) => {
        const pat = f.matches.find((m) => m.tier === 'tier2')?.pattern;
        return `- ${mdCode(f.file, b.text)}${pat !== undefined ? T.matched(mdCode(pat, b.text)) : ''}`;
      }, 'files', T),
    );
    lines.push('');
  }
  if (input.specLock.addedSpecFiles.length > 0) {
    lines.push(T.newSpecFiles);
    lines.push(...capped(input.specLock.addedSpecFiles, b.items, (p) => `- ${mdCode(p, b.text)}`, 'files', T));
    lines.push('');
  }
  const gaps = input.llmSpec?.source === 'llm' ? testLinkGaps(input.llmSpec.items) : 0;
  if (gaps > 0) lines.push(T.testGaps(gaps), '');
  lines.push(...renderInsightWarnings(input.insights, b.items, b.text, T));
  if (violations.length === 0) {
    if (lines.length === 2) lines.push(T.none, '');
  } else {
    lines.push(T.violationCount(violations.length));
    lines.push(...capped(violations, b.violations, (v) => violationRow(v, b.text, T, input), 'violations', T));
    lines.push('');
  }
  return lines;
}

/** Only when `specSeparation` is configured (the input is then present). */
function separationRow(v: readonly Violation[] | undefined, T: CardText): string[] {
  if (v === undefined) return [];
  const M = T.machine;
  return [`| ${M.specSeparation} | ${v.length === 0 ? M.clean : M.violations(v.length)} |`];
}

function renderMutationRow(input: DecisionCardInput, T: CardText): string {
  const m = input.mutationReport;
  const M = T.machine;
  if (m === null) return `| ${M.mutation} | ${M.notRun} |`;
  // "(locked specs)" only when the run was verifiably restricted to them —
  // the same condition the CLI score line uses.
  const label = m.judge === 'spec' && m.specScope === 'locked-files' ? M.mutationLockedSpecs : M.mutation;
  if (m.sha !== input.headSha) return `| ${label} | ${M.mutationStale} |`;
  return `| ${label} | ${M.mutationDetail(formatMutationScore(m.score), m.killed, m.survived, m.timeouts)} |`;
}

/** Disjoint buckets: stale (other SHA — any exit) · failed (this SHA, exit≠0) · fresh. */
function renderEvidenceRow(input: DecisionCardInput, T: CardText): string {
  const M = T.machine;
  if (input.evidenceRecords.length === 0) return `| ${M.evidence} | ${M.noneRecorded} |`;
  const current = input.evidenceRecords.filter((r) => r.sha === input.headSha);
  const stale = input.evidenceRecords.length - current.length;
  const failed = current.filter((r) => r.exitCode !== 0).length;
  const parts = [M.fresh(current.length - failed)];
  if (stale > 0) parts.push(M.staleCount(stale));
  if (failed > 0) parts.push(M.failed(failed));
  if (input.evidenceViolations.length > 0) parts.push(M.violations(input.evidenceViolations.length));
  return `| ${M.evidence} | ${parts.join(' · ')} |`;
}

function shaRow(input: DecisionCardInput, T: CardText): string {
  const s = input.sha;
  const M = T.machine;
  const notes = [
    ...(s.viaMergeCommit === true ? [M.viaMerge] : []),
    ...(s.supersedes !== undefined ? [M.supersedes(shortSha(s.supersedes))] : []),
  ];
  return `| ${M.sha} | ${M.shaStatus[s.status]}${notes.length > 0 ? ` (${notes.join('; ')})` : ''} |`;
}

function renderMachineTable(input: DecisionCardInput, T: CardText): string[] {
  const llm = input.llmSpec;
  const M = T.machine;
  const count = (n: number, zero: string, some: (n: number) => string): string => (n === 0 ? zero : some(n));
  return [
    `<details><summary>${M.summary}</summary>`,
    '',
    M.head,
    '| --- | --- |',
    `| ${M.certifiedSha} | ${input.certifiedSha === null ? T.unverified : `\`${input.certifiedSha}\``} |`,
    `| ${M.riskTier} | ${input.risk.tier} |`,
    `| ${M.filesChanged} | ${input.changedFiles.length} |`,
    `| ${M.specLock} | ${count(input.specLock.violations.length, M.clean, M.violations)} |`,
    `| ${M.escapeHatches} | ${count(input.escapeHatchViolations.length, M.noneFound, M.found)} |`,
    `| ${M.boundaries} | ${count(input.boundaryViolations.length, M.clean, M.violations)} |`,
    ...separationRow(input.specSeparationViolations, T),
    renderMutationRow(input, T),
    renderEvidenceRow(input, T),
    shaRow(input, T),
    ...[insightsRow(input.insights, T), weakeningRow(input.specWeakening, T), auditRow(input.audit, [input.headSha, input.checkedSha], T)].filter((r): r is string => r !== null),
    `| ${M.reverseSpec} | ${llm === null ? M.deterministic : llm.source === 'llm' ? M.fromLlm(llm.items.length) : M.llmFallback} |`,
    `| ${M.duration} | ${input.durationMs}ms |`,
    '',
    '</details>',
  ];
}

export function renderSections(input: DecisionCardInput, budget: RenderBudget): string[] {
  const T = cardText(input.locale);
  return [
    ...renderSpecChanges(input, budget, T),
    ...renderChangedFunctions(input.insights, budget.items, budget.text, T),
    ...renderWeakening(input.specWeakening, budget.items, budget.text, T),
    ...renderRiskWarnings(input, budget, T),
    ...renderSpecGaps(input.mutationReport, input.headSha, budget.items, budget.text, T, input.mutationSourceMatches),
    ...renderDocLinks(input.docRefs ?? [], input.changedFiles.map((f) => f.path), budget.items, budget.text, T),
    ...renderMachineTable(input, T),
  ];
}
