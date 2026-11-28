import { describe, expect, it } from 'vitest';
import { renderDecisionCard } from '../../src/domain/decision-card.js';
import type { DecisionCardInput } from '../../src/domain/decision-card.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';

const SHA = '0123456789abcdef0123456789abcdef01234567' as CommitSha;

const PASS_INPUT: DecisionCardInput = {
  headSha: SHA,
  certifiedSha: SHA,
  mode: 'enforce',
  risk: {
    tier: 'tier2',
    files: [
      {
        file: toPosixPath('src/domain/risk-tier.ts'),
        tier: 'tier2',
        matches: [{ pattern: 'src/domain/**', tier: 'tier2' }],
      },
    ],
  },
  specLock: { violations: [], addedSpecFiles: [], acknowledged: false },
  escapeHatchViolations: [],
  boundaryViolations: [],
  mutationReport: null,
  evidenceRecords: [],
  evidenceViolations: [],
  sha: { status: 'verified', violations: [] },
  changedFiles: [
    {
      path: toPosixPath('src/domain/risk-tier.ts'),
      status: 'modified',
      addedLines: [{ lineNumber: 10, content: 'const x = 1;' }],
      removedLineCount: 0,
      isBinary: false,
      hunkCount: 1,
    },
    {
      path: toPosixPath('tests/specs/risk-tier.spec.ts'),
      status: 'modified',
      addedLines: [{ lineNumber: 5, content: 'it("covers tier ordering", () => {});' }],
      removedLineCount: 0,
      isBinary: false,
      hunkCount: 1,
    },
  ],
  changedSpecFiles: [toPosixPath('tests/specs/risk-tier.spec.ts')],
  addedTestNames: ['covers tier ordering'],
  llmSpec: null,
  durationMs: 42,
};

const FAIL_INPUT: DecisionCardInput = {
  ...PASS_INPUT,
  escapeHatchViolations: [
    {
      code: 'ESCAPE_HATCH',
      file: toPosixPath('src/domain/risk-tier.ts'),
      line: 10,
      snippet: 'const x = v as any;',
      message: 'Escape hatch `as any` added in src/domain/risk-tier.ts',
      why: 'It weakens the type system and hides defects the spec cannot see.',
      fix: 'Give the value a precise type (or `unknown` + narrowing) instead of bypassing.',
    },
  ],
};

describe('decision card golden output', () => {
  it('renders the deterministic PASS card', async () => {
    await expect(renderDecisionCard(PASS_INPUT)).toMatchFileSnapshot('./snapshots/card-pass.snap.md');
  });
  it('renders the deterministic FAIL card', async () => {
    await expect(renderDecisionCard(FAIL_INPUT)).toMatchFileSnapshot('./snapshots/card-fail.snap.md');
  });
});
