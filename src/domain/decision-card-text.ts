/**
 * Fixed wording of the Decision Card in each output language. The English
 * table is the historical card text, byte for byte. Untrusted text (paths,
 * LLM output) is never part of these strings; callers escape it.
 * Pure module.
 */

import type { Locale } from './locale.js';

export type CardVerdictKey = 'pass' | 'observe' | 'stale' | 'fail' | 'stuck';

/** What a truncated list counts, e.g. "3 more files". */
export type ListKind =
  | 'items' | 'risks' | 'specFiles' | 'tests' | 'files' | 'violations' | 'candidates' | 'branches' | 'functions' | 'signals' | 'gaps';

/** Spec-weakening section (advisory; see spec-weakening.ts). */
export interface WeakeningText {
  readonly heading: string;
  readonly intro: string;
  readonly none: string;
  readonly kind: Readonly<Record<'assertions_removed' | 'matcher_weakened' | 'expected_value_changed', string>>;
  readonly partial: (n: number) => string;
  readonly row: string;
  readonly rowValue: (n: number) => string;
}

/** Which question a surviving mutant raises (see spec-gaps.ts). */
export type GapQuestionKey =
  | 'boundaryValue' | 'inverted' | 'logical' | 'boolean' | 'offByOne' | 'earlyReturn' | 'arithmetic';

export interface GapText {
  readonly heading: string;
  /** Intro line; `lockedSpecs` = judged by `mutation.judge: spec`. */
  readonly intro: (lockedSpecs: boolean) => string;
  readonly question: Readonly<Record<GapQuestionKey, string>>;
  /** Shown for an empty original / replacement (a deleted line). */
  readonly blank: string;
  readonly removed: string;
}

/** Advisory "docs referencing changed files" section (doc-link.ts). */
export interface DocLinksText {
  readonly heading: string;
  readonly intro: string;
}

export interface CardText {
  readonly verdict: Readonly<Record<CardVerdictKey, string>>;
  readonly header: (tier: string, certified: string, mode: string) => string;
  readonly unverified: string;
  readonly more: (n: number, kind: ListKind) => string;
  readonly specChanges: string;
  readonly llmNote: string;
  readonly unverifiedCitation: string;
  /** Reverse-Spec ↔ test linkage badges and the review-section count (spec-test-link.ts). */
  readonly testLink: Readonly<Record<'linked' | 'unverified' | 'missing', string>>;
  readonly testGaps: (n: number) => string;
  readonly llmRisks: string;
  readonly noSpecChanges: string;
  readonly specChanged: string;
  readonly testAdded: string;
  readonly changedFunctions: string;
  readonly humanReview: string;
  readonly remediationStopped: (attempts: number) => string;
  readonly tier2Intro: string;
  readonly matched: (pattern: string) => string;
  readonly newSpecFiles: string;
  readonly none: string;
  readonly violationCount: (n: number) => string;
  readonly repo: string;
  readonly acknowledged: string;
  readonly why: string;
  readonly fix: string;
  readonly breakingIntro: string;
  readonly untestedIntro: string;
  readonly gaps: GapText;
  readonly machine: MachineText;
  readonly staleNotice: (sha: string) => string;
  readonly weakening: WeakeningText;
  readonly docLinks: DocLinksText;
}

export interface MachineText {
  readonly summary: string;
  readonly head: string;
  readonly certifiedSha: string;
  readonly riskTier: string;
  readonly filesChanged: string;
  readonly specLock: string;
  readonly escapeHatches: string;
  readonly boundaries: string;
  /** `specSeparation` row (shown only when the option is set). */
  readonly specSeparation: string;
  readonly clean: string;
  readonly noneFound: string;
  readonly violations: (n: number) => string;
  readonly found: (n: number) => string;
  readonly mutation: string;
  /** Row label when the mutants were judged by the locked spec tests (`mutation.judge: spec`). */
  readonly mutationLockedSpecs: string;
  readonly notRun: string;
  readonly mutationStale: string;
  readonly mutationDetail: (score: string, killed: number, survived: number, timeouts: number) => string;
  readonly evidence: string;
  readonly noneRecorded: string;
  readonly fresh: (n: number) => string;
  readonly staleCount: (n: number) => string;
  readonly failed: (n: number) => string;
  readonly sha: string;
  readonly shaStatus: Readonly<Record<'verified' | 'unverified' | 'mismatch', string>>;
  readonly viaMerge: string;
  readonly supersedes: (sha: string) => string;
  readonly insights: string;
  readonly breaking: (n: number) => string;
  readonly untested: (n: number) => string;
  readonly partial: (n: number, max: number) => string;
  readonly audit: string;
  readonly auditStale: string;
  readonly auditFindings: (n: number, detail: string) => string;
  readonly reverseSpec: string;
  readonly deterministic: string;
  readonly fromLlm: (n: number) => string;
  readonly llmFallback: string;
  readonly duration: string;
}

import { EN } from './decision-card-text-en.js';
import { JA } from './decision-card-text-ja.js';

export function cardText(locale: Locale | undefined): CardText {
  return locale === 'ja' ? JA : EN;
}

/** Notice lines of every language, so a relabel replaces any of them. */
export const STALE_NOTICE_PREFIXES: readonly string[] = ['> ⚠️ New commits were pushed', '> ⚠️ 新しいコミットが push されました'];
