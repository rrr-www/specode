import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { specGapQuestion, specGapsFor } from '../../src/domain/spec-gaps.js';
import { renderDecisionCard } from '../../src/domain/decision-card.js';
import type { DecisionCardInput } from '../../src/domain/decision-card.js';
import type { MutantKind, MutationReportFile } from '../../src/domain/mutation.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';

/**
 * Spec gaps: a mutant that survives is behaviour no test pins down. The card
 * turns each survivor into a question a human can answer ("which result is
 * intended here?") instead of a bare score. Advisory only — it never changes
 * the verdict or the exit code.
 */

const SHA = 'a'.repeat(40) as CommitSha;
const OTHER = 'b'.repeat(40) as CommitSha;

const KINDS: readonly MutantKind[] = ['comparison', 'logical', 'boolean', 'boundary', 'return_delete', 'arithmetic'];

function survivor(over: Partial<MutationReportFile['survivors'][number]> = {}): MutationReportFile['survivors'][number] {
  return { file: 'src/discount.ts', line: 42, kind: 'comparison', original: '>=', replacement: '>', hint: 'h', ...over };
}

function report(sha: string, survivors: MutationReportFile['survivors'], judge?: 'suite' | 'spec'): MutationReportFile {
  return {
    version: 1,
    sha,
    recordedAt: '2026-01-01T00:00:00Z',
    score: 0.5,
    killed: 1,
    survived: survivors.length,
    timeouts: 0,
    survivors,
    ...(judge !== undefined ? { judge } : {}),
  };
}

const HASH = 'a'.repeat(64);

function sourced(sha: string, survivors: MutationReportFile['survivors'], judge: 'suite' | 'spec' = 'suite'): MutationReportFile {
  return {
    ...report(sha, survivors, judge),
    // A spec-judged report records how the command was scoped; `command` is
    // the unverifiable scope — never claimed as locked specs.
    ...(judge === 'spec' ? { specScope: 'locked-files' as const } : {}),
    sources: Object.fromEntries(survivors.map((s) => [s.file, HASH])),
  };
}

/** Source files verified to still match the report's recorded hashes. */
const verified = (r: MutationReportFile): Set<string> => new Set(r.survivors.map((s) => s.file));

function card(over: Partial<DecisionCardInput> = {}): DecisionCardInput {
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
    durationMs: 1,
    ...over,
  };
}

describe('specGapQuestion: one human question per surviving mutant kind', () => {
  it.each([
    ['comparison', '>=', '>', /boundary value itself/],
    ['comparison', '<', '<=', /boundary value itself/],
    ['comparison', '===', '!==', /inverted/],
    ['logical', '&&', '||', /both conditions/],
    ['logical', 'or', 'and', /both conditions/],
    ['boolean', 'true', 'false', /flag/],
    ['boundary', '+ 1', '- 1', /off-by-one/],
    ['return_delete', '  return null;', '', /early return/],
    ['arithmetic', '*', '/', /computed value/],
  ] as const)('%s %s → %s', (kind, original, replacement, re) => {
    const q = specGapQuestion({ kind, original, replacement });
    expect(q).toMatch(re);
    expect(q.endsWith('?')).toBe(true);
  });

  it('PBT: every kind yields a non-empty question ending in "?"', () => {
    fc.assert(
      fc.property(fc.constantFrom(...KINDS), fc.string(), fc.string(), (kind, original, replacement) => {
        const q = specGapQuestion({ kind, original, replacement });
        return q.length > 0 && q.endsWith('?');
      }),
    );
  });
});

describe('specGapsFor: only a report for the current HEAD counts', () => {
  it('null report → no gaps', () => {
    expect(specGapsFor(null, SHA)).toEqual([]);
  });

  it('stale report (other SHA) → no gaps: its lines may no longer exist', () => {
    expect(specGapsFor(report(OTHER, [survivor()]), SHA)).toEqual([]);
  });

  it('fresh report → one gap per survivor, sorted by file then line', () => {
    const rep = sourced(SHA, [survivor({ file: 'src/b.ts', line: 3 }), survivor({ file: 'src/a.ts', line: 9 }), survivor({ file: 'src/a.ts', line: 2 })], 'spec');
    const gaps = specGapsFor(rep, SHA, undefined, verified(rep));
    expect(gaps.map((g) => `${g.file}:${g.line}`)).toEqual(['src/a.ts:2', 'src/a.ts:9', 'src/b.ts:3']);
    expect(gaps[0]?.question).toMatch(/boundary value itself/);
  });

  it('PBT: output order is independent of survivor order', () => {
    const arb = fc.array(
      fc.record({
        file: fc.constantFrom('src/a.ts', 'src/b.ts', 'src/c.py'),
        line: fc.integer({ min: 1, max: 50 }),
        kind: fc.constantFrom(...KINDS),
      }),
      { maxLength: 12 },
    );
    fc.assert(
      fc.property(arb, (items) => {
        const svs = items.map((i) => survivor(i));
        const key = (r: ReturnType<typeof specGapsFor>) => r.map((g) => `${g.file}:${g.line}:${g.kind}`).join('|');
        const a = sourced(SHA, svs, 'spec');
        const b = sourced(SHA, [...svs].reverse(), 'spec');
        return key(specGapsFor(a, SHA, undefined, verified(a))) === key(specGapsFor(b, SHA, undefined, verified(b)));
      }),
    );
  });
});

describe('Decision Card: Spec Gaps section', () => {
  it('absent when mutate never ran, ran on another SHA, or nothing survived', () => {
    for (const m of [null, report(OTHER, [survivor()]), report(SHA, [])]) {
      expect(renderDecisionCard(card({ mutationReport: m }))).not.toContain('Spec Gaps');
    }
  });

  it('lists each survivor as a question with file:line and the mutation', () => {
    const rep = sourced(SHA, [survivor()], 'spec');
    const md = renderDecisionCard(card({ mutationReport: rep, mutationSourceMatches: verified(rep) }));
    expect(md).toContain('### ❓ Spec Gaps');
    expect(md).toContain('`src/discount.ts:42`');
    expect(md).toContain('`>=` → `>`');
    expect(md).toMatch(/boundary value itself.*\?/);
  });

  it('is advisory: survivors alone never change a PASS verdict', () => {
    const rep = sourced(SHA, [survivor()], 'spec');
    const md = renderDecisionCard(card({ mutationReport: rep, mutationSourceMatches: verified(rep) }));
    expect(md).toContain('PASS');
  });

  it('says when the score was judged by locked spec tests only', () => {
    const rep = sourced(SHA, [survivor()], 'spec');
    const spec = renderDecisionCard(card({ mutationReport: rep, mutationSourceMatches: verified(rep) }));
    expect(spec).toContain('locked spec tests');
    expect(spec).toContain('| Mutation score (locked specs) |');
    const suite = renderDecisionCard(
      card({ mutationReport: sourced(SHA, [survivor()]), mutationSourceMatches: new Set(['src/discount.ts']) }),
    );
    expect(suite).toContain('### ❓ Spec Gaps');
    expect(suite).not.toContain('locked spec tests');
  });

  it('neutralises markdown in survivor text (untrusted source lines)', () => {
    const md = renderDecisionCard(
      card({
        mutationReport: sourced(SHA, [survivor({ kind: 'return_delete', original: '  return `x` <!-- y -->', replacement: '' })], 'spec'),
        mutationSourceMatches: new Set(['src/discount.ts']),
      }),
    );
    expect(md).not.toContain('<!-- y -->');
  });

  it('renders in Japanese with locale ja (heading, intro, question)', () => {
    const rep = sourced(SHA, [survivor()], 'spec');
    const md = renderDecisionCard(card({ locale: 'ja', mutationReport: rep, mutationSourceMatches: verified(rep) }));
    expect(md).toContain('### ❓ 仕様の穴');
    expect(md).toContain('ロック済みの仕様テスト');
    expect(md).toContain('境界の値そのもの');
    expect(md).not.toContain('Spec Gaps');
  });

  it('caps the list so a large report still fits the card', () => {
    const many = Array.from({ length: 50 }, (_, i) => survivor({ line: i + 1 }));
    const rep = sourced(SHA, many, 'spec');
    const md = renderDecisionCard(card({ mutationReport: rep, mutationSourceMatches: verified(rep) }));
    expect(md).toMatch(/…and 40 more gap\(s\)/);
  });
});

describe('specGapsFor: only verified mutant sources count', () => {
  it('a suite report without recorded sources shows nothing: the mutated content cannot be confirmed', () => {
    expect(specGapsFor(report(SHA, [survivor()], 'suite'), SHA)).toEqual([]);
    // Reports written before the judge field existed default to the same rule.
    expect(specGapsFor(report(SHA, [survivor()]), SHA)).toEqual([]);
  });

  it('a spec-judge report without sources shows nothing: mutants come from worktree sources under either judge', () => {
    expect(specGapsFor(report(SHA, [survivor()], 'spec'), SHA)).toEqual([]);
  });

  it('recorded sources: only survivors whose file still matches the recorded hash are shown', () => {
    const rep = sourced(SHA, [survivor({ file: 'src/a.ts' }), survivor({ file: 'src/b.ts' })]);
    const gaps = specGapsFor(rep, SHA, undefined, new Set(['src/a.ts']));
    expect(gaps.map((g) => g.file)).toEqual(['src/a.ts']);
  });

  it('a reverted change hides its question: the recorded hash no longer matches', () => {
    const rep = sourced(SHA, [survivor()]);
    expect(specGapsFor(rep, SHA, undefined, new Set())).toEqual([]);
    expect(specGapsFor(rep, SHA, undefined, new Set(['src/discount.ts']))).toHaveLength(1);
  });
});
