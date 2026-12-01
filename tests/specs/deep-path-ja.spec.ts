import { describe, expect, it } from 'vitest';
import { auditView, evidenceView, mutateView, remediateView } from '../../src/cli/views-deep.js';
import { gcView, learnView, resolveThreadsView } from '../../src/cli/views-maint.js';
import { toPosixPath } from '../../src/domain/types.js';
import { parseCommitSha } from '../../src/domain/sha-discipline.js';
import type { MutationReport } from '../../src/domain/mutation.js';
import type { EvidenceRecord } from '../../src/domain/evidence.js';
import type { GcFinding } from '../../src/domain/gc.js';

const sha = parseCommitSha('a'.repeat(40));
if (sha === null) throw new Error('test sha must parse');

const survivor = {
  file: toPosixPath('src/calc.ts'),
  line: 3,
  kind: 'comparison' as const,
  original: '>',
  replacement: '>=',
  hint: 'Add a test for the boundary value.',
};

function mutationReport(over: Partial<MutationReport> = {}): MutationReport {
  return {
    total: 2,
    killed: 1,
    survived: 1,
    timeouts: 0,
    skipped: 0,
    invalid: 0,
    scored: 2,
    score: 50,
    passed: false,
    survivors: [survivor],
    ...over,
  };
}

const evidenceRecord: EvidenceRecord = {
  version: 1,
  kind: 'tests',
  sha,
  recordedAt: '2026-01-01T00:00:00.000Z',
  command: ['npm', 'test'],
  exitCode: 0,
  durationMs: 123,
};

describe('deep-path Japanese text output', () => {
  it('mutate renders the score, the locked-spec scope, and spec-gap questions in Japanese', () => {
    const out = mutateView(false).text(
      {
        report: mutationReport(),
        mutantsPlanned: 2,
        testCommandConfigured: true,
        judge: 'spec',
        specScope: 'locked-files',
        exitCode: 1,
      },
      false,
      'ja',
    ).stdout ?? '';
    expect(out).toContain('ミューテーションスコア');
    expect(out).toContain('ロック済み仕様');
    expect(out).toContain('しきい値');
    expect(out).toContain('仕様の隙間');
    expect(out).toContain('境界の値そのもの');
    expect(out).toContain('直し方');
    expect(out).toContain('仕様テストを追加');
    expect(out).not.toContain('mutation score');
    expect(out).not.toContain('Add a spec test');
    expect(out).not.toContain('Spec gap:');
    expect(out).not.toContain('Fix:');
  });

  it('mutate dry-run explains a missing judge command in Japanese', () => {
    const out = mutateView(true).text(
      { report: mutationReport({ survivors: [] }), mutantsPlanned: 2, testCommandConfigured: false, judge: 'suite', exitCode: 0 },
      false,
      'ja',
    ).stdout ?? '';
    expect(out).toContain('ドライラン');
    expect(out).toContain('mutation.testCommand');
    expect(out).not.toContain('would run');
  });

  it('evidence renders recording and empty states in Japanese', () => {
    const recorded = evidenceView.text({ exitCode: 0, records: [], violations: [], recorded: evidenceRecord }, false, 'ja').stdout ?? '';
    expect(recorded).toContain('証跡');
    expect(recorded).toContain('終了コード 0');
    expect(recorded).not.toContain('exit 0');
    const empty = evidenceView.text({ exitCode: 0, records: [], violations: [] }, false, 'ja').stdout ?? '';
    expect(empty).toContain('証跡');
    expect(empty).toContain('specode evidence');
    expect(empty).not.toContain('no evidence recorded');
    const listed = evidenceView.text({ exitCode: 0, records: [evidenceRecord], violations: [] }, false, 'ja').stdout ?? '';
    expect(listed).toContain('終了コード 0');
    expect(listed).toContain('npm test');
    expect(listed).not.toContain('exit 0');
  });

  it('audit, resolve-threads, learn and gc render their command summaries in Japanese', () => {
    const audit = auditView.text({ findings: [], source: 'deterministic', exitCode: 0, reportPath: '.specode/audit.json', omitted: 0, droppedLlm: 0 }, false, 'ja').stdout ?? '';
    expect(audit).toContain('監査');
    expect(audit).toContain('指摘 0 件');
    expect(audit).not.toContain('finding(s)');

    const threads = resolveThreadsView.text({ resolved: ['a'], skipped: 2, complete: false, exitCode: 0 }, false, 'ja').stdout ?? '';
    expect(threads).toContain('スレッド');
    expect(threads).toContain('途中まで');
    expect(threads).not.toContain('outdated bot thread');

    const proposal = {
      kind: 'promote_tier2' as const,
      path: toPosixPath('src/a.ts'),
      glob: 'src/**',
      incidentSha: 'a'.repeat(40),
      message: 'Incident aaaaaaaa touched src/a.ts, which no tier2 or boundary rule covers',
      fix: 'Add "src/**" to riskTiers.tier2 in specode.yaml.',
    };
    const learn = learnView.text(
      { exitCode: 0, incidents: [], proposals: [proposal], scanned: 3, reportPath: '.specode/learn.json', issues: { opened: 1, alreadyFiled: 2, deferred: 3 } },
      false,
      'ja',
    ).stdout ?? '';
    expect(learn).toContain('再発防止');
    expect(learn).toContain('コミット 3 件');
    expect(learn).toContain('issue');
    expect(learn).toContain('インシデント');
    expect(learn).toContain('riskTiers.tier2 に');
    expect(learn).not.toContain('commit(s) scanned');
    expect(learn).not.toContain('which no tier2');

    const finding: GcFinding = {
      code: 'GC_ENTROPY',
      kind: 'dead_glob',
      subject: 'src/old/**',
      message: 'dead glob',
      why: 'why',
      fix: 'fix',
    };
    const gc = gcView.text({ exitCode: 0, findings: [finding] }, false, 'ja').stdout ?? '';
    expect(gc).toContain('掃除');
    expect(gc).toContain('1 件');
    expect(gc).toContain('mode=observe');
    const clean = gcView.text({ exitCode: 0, findings: [] }, false, 'ja').stdout ?? '';
    expect(clean).toContain('掃除');
    expect(clean).not.toContain('no entropy found');
  });

  it('remediate renders clean, open and LLM fallback states in Japanese', () => {
    const clean = remediateView.text({ status: 'clean', exitCode: 0, attempts: [], violations: [], editsApplied: 2 }, false, 'ja').stdout ?? '';
    expect(clean).toContain('自動修復');
    expect(clean).toContain('編集 2 件');
    expect(clean).not.toContain('edit(s)');

    const open = remediateView.text(
      { status: 'open', exitCode: 1, attempts: [], violations: [], editsApplied: 1, llmFallbackReason: 'missing_api_key' },
      false,
      'ja',
    ).stderr ?? '';
    expect(open).toContain('自動修復');
    expect(open).toContain('未解決');
    expect(open).toContain('LLM');
    expect(open).toContain('呼び出していません');
    expect(open).toContain('SPECODE_LLM_API_KEY');
    expect(open).not.toContain('no attempt consumed');
  });
});
