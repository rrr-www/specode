/**
 * English Decision Card wording — the historical card text, byte for byte.
 * Untrusted text (paths, LLM output) is never part of these strings; callers
 * escape it. Pure module.
 */

import type { CardText, ListKind } from './decision-card-text.js';
import { noun, plural } from './plural.js';

const EN_KIND: Readonly<Record<ListKind, (n: number) => string>> = {
  items: (n) => noun(n, 'item'), risks: (n) => noun(n, 'risk'), specFiles: (n) => noun(n, 'spec file'),
  tests: (n) => noun(n, 'test'), files: (n) => noun(n, 'file'),
  violations: (n) => `${noun(n, 'violation')} — run \`specode check --json\` for the full list`,
  candidates: (n) => noun(n, 'candidate'), branches: (n) => noun(n, 'branch', 'branches'),
  functions: (n) => noun(n, 'function'), signals: (n) => noun(n, 'signal'), gaps: (n) => noun(n, 'gap'),
};

export const EN: CardText = {
  verdict: {
    pass: '🟢 specode — PASS',
    observe: '🟡 specode — OBSERVE (violations detected, mode=observe)',
    stale: '🟡 specode — STALE (re-verify needed)',
    fail: '🔴 specode — FAIL',
    stuck: '🛑 specode — NEEDS HUMAN (auto-remediation limit reached)',
  },
  header: (tier, certified, mode) => `**Risk tier:** \`${tier}\` · **Certified SHA:** ${certified} · **Mode:** \`${mode}\``,
  unverified: 'unverified',
  more: (n, kind) => `- _…and ${n} more ${EN_KIND[kind](n)} (truncated to fit the comment size limit)_`,
  specChanges: '### 📋 Spec Changes',
  llmNote: '_LLM-generated summary — unverified prose; file:line citations are checked mechanically._',
  unverifiedCitation: ' `[⚠️ unverified citation]`',
  testLink: { linked: ' `[✅ test found]`', unverified: ' `[⚠️ test not found]`', missing: ' `[🧪 no test]`' },
  testGaps: (n) => `**Spec changes not backed by a test: ${n}**`,
  llmRisks: '**LLM-flagged risks** _(LLM-generated)_:',
  noSpecChanges: '_No spec files changed in this PR._',
  specChanged: 'Spec changed',
  testAdded: 'Test added',
  changedFunctions: '### 🧩 Changed Functions',
  humanReview: '### ⚠️ Requires Human Review',
  remediationStopped: (a) => `**Auto-remediation stopped after ${plural(a, 'attempt')}** — the circuit breaker tripped. A human must fix the remaining violations.`,
  tier2Intro: '**Risk tier 2** — high-blast-radius files changed:',
  matched: (p) => ` (matched ${p})`,
  newSpecFiles: '**New spec files** (not yet locked):',
  none: '_None._',
  violationCount: (n) => `**${plural(n, 'violation')}:**`,
  repo: '(repo)',
  acknowledged: ' _(acknowledged)_',
  why: 'Why',
  fix: 'Fix',
  breakingIntro: '**Breaking-change candidates** — public API removed or destructive SQL:',
  untestedIntro: '**Untested branches** — no spec or test file changed in this PR refers to these files:',
  gaps: {
    heading: '### ❓ Spec Gaps',
    intro: (locked) =>
      `_\`specode mutate\` changed these lines and ${locked ? 'the locked spec tests' : 'the test command'} still passed. Each is a decision the spec leaves open: pin it with a spec test, or confirm it does not matter._`,
    question: {
      boundaryValue: 'Should the boundary value itself (both sides equal) be included?',
      inverted: 'Nothing fails when this check is inverted. Which inputs is each branch meant for?',
      logical: 'Must both conditions hold, or is one of them enough?',
      boolean: 'Which behaviour does this flag select, and is that behaviour specified?',
      offByOne: 'What is the exact limit here (off-by-one)?',
      earlyReturn: 'Which input is this early return meant to handle, and what should the result be?',
      arithmetic: 'Which computed value is expected here?',
    },
    blank: '(blank)',
    removed: '(removed)',
  },
  machine: {
    summary: '🔍 Machine verification', head: '| Check | Result |',
    certifiedSha: 'Certified SHA', riskTier: 'Risk tier', filesChanged: 'Files changed', specLock: 'Spec lock',
    escapeHatches: 'Escape hatches', boundaries: 'Architecture boundaries', specSeparation: 'Spec/impl separation', clean: 'clean', noneFound: 'none',
    violations: (n) => plural(n, 'violation'), found: (n) => `${n} found`,
    mutation: 'Mutation score', mutationLockedSpecs: 'Mutation score (locked specs)', notRun: 'not run', mutationStale: 'stale — re-run `specode mutate`',
    mutationDetail: (s, k, sv, t) => `${s} (${k} killed / ${sv} survived / ${t} timeout)`,
    evidence: 'Runtime evidence', noneRecorded: 'none recorded',
    fresh: (n) => `${n} fresh`, staleCount: (n) => `${n} stale`, failed: (n) => `${n} failed`,
    sha: 'SHA discipline', shaStatus: { verified: 'verified', unverified: 'unverified', mismatch: 'mismatch' },
    viaMerge: 'via PR merge commit', supersedes: (s) => `supersedes card for \`${s}\``,
    insights: 'Change insights',
    breaking: (n) => (n === 0 ? 'no breaking-change candidates' : plural(n, 'breaking-change candidate')),
    untested: (n) => (n === 0 ? 'no untested branches' : plural(n, 'untested branch', 'untested branches')),
    partial: (n, max) => `removed-export scan partial in ${plural(n, 'file')} (over ${max} removed lines)`,
    audit: 'Audit', auditStale: 'stale — re-run `specode audit`',
    auditFindings: (n, d) => `${plural(n, 'finding')} (${d})`,
    reverseSpec: 'Reverse-spec', deterministic: 'deterministic (no LLM)',
    fromLlm: (n) => `${plural(n, 'item')} from LLM`, llmFallback: 'deterministic (LLM fallback)',
    duration: 'Duration',
  },
  staleNotice: (s) => `> ⚠️ New commits were pushed — HEAD is now \`${s}\`. This card is out of date; re-verification is in progress.`,
  weakening: {
    heading: '### 🔬 Spec Weakening Signals',
    intro: '_Advisory: spec files changed in this PR. These edits can pass Spec Lock (same test count, or an approved relock) while checking less — review them before approving._',
    none: '_No weakening signals in the changed spec files._',
    kind: { assertions_removed: 'Assertions removed', matcher_weakened: 'Weaker matcher', expected_value_changed: 'Expected value changed' },
    partial: (n) => `_Removed lines were not fully available for ${plural(n, 'file')}; the scan is partial._`,
    row: 'Spec weakening', rowValue: (n) => (n === 0 ? 'no signals' : `${plural(n, 'signal')} (advisory)`),
  },
  docLinks: {
    heading: '### 📄 Docs referencing changed files',
    intro: '_Advisory: these docs point at files this PR changes — confirm they still describe them._',
  },
};
