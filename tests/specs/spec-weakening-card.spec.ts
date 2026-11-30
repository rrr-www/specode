/**
 * Spec weakening on the Decision Card and in `check` output: a section and a
 * machine-table row whenever a spec file changed (absent report → the card
 * is unchanged), English and Japanese wording with the same structure,
 * untrusted paths and details escaped, the list capped by the render
 * budget. Advisory only: the verdict never changes.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { MAX_CARD_CHARS, cardVerdict, renderDecisionCard } from '../../src/domain/decision-card.js';
import type { DecisionCardInput } from '../../src/domain/decision-card.js';
import { cardText } from '../../src/domain/decision-card-text.js';
import type { SpecWeakeningReport, WeakeningFinding } from '../../src/domain/spec-weakening.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { weakeningNotice } from '../../src/cli/views-weakening.js';
import { checkReportSchema, specWeakeningJsonSchema } from '../../src/cli/json-schema.js';

const SHA = 'c'.repeat(40) as CommitSha;

function input(overrides: Partial<DecisionCardInput> = {}): DecisionCardInput {
  return {
    headSha: SHA,
    certifiedSha: SHA,
    mode: 'enforce',
    risk: { tier: 'tier1', files: [] },
    specLock: { violations: [], addedSpecFiles: [], acknowledged: true },
    escapeHatchViolations: [],
    boundaryViolations: [],
    mutationReport: null,
    evidenceRecords: [],
    evidenceViolations: [],
    sha: { status: 'verified', violations: [] },
    changedFiles: [],
    changedSpecFiles: [toPosixPath('tests/a.spec.ts')],
    addedTestNames: [],
    llmSpec: null,
    durationMs: 5,
    ...overrides,
  };
}

const finding = (line: number, kind: WeakeningFinding['kind'], detail: string, file = 'tests/a.spec.ts'): WeakeningFinding => ({
  file: toPosixPath(file),
  line,
  kind,
  detail,
});

const REPORT: SpecWeakeningReport = {
  findings: [
    finding(3, 'matcher_weakened', 'toEqual → toBeDefined'),
    finding(7, 'expected_value_changed', '4 → 5'),
    finding(9, 'assertions_removed', '-3 / +1'),
  ],
  files: [{ file: toPosixPath('tests/a.spec.ts'), assertionsRemoved: 3, assertionsAdded: 1 }],
};

describe('decision card: spec weakening section', () => {
  it('renders nothing new when the report is absent or null', () => {
    const plain = renderDecisionCard(input());
    expect(renderDecisionCard(input({ specWeakening: null }))).toBe(plain);
    expect(plain).not.toContain('Spec Weakening');
    expect(plain).not.toContain('| Spec weakening |');
  });

  it('lists each signal with its location, kind and detail, plus a machine row', () => {
    const md = renderDecisionCard(input({ specWeakening: REPORT }));
    expect(md).toContain('### 🔬 Spec Weakening Signals');
    expect(md).toContain('- `tests/a.spec.ts:3` — **Weaker matcher**: `toEqual → toBeDefined`');
    expect(md).toContain('- `tests/a.spec.ts:7` — **Expected value changed**: `4 → 5`');
    expect(md).toContain('- `tests/a.spec.ts:9` — **Assertions removed**: `-3 / +1`');
    expect(md).toContain('| Spec weakening | 3 signal(s) (advisory) |');
    expect(md.indexOf('Spec Weakening Signals')).toBeLessThan(md.indexOf('Requires Human Review'));
  });

  it('says so when a spec file changed without signals, and flags partial scans', () => {
    const md = renderDecisionCard(
      input({ specWeakening: { findings: [], files: [{ file: toPosixPath('tests/a.spec.ts'), assertionsRemoved: 0, assertionsAdded: 0, partial: true }] } }),
    );
    expect(md).toContain('_No weakening signals in the changed spec files._');
    expect(md).toContain('not fully available for 1 file(s)');
    expect(md).toContain('| Spec weakening | no signals |');
  });

  it('never changes the verdict (advisory)', () => {
    expect(cardVerdict(input({ specWeakening: REPORT }))).toBe(cardVerdict(input()));
    expect(renderDecisionCard(input({ specWeakening: REPORT }))).toContain('PASS');
  });

  it('escapes untrusted paths and details', () => {
    const hostile = finding(1, 'expected_value_changed', "'`</details>@team' → '<img src=x>'", 'tests/`x`.spec.ts');
    const md = renderDecisionCard(input({ specWeakening: { findings: [hostile], files: [] } }));
    const section = md.slice(md.indexOf('### 🔬'), md.indexOf('### ⚠️'));
    // Inside a code span HTML and mentions are inert; nothing may leak outside one.
    const outsideCode = section.replace(/``[^\n]*?``|`[^`\n]*`/g, '');
    expect(outsideCode).not.toMatch(/<|@team/);
  });

  it('truncates a long list with a "more" line and stays below the size cap', () => {
    const many = Array.from({ length: 5000 }, (_, i) => finding(i + 1, 'expected_value_changed', `${'9'.repeat(55)} → ${i}`));
    const md = renderDecisionCard(input({ specWeakening: { findings: many, files: [] } }));
    expect(md.length).toBeLessThanOrEqual(MAX_CARD_CHARS);
    expect(md).toMatch(/more signal\(s\)/);
  });
});

describe('decision card: Japanese parity', () => {
  it('renders the same structure in Japanese, with codes and locations unchanged', () => {
    const en = renderDecisionCard(input({ specWeakening: REPORT }));
    const ja = renderDecisionCard(input({ specWeakening: REPORT, locale: 'ja' }));
    expect(ja).toContain('### 🔬 仕様の弱体化のシグナル');
    expect(ja).toContain('- `tests/a.spec.ts:3` — **マッチャーの弱体化**: `toEqual → toBeDefined`');
    expect(ja).toContain('**期待値の変更**');
    expect(ja).toContain('**アサーションの削除**: `-3 / +1`');
    expect(ja).toContain('| 仕様の弱体化 | シグナル 3 件（参考） |');
    expect(ja).not.toMatch(/Spec Weakening|Weaker matcher|Expected value changed|Assertions removed/);
    const section = (md: string): number => md.slice(md.indexOf('### 🔬'), md.indexOf('### ⚠️')).split('\n').length;
    expect(section(ja)).toBe(section(en));
  });

  it('every wording key has a non-empty Japanese text that differs from English', () => {
    const en = cardText('en').weakening;
    const ja = cardText('ja').weakening;
    for (const k of ['heading', 'intro', 'none', 'row'] as const) {
      expect(ja[k]).not.toBe('');
      expect(ja[k]).not.toBe(en[k]);
    }
    for (const k of Object.keys(en.kind) as (keyof typeof en.kind)[]) expect(ja.kind[k]).not.toBe(en.kind[k]);
    expect(ja.partial(2)).toContain('2');
    expect(ja.rowValue(0)).not.toBe(en.rowValue(0));
    expect(cardText('ja').more(4, 'signals')).toContain('4 件のシグナル');
  });
});

describe('check output: spec weakening notice', () => {
  it('prints nothing without signals', () => {
    expect(weakeningNotice(null, false, 'en')).toBe('');
    expect(weakeningNotice(undefined, false, 'en')).toBe('');
    expect(weakeningNotice({ findings: [], files: [] }, false, 'en')).toBe('');
  });

  it('lists the signals in English and Japanese, stripping control bytes', () => {
    const report: SpecWeakeningReport = { findings: [finding(3, 'matcher_weakened', 'toEqual → toBe\x1b[31mDefined')], files: [] };
    const en = weakeningNotice(report, false, 'en');
    expect(en).toContain('spec weakening (advisory, not a violation) — 1 signal(s)');
    expect(en).toContain('tests/a.spec.ts:3  Weaker matcher: toEqual → toBe[31mDefined');
    expect(en).not.toContain('\x1b');
    const ja = weakeningNotice(report, false, 'ja');
    expect(ja).toContain('仕様の弱体化のシグナル（参考情報で、違反ではありません）');
    expect(ja).toContain('マッチャーの弱体化: toEqual');
  });

  it('caps the listed signals', () => {
    const many = Array.from({ length: 25 }, (_, i) => finding(i + 1, 'assertions_removed', '-1 / +0'));
    const out = weakeningNotice({ findings: many, files: [] }, true, 'en');
    expect(out).toContain('… and 5 more');
    expect(weakeningNotice({ findings: many, files: [] }, false, 'ja')).toContain('…ほか 5 件');
  });
});

describe('check --json: the specWeakening field is part of the stable report', () => {
  const base = {
    version: 1 as const,
    command: 'check' as const,
    ok: true,
    violations: [],
    mode: 'enforce' as const,
    riskTier: 'tier1',
    stats: { filesChanged: 1, specFilesLocked: 1, specLockViolations: 0, escapeHatches: 0, boundaryViolations: 0, evidenceViolations: 0, durationMs: 1 },
    specWeakening: { findings: [], files: [] },
  };

  it('is required: a document without it is no longer a valid check report', () => {
    // Consumers branch on content, never on key presence — the key is always emitted.
    const { specWeakening: _dropped, ...without } = base;
    expect(checkReportSchema.safeParse(base).success).toBe(true);
    expect(checkReportSchema.safeParse(without).success).toBe(false);
  });

  it('accepts a report and rejects unknown kinds or extra keys (PBT)', () => {
    const kind = fc.constantFrom('assertions_removed', 'matcher_weakened', 'expected_value_changed');
    fc.assert(
      fc.property(fc.array(fc.record({ file: fc.string(), line: fc.nat(), kind, detail: fc.string() }), { maxLength: 5 }), (findings) => {
        expect(checkReportSchema.safeParse({ ...base, specWeakening: { findings, files: [] } }).success).toBe(true);
      }),
    );
    expect(specWeakeningJsonSchema.safeParse({ findings: [{ file: 'a', line: 1, kind: 'other', detail: '' }], files: [] }).success).toBe(false);
    expect(specWeakeningJsonSchema.safeParse({ findings: [], files: [], extra: 1 }).success).toBe(false);
  });
});
