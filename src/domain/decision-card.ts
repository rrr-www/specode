/**
 * Decision Card: deterministic PR verdict + Markdown rendering.
 * Embeds a machine marker binding the card to a specific commit SHA and
 * mechanically verifies LLM citations against the real changed-file list.
 * All untrusted text is neutralised at render time (markdown-safe.ts) and
 * the card is capped below GitHub's comment size limit.
 * Pure module — output depends only on inputs (no timestamps).
 */

import type { AuditFile } from './audit.js';
import type { ChangeInsights } from './change-insights.js';
import type { DocRef } from './doc-link.js';
import type { SpecWeakeningReport } from './spec-weakening.js';
export { extractAddedTestNames } from './added-test-names.js';
import type { PosixPath, Violation } from './types.js';
import type { RiskResult } from './risk-tier.js';
import { isGovernanceViolation } from './spec-lock.js';
import type { SpecLockResult } from './spec-lock.js';
import type { CommitSha, ShaDisciplineResult } from './sha-discipline.js';
import { parseCommitSha, shortSha } from './sha-discipline.js';
import type { MutationReportFile } from './mutation.js';
import type { EvidenceRecord } from './evidence.js';
import type { ChangedFile } from './diff-parser.js';
import { allViolations, renderSections } from './decision-card-sections.js';
import type { RenderBudget } from './decision-card-sections.js';
import type { Locale } from './locale.js';
import type { TestLink } from './spec-test-link.js';
import { STALE_NOTICE_PREFIXES, cardText } from './decision-card-text.js';

export const CARD_MARKER_PREFIX = '<!-- specode:decision-card:v1';
// Codespec-era cards keep matching: an upgraded repo updates its old card
// in place instead of posting a second one.
const CARD_MARKER_RE = /<!--\s*(?:specode|codespec):decision-card:v1\s+sha:([0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})?)\s*-->/;

/** GitHub rejects comments over 65,536 chars; stay well below (room for a stale banner). */
export const MAX_CARD_CHARS = 60_000;

/** Structured item produced by the optional LLM reverse-spec. */
export interface LlmSpecItem {
  readonly summary: string;
  readonly file: PosixPath;
  readonly line: number;
  readonly testRef?: string;
  /** Set by verifyCitations: false when the citation cannot be confirmed. */
  readonly verified?: boolean;
  /** Set by linkTests (spec-test-link.ts): whether a real spec/test backs the item. */
  readonly testLink?: TestLink;
}

export interface LlmReverseSpec {
  readonly items: readonly LlmSpecItem[];
  readonly risks: readonly string[];
  readonly source: 'llm' | 'fallback';
}

/** Auto-remediation state relevant to the card (from `.specode/remediate.json`). */
export interface RemediationSummary {
  /** Circuit breaker tripped for the certified commit — a human must step in. */
  readonly stuck: boolean;
  readonly attempts: number;
}

/**
 * Summarise `.specode/remediate.json` attempts for the card: only the last
 * attempt counts, and only when it was recorded for one of `shas` (the
 * checked/certified commits) — a breaker tripped on an older commit says
 * nothing about the current one.
 */
export function remediationSummary(
  attempts: readonly { readonly sha: string; readonly outcome: string }[],
  shas: readonly (CommitSha | null)[],
): RemediationSummary | null {
  const last = attempts[attempts.length - 1];
  if (last === undefined || !shas.some((s) => s !== null && s === last.sha)) return null;
  return { stuck: last.outcome === 'stuck', attempts: attempts.length };
}

export interface DecisionCardInput {
  /** Commit this card is about (embedded in the marker). */
  readonly headSha: CommitSha;
  /** Commit the checks certify; null when unknown (rendered as unverified). */
  readonly certifiedSha: CommitSha | null;
  readonly mode: 'observe' | 'enforce';
  readonly risk: RiskResult;
  readonly specLock: SpecLockResult;
  readonly escapeHatchViolations: readonly Violation[];
  readonly boundaryViolations: readonly Violation[];
  /** Last `specode mutate` artifact; null when never run or malformed. */
  readonly mutationReport: MutationReportFile | null;
  /** Optional: mutated sources whose current content still matches the report's recorded hashes. */
  readonly mutationSourceMatches?: ReadonlySet<string>;
  /** Recorded runtime evidence (empty when none recorded). */
  readonly evidenceRecords: readonly EvidenceRecord[];
  readonly evidenceViolations: readonly Violation[];
  /** Optional: SPEC_IMPL_COUPLED (`specSeparation`); absent = not configured. */
  readonly specSeparationViolations?: readonly Violation[];
  readonly sha: ShaDisciplineResult;
  readonly changedFiles: readonly ChangedFile[];
  /** Spec files among the changes (deterministic spec-diff section). */
  readonly changedSpecFiles: readonly PosixPath[];
  /** Test names added inside spec files. */
  readonly addedTestNames: readonly string[];
  readonly llmSpec: LlmReverseSpec | null;
  readonly durationMs: number;
  /** Optional: auto-remediation hit its limit ("needs intervention" card). */
  readonly remediation?: RemediationSummary | null;
  /** Optional deterministic change insights (advisory; absent = not computed). */
  readonly insights?: ChangeInsights | null;
  /** Optional `.specode/audit.json` (null = not run; absent = not loaded). */
  readonly audit?: AuditFile | null;
  /** Optional: the commit actually checked when it differs from `headSha` (CI merge commit). */
  readonly checkedSha?: CommitSha | null;
  /** Optional language of the card's fixed wording and violation text (default English). */
  readonly locale?: Locale;
  /** Optional advisory spec-weakening signals (null / absent = no spec file changed). */
  readonly specWeakening?: SpecWeakeningReport | null;
  /** Optional verified doc→code references (`docLinks`); absent = not computed. */
  readonly docRefs?: readonly DocRef[];
}

export type CardVerdict = 'pass' | 'observe' | 'stale' | 'fail' | 'stuck';

/** English verdict headings (see decision-card-text.ts for every language). */
export const VERDICT_LABEL: Readonly<Record<CardVerdict, string>> = cardText('en').verdict;

/** Machine-extract the SHA embedded in an existing card comment. */
export function extractCardSha(markdown: string): CommitSha | null {
  const sha = CARD_MARKER_RE.exec(markdown)?.[1];
  return sha === undefined ? null : parseCommitSha(sha);
}

/**
 * Verify each LLM citation: file must be among changed files and line must be
 * within the file's real line count. Unverifiable items get verified:false.
 */
export function verifyCitations<T extends { readonly file: PosixPath; readonly line: number; readonly verified?: boolean }>(
  items: readonly T[],
  fileLineCounts: ReadonlyMap<string, number>,
): (T & { readonly verified: boolean })[] {
  return items.map((it) => {
    const count = fileLineCounts.get(it.file as string);
    const verified = count !== undefined && it.line >= 1 && it.line <= count;
    return { ...it, verified };
  });
}

/**
 * Verdict of a freshly computed card. A fresh card certifies the current
 * head, so it is never 'stale' — staleness is applied to an *existing*
 * card by `markCardStale`.
 */
export function cardVerdict(input: DecisionCardInput): CardVerdict {
  const active = allViolations(input).filter((v) => v.acknowledged !== true);
  if (active.length === 0) return 'pass';
  if (input.remediation?.stuck === true) return 'stuck';
  // Governance violations block in any mode — the verdict must match the exit code.
  return input.mode === 'enforce' || active.some(isGovernanceViolation) ? 'fail' : 'observe';
}

/** Progressively tighter budgets: list sections shrink before violations do. */
const BUDGETS: readonly RenderBudget[] = [
  { items: Number.POSITIVE_INFINITY, violations: Number.POSITIVE_INFINITY, text: 1000 },
  { items: 25, violations: Number.POSITIVE_INFINITY, text: 500 },
  { items: 5, violations: 200, text: 300 },
  { items: 0, violations: 50, text: 200 },
  { items: 0, violations: 10, text: 120 },
];

function renderWithBudget(input: DecisionCardInput, budget: RenderBudget): string {
  const verdict = cardVerdict(input);
  const T = cardText(input.locale);
  const certified = input.certifiedSha === null ? T.unverified : `\`${shortSha(input.certifiedSha)}\``;
  return [
    `${CARD_MARKER_PREFIX} sha:${input.headSha} -->`,
    `## ${T.verdict[verdict]}`,
    '',
    T.header(input.risk.tier, certified, input.mode),
    '',
    ...renderSections(input, budget),
    '',
  ].join('\n');
}

/**
 * Render the full Decision Card markdown (deterministic given same inputs).
 * Always below MAX_CARD_CHARS: list sections are truncated first, then the
 * violations list; the marker and verdict are never cut.
 */
export function renderDecisionCard(input: DecisionCardInput): string {
  let md = '';
  for (const budget of BUDGETS) {
    md = renderWithBudget(input, budget);
    if (md.length <= MAX_CARD_CHARS) return md;
  }
  return md;
}

/**
 * Re-label an existing card as stale once a newer commit is pushed: the
 * verdict heading is replaced and a notice added; the marker (old SHA) is
 * kept so the card is still found and later overwritten. Idempotent.
 */
export function markCardStale(markdown: string, currentSha: CommitSha, locale?: Locale): string {
  const lines = markdown.split('\n');
  const idx = lines.findIndex((l) => l.startsWith('## '));
  if (idx < 0) return markdown;
  const T = cardText(locale);
  const rest = lines.slice(idx + 1);
  const second = rest[1] ?? '';
  const noticed = rest[0] === '' && STALE_NOTICE_PREFIXES.some((p) => second.startsWith(p));
  const body = noticed ? rest.slice(2) : rest;
  return [...lines.slice(0, idx), `## ${T.verdict.stale}`, '', T.staleNotice(shortSha(currentSha)), ...body].join('\n');
}
