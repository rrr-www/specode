/**
 * Spec: Japanese Decision Card. `locale: 'ja'` translates headings, table
 * labels and violation text; the machine marker, the SHA, codes and paths
 * are unchanged, and omitting `locale` renders the English card byte-for-byte.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  MAX_CARD_CHARS,
  extractCardSha,
  markCardStale,
  renderDecisionCard,
} from '../../src/domain/decision-card.js';
import { cardText } from '../../src/domain/decision-card-text.js';
import type { DecisionCardInput } from '../../src/domain/decision-card.js';
import { parseCommitSha } from '../../src/domain/sha-discipline.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { Violation } from '../../src/domain/types.js';
import { checkGovernanceChanges } from '../../src/domain/spec-lock.js';

const SHA = parseCommitSha('a'.repeat(40)) as CommitSha;
const NEXT = parseCommitSha('b'.repeat(40)) as CommitSha;

const hatch: Violation = {
  code: 'ESCAPE_HATCH',
  file: toPosixPath('src/a.ts'),
  line: 2,
  snippet: 'let x: any',
  message: 'Escape hatch `: any` added in src/a.ts',
  why: 'It weakens the type system and hides defects the spec cannot see.',
  fix: 'Give the value a precise type (or `unknown` plus narrowing) instead of bypassing the checker.',
};

function input(overrides: Partial<DecisionCardInput> = {}): DecisionCardInput {
  return {
    headSha: SHA,
    certifiedSha: SHA,
    mode: 'enforce',
    risk: { tier: 'tier2', files: [{ file: toPosixPath('tests/a.spec.ts'), tier: 'tier2', matches: [{ pattern: 'tests/**', tier: 'tier2' }] }] },
    specLock: { violations: checkGovernanceChanges([toPosixPath('specode.yaml')]), addedSpecFiles: [toPosixPath('tests/new.spec.ts')], acknowledged: false },
    escapeHatchViolations: [hatch],
    boundaryViolations: [],
    mutationReport: null,
    evidenceRecords: [],
    evidenceViolations: [],
    sha: { status: 'verified', violations: [] },
    changedFiles: [],
    changedSpecFiles: [toPosixPath('tests/a.spec.ts')],
    addedTestNames: ['adds tax'],
    llmSpec: null,
    durationMs: 7,
    insights: { changedFunctions: [{ file: toPosixPath('src/a.ts'), line: 2, text: 'g' }], untestedBranches: [], breakingChanges: [] },
    ...overrides,
  };
}

describe('Japanese card', () => {
  const ja = renderDecisionCard(input({ locale: 'ja' }));

  it('keeps the machine marker on the first line and the SHA extractable', () => {
    expect(ja.split('\n')[0]).toBe(`<!-- specode:decision-card:v1 sha:${SHA} -->`);
    expect(extractCardSha(ja)).toBe(SHA);
  });

  it('translates the verdict, headings and table labels', () => {
    expect(ja).toContain('## 🔴 specode — 不合格');
    for (const heading of ['### 📋 仕様の変更', '### 🧩 変更された関数', '### ⚠️ 人の確認が必要な点', '🔍 機械による検証']) {
      expect(ja).toContain(heading);
    }
    for (const label of ['リスク Tier', '証明した SHA', 'モード', '仕様のロック', '抜け道']) expect(ja).toContain(label);
    expect(ja).not.toMatch(/Requires Human Review|Machine verification|Spec Changes/);
  });

  it('translates violation text but keeps codes and locations', () => {
    expect(ja).toContain('**ESCAPE_HATCH** `src/a.ts:2`');
    expect(ja).toContain('**SPEC_LOCK_VIOLATION**');
    expect(ja).toMatch(/理由: .*型/);
    expect(ja).toContain('直し方:');
    expect(ja).not.toContain('Why: It weakens');
  });

  it('translates insight counts when review items exist', () => {
    const md = renderDecisionCard(
      input({
        locale: 'ja',
        insights: {
          changedFunctions: [{ file: toPosixPath('src/a.ts'), line: 2, text: 'g' }],
          untestedBranches: [{ file: toPosixPath('src/b.ts'), line: 7, text: 'if (x) {' }],
          breakingChanges: [{ file: toPosixPath('src/c.ts'), line: 1, text: 'export `y` removed' }],
        },
      }),
    );
    expect(md).toContain('破壊的変更の候補 1 件');
    expect(md).toContain('テストされていない分岐 1 件');
  });

  it('every verdict has a Japanese label', () => {
    expect(renderDecisionCard(input({ locale: 'ja', specLock: { violations: [], addedSpecFiles: [], acknowledged: false }, escapeHatchViolations: [] }))).toContain('— 合格');
    expect(renderDecisionCard(input({ locale: 'ja', mode: 'observe', specLock: { violations: [], addedSpecFiles: [], acknowledged: false } }))).toContain('— 観測');
    expect(renderDecisionCard(input({ locale: 'ja', remediation: { stuck: true, attempts: 3 } }))).toContain('人の対応が必要');
  });
});

describe('English stays the default', () => {
  it('no locale and locale "en" render the same card', () => {
    expect(renderDecisionCard(input({ locale: 'en' }))).toBe(renderDecisionCard(input()));
    expect(renderDecisionCard(input())).toContain('## 🔴 specode — FAIL');
  });
});

describe('stale relabel', () => {
  it('relabels a Japanese card in Japanese and stays idempotent', () => {
    const once = markCardStale(renderDecisionCard(input({ locale: 'ja' })), NEXT, 'ja');
    expect(once).toContain('## 🟡 specode — 古い結果');
    expect(once).toContain('`bbbbbbb`');
    expect(markCardStale(once, NEXT, 'ja')).toBe(once);
    expect(extractCardSha(once)).toBe(SHA);
  });

  it('a notice in either language is replaced, never stacked', () => {
    const en = markCardStale(renderDecisionCard(input()), NEXT);
    const switched = markCardStale(en, NEXT, 'ja');
    expect(switched.match(/^> ⚠️/gm)).toHaveLength(1);
    expect(markCardStale(switched, NEXT, 'en').match(/^> ⚠️/gm)).toHaveLength(1);
  });
});

describe('size cap', () => {
  it('a Japanese card with many hostile violations stays below the cap (PBT)', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 400 }), fc.integer({ min: 1, max: 400 }), (s, n) => {
        const vs: Violation[] = Array.from({ length: n }, (_, i) => ({ ...hatch, line: i + 1, message: s, why: s, fix: s }));
        const md = renderDecisionCard(input({ locale: 'ja', escapeHatchViolations: vs }));
        expect(md.length).toBeLessThanOrEqual(MAX_CARD_CHARS);
        expect(extractCardSha(md)).toBe(SHA);
      }),
      { numRuns: 25 },
    );
  });
});

describe('Japanese machine table labels', () => {
  const M = cardText('ja').machine;

  it('every evidence/SHA/audit label renders non-empty Japanese text', () => {
    const texts = [
      M.summary, M.head, M.evidence, M.noneRecorded, M.sha, M.viaMerge, M.insights, M.audit, M.auditStale,
      M.reverseSpec, M.deterministic, M.duration, M.mutation, M.mutationLockedSpecs, M.notRun, M.mutationStale,
      M.certifiedSha, M.riskTier, M.filesChanged, M.specLock, M.escapeHatches, M.boundaries, M.specSeparation,
      M.clean, M.noneFound, M.llmFallback,
    ];
    for (const t of texts) expect(t.length).toBeGreaterThan(0);
    expect(M.shaStatus.verified).toBe('確認済み');
    expect(M.shaStatus.unverified).toBe('未検証');
    expect(M.shaStatus.mismatch).toBe('不一致');
  });

  it('interpolating labels carry their values', () => {
    expect(M.fresh(3)).toContain('3');
    expect(M.staleCount(2)).toContain('2');
    expect(M.failed(1)).toContain('1');
    expect(M.violations(4)).toContain('4');
    expect(M.found(5)).toContain('5');
    expect(M.supersedes('abc1234')).toContain('abc1234');
    expect(M.breaking(0)).toContain('なし');
    expect(M.breaking(2)).toContain('2');
    expect(M.untested(0)).toContain('なし');
    expect(M.untested(3)).toContain('3');
    expect(M.partial(2, 500)).toContain('2');
    expect(M.partial(2, 500)).toContain('500');
    expect(M.auditFindings(4, '2 dropped')).toContain('4');
    expect(M.auditFindings(4, '2 dropped')).toContain('2 dropped');
    expect(M.fromLlm(6)).toContain('6');
    expect(M.mutationDetail('92%', 23, 2, 1)).toContain('92%');
  });
});
