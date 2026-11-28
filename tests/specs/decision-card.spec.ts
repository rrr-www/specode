import { describe, expect, it } from 'vitest';
import {
  extractCardSha,
  verifyCitations,
  extractAddedTestNames,
  renderDecisionCard,
  cardVerdict,
} from '../../src/domain/decision-card.js';
import type { DecisionCardInput, LlmSpecItem } from '../../src/domain/decision-card.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import type { ChangedFile } from '../../src/domain/diff-parser.js';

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

describe('extractCardSha', () => {
  it('extracts sha from a rendered card marker', () => {
    const md = renderDecisionCard(baseInput());
    expect(extractCardSha(md)).toBe(SHA);
  });
  it('returns null when no marker', () => {
    expect(extractCardSha('# nothing here')).toBeNull();
    expect(extractCardSha('<!-- specode:decision-card:v1 sha:zzz -->')).toBeNull();
  });
});

describe('verifyCitations', () => {
  const counts = new Map([['src/real.ts', 100], ['tests/t.spec.ts', 20]]);
  const item = (file: string, line: number): LlmSpecItem => ({
    summary: 's',
    file: toPosixPath(file),
    line,
  });
  it('verifies real files with in-range lines', () => {
    const r = verifyCitations([item('src/real.ts', 50)], counts);
    expect(r[0]?.verified).toBe(true);
  });
  it('flags fabricated files', () => {
    expect(verifyCitations([item('src/fake.ts', 1)], counts)[0]?.verified).toBe(false);
  });
  it('flags out-of-range lines', () => {
    expect(verifyCitations([item('src/real.ts', 101)], counts)[0]?.verified).toBe(false);
    expect(verifyCitations([item('src/real.ts', 0)], counts)[0]?.verified).toBe(false);
  });
});

describe('extractAddedTestNames', () => {
  it('pulls test names from added TS and Python lines', () => {
    const files: ChangedFile[] = [
      {
        path: toPosixPath('t.spec.ts'),
        status: 'modified',
        addedLines: [
          { lineNumber: 1, content: 'it("handles auth", () => {});' },
          { lineNumber: 2, content: 'test(`renders card`, () => {});' },
          { lineNumber: 3, content: 'const x = 1;' },
        ],
        removedLineCount: 0,
        isBinary: false,
        hunkCount: 1,
      },
      {
        path: toPosixPath('test_a.py'),
        status: 'modified',
        addedLines: [{ lineNumber: 1, content: 'def test_lock_roundtrip():' }],
        removedLineCount: 0,
        isBinary: false,
        hunkCount: 1,
      },
    ];
    expect(extractAddedTestNames(files)).toEqual(['handles auth', 'renders card', 'test_lock_roundtrip']);
  });

  it('does not mistake split()/pytest.skip( for test declarations', () => {
    const files: ChangedFile[] = [
      {
        path: toPosixPath('t.ts'),
        status: 'modified',
        addedLines: [
          { lineNumber: 1, content: "const [m, p] = pattern.split(' ');" },
          { lineNumber: 2, content: 'x = "pytest.skip("' },
        ],
        removedLineCount: 0,
        isBinary: false,
        hunkCount: 1,
      },
    ];
    expect(extractAddedTestNames(files)).toEqual([]);
  });

  it('ignores test declarations inside comments and strings', () => {
    const f = {
      path: toPosixPath('t.spec.ts'),
      status: 'modified' as const,
      addedLines: [
        { lineNumber: 2, content: "// it('line comment', () => {});" },
        { lineNumber: 3, content: "const s = `it('template str', () => {})`;" },
      ],
      removedLineCount: 0,
      isBinary: false,
      hunkCount: 1,
    };
    expect(extractAddedTestNames([f])).toEqual([]);
  });

  it('with file text, declarations inside an unchanged block comment do not count', () => {
    const text = '/*\nit("block comment", () => {});\n*/\nit("real", () => {});\n';
    const f = {
      path: toPosixPath('t.spec.ts'),
      status: 'modified' as const,
      addedLines: [
        { lineNumber: 2, content: 'it("block comment", () => {});' },
        { lineNumber: 4, content: 'it("real", () => {});' },
      ],
      removedLineCount: 0,
      isBinary: false,
      hunkCount: 1,
    };
    expect(extractAddedTestNames([f], new Map([[f.path, text]]))).toEqual(['real']);
  });
});

describe('renderDecisionCard', () => {
  it('embeds the marker and verdict header', () => {
    const md = renderDecisionCard(baseInput());
    expect(md.startsWith(`<!-- specode:decision-card:v1 sha:${SHA} -->`)).toBe(true);
    expect(md).toContain('🟢 specode — PASS');
    expect(md).toContain('`tier1`');
  });
  it('fails in enforce mode with violations', () => {
    const md = renderDecisionCard(
      baseInput({
        escapeHatchViolations: [
          {
            code: 'ESCAPE_HATCH',
            file: toPosixPath('src/a.ts'),
            line: 3,
            snippet: 'x',
            message: 'Escape hatch `as any`',
            why: 'w',
            fix: 'f',
          },
        ],
      }),
    );
    expect(md).toContain('🔴 specode — FAIL');
    expect(md).toContain('src/a.ts:3');
    expect(cardVerdict(baseInput({ escapeHatchViolations: [ { code: 'ESCAPE_HATCH', message: 'm', why: 'w', fix: 'f' } ] }))).toBe('fail');
  });
  it('observes instead of failing in observe mode', () => {
    const v = { code: 'ESCAPE_HATCH' as const, message: 'm', why: 'w', fix: 'f' };
    expect(cardVerdict(baseInput({ mode: 'observe', escapeHatchViolations: [v] }))).toBe('observe');
  });
  it('fails in observe mode when an unacknowledged governance violation is active', () => {
    const gov = {
      code: 'SPEC_LOCK_VIOLATION' as const,
      kind: 'governance' as const,
      file: toPosixPath('specode.yaml'),
      message: 'm',
      why: 'w',
      fix: 'f',
    };
    expect(
      cardVerdict(
        baseInput({ mode: 'observe', specLock: { violations: [gov], addedSpecFiles: [], acknowledged: false } }),
      ),
    ).toBe('fail');
    const acked = baseInput({
      mode: 'observe',
      specLock: { violations: [{ ...gov, acknowledged: true as const }], addedSpecFiles: [], acknowledged: false },
    });
    expect(cardVerdict(acked)).toBe('pass');
  });
  it('marks unverified LLM citations in the card', () => {
    const md = renderDecisionCard(
      baseInput({
        llmSpec: {
          source: 'llm',
          risks: [],
          items: [{ summary: 'hallucinated', file: toPosixPath('src/nope.ts'), line: 99, verified: false }],
        },
      }),
    );
    expect(md).toContain('unverified citation');
  });
  it('a fresh card superseding an older card is not stale; added spec files are listed', () => {
    const input = baseInput({
      sha: { status: 'verified', violations: [], supersedes: OTHER },
      specLock: { violations: [], addedSpecFiles: [toPosixPath('tests/new.spec.ts')], acknowledged: false },
    });
    const md = renderDecisionCard(input);
    expect(md).not.toContain('STALE');
    expect(md).toContain(`supersedes card for \`${OTHER.slice(0, 7)}\``);
    expect(md).toContain('tests/new.spec.ts');
    expect(cardVerdict(input)).toBe('pass');
  });
  it('renders LLM items with testRef and risks', () => {
    const md = renderDecisionCard(
      baseInput({
        llmSpec: {
          source: 'llm',
          risks: ['touches auth boundary'],
          items: [
            { summary: 'auth rule changed', file: toPosixPath('src/auth.ts'), line: 3, testRef: 'auth.spec.ts', verified: true },
          ],
        },
      }),
    );
    expect(md).toContain('auth rule changed');
    expect(md).toContain('auth.spec.ts');
    expect(md).toContain('touches auth boundary');
  });
  it('shows acknowledged violations distinctly', () => {
    const md = renderDecisionCard(
      baseInput({
        specLock: {
          violations: [
            {
              code: 'SPEC_LOCK_VIOLATION',
              kind: 'modified',
              file: toPosixPath('s.spec.ts'),
              message: 'm',
              why: 'w',
              fix: 'f',
              acknowledged: true,
            },
          ],
          addedSpecFiles: [],
          acknowledged: true,
        },
      }),
    );
    expect(md).toContain('acknowledged');
    expect(md).toContain('🟢 specode — PASS'); // acknowledged → not blocking
  });
  it('renders "_None._" when there is nothing to review', () => {
    const md = renderDecisionCard(baseInput({ risk: { tier: 'tier0', files: [] } }));
    expect(md).toContain('_None._');
  });
  it('renders LLM items without testRef', () => {
    const md = renderDecisionCard(
      baseInput({
        llmSpec: {
          source: 'llm',
          risks: [],
          items: [{ summary: 'plain item', file: toPosixPath('src/a.ts'), line: 1 }],
        },
      }),
    );
    expect(md).toContain('plain item');
  });
  it('treats empty LLM item list like no spec changes', () => {
    const md = renderDecisionCard(
      baseInput({ llmSpec: { source: 'llm', risks: [], items: [] } }),
    );
    expect(md).toContain('No spec files changed');
  });
  it('is deterministic: same input → identical markdown', () => {
    const i = baseInput({ addedTestNames: ['a', 'b'], changedSpecFiles: [toPosixPath('s.spec.ts')] });
    expect(renderDecisionCard(i)).toBe(renderDecisionCard(i));
  });
});

describe('renderDecisionCard — remaining branches', () => {
  it('renders repo-level violations without a file as (repo)', () => {
    const md = renderDecisionCard(
      baseInput({
        sha: {
          status: 'mismatch',
          violations: [{ code: 'SHA_MISMATCH', message: 'HEAD moved', why: 'w', fix: 're-run check' }],
        },
      }),
    );
    expect(md).toContain('(repo)');
    expect(md).toContain('SHA_MISMATCH');
  });

  it('renders acknowledged violations with a marker', () => {
    const md = renderDecisionCard(
      baseInput({
        specLock: {
          violations: [
            { code: 'SPEC_LOCK_VIOLATION', kind: 'modified', file: toPosixPath('tests/t.spec.ts'), message: 'm', why: 'w', fix: 'f', acknowledged: true },
          ],
          addedSpecFiles: [],
          acknowledged: true,
        },
      }),
    );
    expect(md).toContain('acknowledged');
  });

  it('renders a null certifiedSha as unverified (marker still carries headSha)', () => {
    const md = renderDecisionCard(baseInput({ certifiedSha: null }));
    expect(md).toContain(SHA.slice(0, 8));
    expect(md).toContain('**Certified SHA:** unverified');
    expect(md).toContain('| Certified SHA | unverified |');
  });

  it('renders the deterministic fallback note for LLM degradation', () => {
    const md = renderDecisionCard(
      baseInput({ llmSpec: { source: 'fallback', items: [], risks: [] } }),
    );
    expect(md).toContain('LLM fallback');
  });

  it('renders tier2 file rows without a matched pattern', () => {
    const md = renderDecisionCard(
      baseInput({
        risk: {
          tier: 'tier2',
          files: [{ file: toPosixPath('src/domain/x.ts'), tier: 'tier2', matches: [] }],
        },
      }),
    );
    expect(md).toContain('src/domain/x.ts');
    expect(md).not.toContain('(matched');
  });
});

describe('renderDecisionCard — evidence row', () => {
  const evRec = (sha: CommitSha, exitCode = 0) => ({
    version: 1 as const,
    kind: 'tests',
    sha,
    recordedAt: '2026-01-01T00:00:00Z',
    command: ['npm', 'test'],
    exitCode,
    durationMs: 10,
  });

  it('shows "none recorded" without records', () => {
    expect(renderDecisionCard(baseInput())).toContain('| Runtime evidence | none recorded |');
  });

  it('summarizes fresh/stale/failed counts', () => {
    const md = renderDecisionCard(
      baseInput({
        evidenceRecords: [evRec(SHA), { ...evRec(OTHER), kind: 'bench' }, { ...evRec(SHA, 2), kind: 'lint' }],
      }),
    );
    expect(md).toContain('| Runtime evidence | 1 fresh · 1 stale · 1 failed |');
  });

  it('lists evidence violations when present', () => {
    const md = renderDecisionCard(
      baseInput({
        evidenceRecords: [evRec(SHA)],
        evidenceViolations: [{ code: 'EVIDENCE_MISSING', message: 'm', why: 'w', fix: 'f' }],
      }),
    );
    expect(md).toContain('1 fresh · 1 violation(s)');
  });

  it('never double-counts a record that is both stale and failed', () => {
    const md = renderDecisionCard(
      baseInput({ evidenceRecords: [evRec(OTHER, 2)] }),
    );
    expect(md).toContain('| Runtime evidence | 0 fresh · 1 stale |');
    expect(md).not.toContain('-1 fresh');
  });
});

describe('renderDecisionCard — mutation row', () => {
  const report = (sha: string) => ({
    version: 1 as const,
    sha,
    recordedAt: '2026-01-01T00:00:00Z',
    score: 0.75,
    killed: 6,
    survived: 2,
    timeouts: 0,
    survivors: [],
  });

  it('shows "not run" without a report', () => {
    expect(renderDecisionCard(baseInput())).toContain('| Mutation score | not run |');
  });

  it('shows the score breakdown when the report matches HEAD', () => {
    const md = renderDecisionCard(baseInput({ mutationReport: report(SHA) }));
    expect(md).toContain('| Mutation score | 75% (6 killed / 2 survived / 0 timeout) |');
  });

  it('a spec judge claims "(locked specs)" only when the recorded scope was locked-files', () => {
    const spec = (specScope?: 'locked-files' | 'command') => ({
      ...report(SHA),
      judge: 'spec' as const,
      ...(specScope !== undefined ? { specScope } : {}),
    });
    expect(renderDecisionCard(baseInput({ mutationReport: spec('locked-files') }))).toContain('| Mutation score (locked specs) |');
    for (const scope of ['command' as const, undefined]) {
      const md = renderDecisionCard(baseInput({ mutationReport: spec(scope) }));
      expect(md).toContain('| Mutation score |');
      expect(md).not.toContain('(locked specs)');
    }
  });

  it('marks the report stale when it certifies a different SHA', () => {
    const md = renderDecisionCard(baseInput({ mutationReport: report(OTHER) }));
    expect(md).toContain('stale — re-run `specode mutate`');
  });
});

describe('extractAddedTestNames: stale diff lines', () => {
  it('a diff line past the end of the file text yields no name', () => {
    const f = {
      path: toPosixPath('t.spec.ts'),
      status: 'modified' as const,
      addedLines: [{ lineNumber: 99, content: "it('stale', () => {});" }],
      removedLineCount: 0,
      isBinary: false,
      hunkCount: 1,
    };
    expect(extractAddedTestNames([f], new Map([[f.path, 'it("only", () => {});\n']]))).toEqual([]);
  });
});
