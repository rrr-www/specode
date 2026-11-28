/**
 * Decision Card: deterministic change insights (changed functions, untested
 * branches, breaking-change candidates) and the audit row. Both inputs are
 * optional, so a card built without them renders exactly as before.
 */
import { describe, expect, it } from 'vitest';
import { cardVerdict, renderDecisionCard } from '../../src/domain/decision-card.js';
import type { DecisionCardInput } from '../../src/domain/decision-card.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import type { ChangeInsights } from '../../src/domain/change-insights.js';
import type { AuditFile } from '../../src/domain/audit.js';

const SHA = 'a'.repeat(40) as CommitSha;
const OTHER = 'b'.repeat(40) as CommitSha;

function baseInput(overrides: Partial<DecisionCardInput> = {}): DecisionCardInput {
  return {
    headSha: SHA,
    certifiedSha: SHA,
    mode: 'enforce',
    risk: { tier: 'tier1', files: [] },
    specLock: { violations: [], addedSpecFiles: [], acknowledged: false },
    escapeHatchViolations: [],
    boundaryViolations: [],
    mutationReport: null,
    evidenceRecords: [],
    evidenceViolations: [],
    sha: { status: 'verified', violations: [] },
    changedFiles: [],
    changedSpecFiles: [],
    addedTestNames: [],
    llmSpec: null,
    durationMs: 12,
    ...overrides,
  };
}

const loc = (file: string, line: number, text: string) => ({ file: toPosixPath(file), line, text });

const INSIGHTS: ChangeInsights = {
  changedFunctions: [loc('src/domain/shipping.ts', 3, 'shippingFee')],
  untestedBranches: [loc('src/domain/shipping.ts', 51, 'if (isIsland(code)) {')],
  breakingChanges: [loc('src/domain/order.ts', 10, 'export `total` removed')],
};

describe('decision card: change insights', () => {
  it('renders nothing new when insights and audit are absent', () => {
    const md = renderDecisionCard(baseInput());
    expect(md).not.toContain('Changed functions');
    expect(md).not.toContain('Untested branches');
    expect(md).not.toContain('Breaking-change candidates');
    expect(md).not.toContain('| Audit |');
  });

  it('lists breaking-change candidates and untested branches under human review', () => {
    const md = renderDecisionCard(baseInput({ insights: INSIGHTS }));
    const review = md.slice(md.indexOf('### ⚠️ Requires Human Review'));
    expect(review).toContain('**Breaking-change candidates**');
    expect(review).toContain('`src/domain/order.ts:10` — export `total` removed');
    expect(review).toContain('**Untested branches**');
    expect(review).toContain('`src/domain/shipping.ts:51`');
    expect(review).not.toContain('_None._');
  });

  it('lists changed functions in their own section', () => {
    const md = renderDecisionCard(baseInput({ insights: INSIGHTS }));
    expect(md).toContain('### 🧩 Changed Functions');
    expect(md).toContain('- `shippingFee` — `src/domain/shipping.ts:3`');
  });

  it('states the all-clear when insights were computed and found nothing', () => {
    const md = renderDecisionCard(
      baseInput({ insights: { changedFunctions: [], untestedBranches: [], breakingChanges: [] } }),
    );
    expect(md).toContain('| Change insights | no breaking-change candidates · no untested branches |');
    expect(md).not.toContain('### 🧩 Changed Functions');
  });

  it('never changes the verdict: insights are advisory', () => {
    expect(cardVerdict(baseInput({ insights: INSIGHTS }))).toBe(cardVerdict(baseInput()));
  });

  it('escapes untrusted snippets', () => {
    const md = renderDecisionCard(
      baseInput({ insights: { ...INSIGHTS, untestedBranches: [loc('src/a.ts', 1, 'if (a) { // <!-- x --> @here')] } }),
    );
    expect(md).not.toContain('<!-- x -->');
  });
});

describe('decision card: audit row', () => {
  const audit = (sha: CommitSha, findings: AuditFile['findings']): AuditFile => ({ version: 1, sha, source: 'llm', findings });

  it('shows the findings of an audit for the certified commit', () => {
    const md = renderDecisionCard(
      baseInput({
        audit: audit(SHA, [
          { file: 'src/a.ts', line: 1, severity: 'error', message: 'm', suggestion: '' },
          { file: 'src/a.ts', severity: 'warn', message: 'n', suggestion: '' },
        ]),
      }),
    );
    expect(md).toContain('| Audit | 2 finding(s) (1 error · 1 warn, llm) |');
  });

  it('accepts an audit of the checked commit (CI merge commit) for a card about the PR head', () => {
    const md = renderDecisionCard(baseInput({ audit: audit(OTHER, []), checkedSha: OTHER }));
    expect(md).toContain('| Audit | 0 finding(s) (llm) |');
  });

  it('marks an audit for another commit as stale and a missing one as not run', () => {
    expect(renderDecisionCard(baseInput({ audit: audit(OTHER, []) }))).toContain('| Audit | stale — re-run `specode audit` |');
    expect(renderDecisionCard(baseInput({ audit: null }))).toContain('| Audit | not run |');
  });
});
