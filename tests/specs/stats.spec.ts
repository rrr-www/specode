/**
 * `specode stats` aggregation (pure): spec-lock history signals and the
 * summaries of the `.specode/*.json` state files. The command wiring and a
 * real git history are covered in stats-cli.spec.ts.
 */

import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  LOCK_LOG_FORMAT,
  buildStatsReport,
  lockTotals,
  packBlobChunks,
  parseLockLog,
  parseLockVersion,
  summarizeLockHistory,
} from '../../src/domain/stats.js';
import type { LockCommit, LockVersion } from '../../src/domain/stats.js';
import {
  readStateAs,
  summarizeAudit,
  summarizeEvidence,
  summarizeLearn,
  summarizeMutation,
  summarizeRemediation,
} from '../../src/domain/stats-state.js';
import type { StateRead } from '../../src/domain/stats-state.js';
import type { SpecLockManifest } from '../../src/domain/spec-lock.js';
import type { RemediationState } from '../../src/domain/remediation.js';
import type { LearnReport } from '../../src/domain/learn.js';
import { EMPTY_COMMIT_SHA, parseCommitSha } from '../../src/domain/sha-discipline.js';

const sha = (n: number): string => n.toString(16).padStart(40, '0');

function manifest(tests: readonly (number | undefined)[], reason = 'r', lockedAt = '2026-01-01T00:00:00Z'): SpecLockManifest {
  const files: SpecLockManifest['files'] = {};
  tests.forEach((t, i) => {
    files[`tests/f${i}.spec.ts`] = { sha256: 'a'.repeat(64), lines: 10, ...(t !== undefined ? { testCount: t } : {}) };
  });
  return { version: 1, lockedAt, reason, files };
}

const ok = (m: SpecLockManifest): LockVersion => ({ kind: 'ok', manifest: m });

/** Commits newest first, as `git log` lists them. */
function commits(versions: readonly LockVersion[]): LockCommit[] {
  return versions
    .map((lock, i) => ({ sha: sha(i + 1), date: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00Z`, subject: `c${i}`, lock }))
    .reverse();
}

// ---------- parsing ----------

describe('parseLockLog', () => {
  it('asks git for sha, author date and subject separated by control bytes', () => {
    expect(LOCK_LOG_FORMAT).toBe('%x1e%H%x1f%aI%x1f%s');
  });

  it('parses records in order and keeps a subject that contains the separator', () => {
    const raw = ':100644 100644 aaa 999bbb M\t.specode.lock.json\n';
    const text = `\x1e${sha(2)}\x1f2026-02-02T10:00:00+09:00\x1fchore: relock\n\n${raw}\x1e${sha(1)}\x1f2026-01-01T00:00:00Z\x1fa\x1fb\n\n${raw}`;
    expect(parseLockLog(text)).toEqual([
      { sha: sha(2), date: '2026-02-02T10:00:00+09:00', subject: 'chore: relock', path: '.specode.lock.json', deleted: false, blobOid: '999bbb' },
      { sha: sha(1), date: '2026-01-01T00:00:00Z', subject: 'a\x1fb', path: '.specode.lock.json', deleted: false, blobOid: '999bbb' },
    ]);
  });

  it('drops records whose sha or date is malformed and accepts empty output', () => {
    expect(parseLockLog('')).toEqual([]);
    const raw = ':100644 100644 aaa 999bbb M\t.specode.lock.json\n';
    expect(parseLockLog(`\x1enot-a-sha\x1f2026\x1fx\n\n${raw}\x1e${sha(3)}\x1f\x1fx\n\n${raw}\x1e${sha(4)}\n\n${raw}`)).toEqual([]);
  });

  it('accepts SHA-256 object ids', () => {
    expect(parseLockLog(`\x1e${'b'.repeat(64)}\x1f2026-01-01T00:00:00Z\x1fs\n\n:100644 100644 aaa 999bbb M\t.specode.lock.json\n`)).toHaveLength(1);
  });
});

describe('parseLockVersion', () => {
  it('null content is a deleted lock, unparsable content is invalid', () => {
    expect(parseLockVersion(null)).toEqual({ kind: 'deleted' });
    expect(parseLockVersion('{')).toEqual({ kind: 'invalid' });
    expect(parseLockVersion('{"version":2,"lockedAt":"x","files":{}}')).toEqual({ kind: 'invalid' });
  });

  it('a valid manifest parses with the spec-lock schema (reason defaults to empty)', () => {
    const v = parseLockVersion('{"version":1,"lockedAt":"x","files":{}}');
    expect(v).toEqual({ kind: 'ok', manifest: { version: 1, lockedAt: 'x', reason: '', files: {} } });
  });
});

describe('lockTotals', () => {
  it('counts files and sums testCount (absent counts as 0)', () => {
    expect(lockTotals(manifest([3, undefined, 4]))).toEqual({ files: 3, tests: 7 });
    expect(lockTotals(manifest([]))).toEqual({ files: 0, tests: 0 });
  });
});

// ---------- lock history ----------

describe('summarizeLockHistory', () => {
  it('empty history: zero counts and no totals', () => {
    expect(summarizeLockHistory([])).toEqual({
      commits: 0,
      relocks: 0,
      emptyReasons: 0,
      unparsable: 0,
      deleted: 0,
      unavailable: 0,
      firstTests: null,
      lastTests: null,
      netTestGrowth: null,
      testDecreases: [],
      history: [],
    });
  });

  it('single lock: totals without deltas, net growth 0', () => {
    const s = summarizeLockHistory(commits([ok(manifest([2, 3], 'initial'))]));
    expect(s).toMatchObject({ commits: 1, relocks: 1, emptyReasons: 0, firstTests: 5, lastTests: 5, netTestGrowth: 0 });
    expect(s.history[0]).toEqual({
      sha: sha(1),
      date: '2026-01-01T00:00:00Z',
      subject: 'c0',
      status: 'ok',
      reason: 'initial',
      files: 2,
      tests: 5,
      filesDelta: null,
      testsDelta: null,
    });
  });

  it('flags every relock whose test total decreased', () => {
    const s = summarizeLockHistory(
      commits([ok(manifest([10])), ok(manifest([7, 0])), ok(manifest([9, 0])), ok(manifest([1]))]),
    );
    expect(s.history.map((h) => h.testsDelta)).toEqual([-8, 2, -3, null]);
    expect(s.history.map((h) => h.filesDelta)).toEqual([-1, 0, 1, null]);
    expect(s.testDecreases.map((h) => h.sha)).toEqual([sha(4), sha(2)]);
    expect(s).toMatchObject({ firstTests: 10, lastTests: 1, netTestGrowth: -9 });
  });

  it('counts empty and whitespace-only reasons', () => {
    const s = summarizeLockHistory(commits([ok(manifest([1], '')), ok(manifest([1], '  \n')), ok(manifest([1], 'why'))]));
    expect(s.emptyReasons).toBe(2);
    expect(s.relocks).toBe(3);
  });

  it('counts unparsable and deleted versions and diffs across them', () => {
    const s = summarizeLockHistory(
      commits([ok(manifest([4])), { kind: 'invalid' }, { kind: 'deleted' }, ok(manifest([2]))]),
    );
    expect(s).toMatchObject({ commits: 4, relocks: 2, unparsable: 1, deleted: 1, netTestGrowth: -2 });
    expect(s.history[1]).toMatchObject({ status: 'deleted', reason: null, files: null, tests: null, testsDelta: null });
    expect(s.history[2]).toMatchObject({ status: 'invalid', reason: null });
    expect(s.history[0]?.testsDelta).toBe(-2);
    expect(s.testDecreases).toHaveLength(1);
  });

  it('only unparsable versions: no totals', () => {
    const s = summarizeLockHistory(commits([{ kind: 'invalid' }]));
    expect(s).toMatchObject({ commits: 1, relocks: 0, unparsable: 1, firstTests: null, netTestGrowth: null });
  });

  it('is deterministic and does not mutate its input', () => {
    const input = commits([ok(manifest([1])), ok(manifest([3]))]);
    const copy = structuredClone(input);
    expect(summarizeLockHistory(input)).toEqual(summarizeLockHistory(input));
    expect(input).toEqual(copy);
  });
});

const versionArb: fc.Arbitrary<LockVersion> = fc.oneof(
  { weight: 4, arbitrary: fc.record({
    tests: fc.array(fc.option(fc.nat(50), { nil: undefined }), { maxLength: 5 }),
    reason: fc.constantFrom('', ' ', 'relock', 'more tests'),
  }).map(({ tests, reason }) => ok(manifest(tests, reason))) },
  { weight: 1, arbitrary: fc.constantFrom<LockVersion>({ kind: 'invalid' }, { kind: 'deleted' }) },
);

describe('summarizeLockHistory properties', () => {
  it('net growth == last - first == sum of test deltas', () => {
    fc.assert(
      fc.property(fc.array(versionArb, { maxLength: 12 }), (vs) => {
        const s = summarizeLockHistory(commits(vs));
        const deltas = s.history.map((h) => h.testsDelta ?? 0).reduce((a, b) => a + b, 0);
        if (s.relocks === 0) return s.netTestGrowth === null && s.firstTests === null && s.lastTests === null;
        return s.netTestGrowth === (s.lastTests ?? 0) - (s.firstTests ?? 0) && s.netTestGrowth === deltas;
      }),
    );
  });

  it('counts partition the commits and decreases are exactly the negative deltas', () => {
    fc.assert(
      fc.property(fc.array(versionArb, { maxLength: 12 }), (vs) => {
        const s = summarizeLockHistory(commits(vs));
        return (
          s.commits === vs.length &&
          s.relocks + s.unparsable + s.deleted === s.commits &&
          s.testDecreases.length === s.history.filter((h) => (h.testsDelta ?? 0) < 0).length &&
          s.history.map((h) => h.sha).join() === commits(vs).map((c) => c.sha).join()
        );
      }),
    );
  });

  it('relock counts are invariant to lockedAt, hashes, line counts, dates and subjects', () => {
    fc.assert(
      fc.property(fc.array(versionArb, { maxLength: 8 }), fc.string(), (vs, noise) => {
        const base = summarizeLockHistory(commits(vs));
        const noisy = commits(vs).map((c) => ({
          ...c,
          date: `${c.date}${noise}`,
          subject: noise,
          lock:
            c.lock.kind === 'ok'
              ? ok({
                  ...c.lock.manifest,
                  lockedAt: `x${noise}`,
                  files: Object.fromEntries(
                    Object.entries(c.lock.manifest.files).map(([k, v]) => [k, { ...v, sha256: 'b'.repeat(64), lines: 99 }]),
                  ),
                })
              : c.lock,
        }));
        const other = summarizeLockHistory(noisy);
        const pick = (x: typeof base) => [x.commits, x.relocks, x.emptyReasons, x.unparsable, x.deleted, x.netTestGrowth, x.testDecreases.length];
        expect(pick(other)).toEqual(pick(base));
      }),
    );
  });
});

// ---------- state summaries ----------

const REM: RemediationState = {
  version: 1,
  attempts: [
    { sha: sha(1), signature: 's1', outcome: 'applied', at: 't' },
    { sha: sha(2), signature: 's1', outcome: 'stuck', at: 't' },
    { sha: sha(3), signature: 's2', outcome: 'applied', at: 't' },
  ],
  halt: { sha: sha(3), signature: 's2', reason: 'budget_exhausted', at: 't' },
};

const LEARN: LearnReport = {
  version: 1,
  sha: sha(1),
  recordedAt: 't',
  scanned: 40,
  incidents: [
    { sha: sha(1), subject: 'Revert x', kind: 'revert', files: [] },
    { sha: sha(2), subject: 'hotfix y', kind: 'hotfix', files: [] },
    { sha: sha(3), subject: 'Revert z', kind: 'revert', files: [] },
  ],
  proposals: [{ kind: 'spec_gap', path: 'src/a.ts', incidentSha: sha(1), message: 'm', fix: 'f' }],
};

describe('readStateAs', () => {
  const parse = (t: string): number | null => (t === 'ok' ? 1 : null);
  it('maps unsafe, missing, invalid and parsed text', () => {
    expect(readStateAs(null, true, parse)).toEqual({ kind: 'unsafe' });
    expect(readStateAs(null, false, parse)).toEqual({ kind: 'missing' });
    expect(readStateAs('bad', false, parse)).toEqual({ kind: 'invalid' });
    expect(readStateAs('ok', false, parse)).toEqual({ kind: 'ok', value: 1 });
  });
});

describe('state summaries', () => {
  const absent: readonly StateRead<never>[] = [{ kind: 'missing' }, { kind: 'invalid' }, { kind: 'unsafe' }];
  const STATUS = { missing: 'none', invalid: 'invalid', unsafe: 'unsafe' } as const;

  it('non-ok states report their status with zero counts', () => {
    for (const s of absent) {
      const status = STATUS[s.kind as keyof typeof STATUS];
      expect(summarizeRemediation(s)).toEqual({
        status,
        attempts: 0,
        outcomes: { applied: 0, no_fix: 0, stuck: 0, rejected: 0, not_applied: 0 },
        halt: null,
      });
      expect(summarizeLearn(s)).toEqual({ status, scanned: 0, incidents: { revert: 0, hotfix: 0 }, proposals: { promote_tier2: 0, spec_gap: 0 } });
      expect(summarizeEvidence(s)).toEqual({ status, records: 0, passing: 0, failing: 0 });
      expect(summarizeMutation(s)).toEqual({ status, score: null, killed: 0, survived: 0 });
      expect(summarizeAudit(s)).toEqual({ status, findings: 0, errors: 0, source: null });
    }
  });

  it('remediation: attempts, outcome breakdown and the halt reason', () => {
    expect(summarizeRemediation({ kind: 'ok', value: REM })).toEqual({
      status: 'ok',
      attempts: 3,
      outcomes: { applied: 2, no_fix: 0, stuck: 1, rejected: 0, not_applied: 0 },
      halt: 'budget_exhausted',
    });
    expect(summarizeRemediation({ kind: 'ok', value: { version: 1, attempts: [] } }).halt).toBeNull();
  });

  it('learn: incidents and proposals by kind', () => {
    expect(summarizeLearn({ kind: 'ok', value: LEARN })).toEqual({
      status: 'ok',
      scanned: 40,
      incidents: { revert: 2, hotfix: 1 },
      proposals: { promote_tier2: 0, spec_gap: 1 },
    });
  });

  it('evidence, mutation and audit: counts only', () => {
    const rec = { version: 1 as const, kind: 'test', sha: parseCommitSha(sha(1)) ?? EMPTY_COMMIT_SHA, recordedAt: 't', command: ['npm'], durationMs: 1 };
    const ev = summarizeEvidence({
      kind: 'ok',
      value: { version: 1, records: [{ ...rec, exitCode: 0 }, { ...rec, exitCode: 1 }, { ...rec, exitCode: 0 }] },
    });
    expect(ev).toEqual({ status: 'ok', records: 3, passing: 2, failing: 1 });
    const mut = { version: 1 as const, sha: sha(1), recordedAt: 't', score: 0.75, killed: 3, survived: 1, timeouts: 0, survivors: [] };
    expect(summarizeMutation({ kind: 'ok', value: mut })).toEqual({ status: 'ok', score: 0.75, killed: 3, survived: 1 });
    const finding = { file: 'a.ts', message: 'm', suggestion: '' };
    const audit = summarizeAudit({
      kind: 'ok',
      value: { version: 1, sha: sha(1), source: 'llm', findings: [{ ...finding, severity: 'error' }, { ...finding, severity: 'warn' }] },
    });
    expect(audit).toEqual({ status: 'ok', findings: 2, errors: 1, source: 'llm' });
  });
});

describe('buildStatsReport', () => {
  const none = { kind: 'missing' } as const;
  const state = { remediation: none, learn: none, evidence: none, mutation: none, audit: none };

  it('marks the window truncated when the adapter reports history past the window', () => {
    const full = buildStatsReport({ commits: commits([ok(manifest([1])), ok(manifest([2]))]), since: null, max: 2, state, truncated: true });
    expect(full.lock.window).toEqual({ since: null, max: 2, truncated: true });
    const part = buildStatsReport({ commits: commits([ok(manifest([1]))]), since: '2 weeks ago', max: 2, state, truncated: false });
    expect(part.lock.window).toEqual({ since: '2 weeks ago', max: 2, truncated: false });
    expect(part.lock.relocks).toBe(1);
    expect(part.remediation.status).toBe('none');
    expect(part.learn.status).toBe('none');
    expect(part.evidence.status).toBe('none');
    expect(part.mutation.status).toBe('none');
    expect(part.audit.status).toBe('none');
  });
});

describe('parseLockLog: --raw blob entries', () => {
  const rec = (sha: string, raw: string) => `\x1e${sha}\x1f2026-01-02T03:04:05Z\x1fsubject line\n\n${raw}`;
  it('keeps the post-image blob oid for a modified lock', () => {
    const [e] = parseLockLog(rec('a'.repeat(40), ':100644 100644 111aaa 222bbb M\t.specode.lock.json\n'));
    expect(e).toMatchObject({ sha: 'a'.repeat(40), deleted: false, blobOid: '222bbb' });
  });
  it('marks the commit deleted when the raw entry removes the lock', () => {
    const [e] = parseLockLog(rec('b'.repeat(40), ':100644 000000 333ccc 000000 D\t.specode.lock.json\n'));
    expect(e).toMatchObject({ deleted: true, blobOid: null });
  });
  it('drops a record without a raw entry (malformed output)', () => {
    expect(parseLockLog(`\x1e${'c'.repeat(40)}\x1f2026-01-02T03:04:05Z\x1fmeta only\n`)).toEqual([]);
  });
});

describe('parseLockLog: dual-path records (codespec → specode migration)', () => {
  const rec = (sha: string, raw: string) => `\x1e${sha}\x1f2026-01-02T03:04:05Z\x1fsubject line\n\n${raw}`;
  const BOTH = ['.specode.lock.json', '.codespec.lock.json'] as const;

  it('reads every raw row and prefers the current path over a deleted legacy one', () => {
    const [e] = parseLockLog(
      rec('a'.repeat(40), ':100644 000000 111aaa 000000 D\t.codespec.lock.json\n:000000 100644 000000 222bbb A\t.specode.lock.json\n'),
      BOTH,
    );
    expect(e).toMatchObject({ path: '.specode.lock.json', deleted: false, blobOid: '222bbb' });
  });

  it('takes the post-image path of a rename row', () => {
    const [e] = parseLockLog(
      rec('b'.repeat(40), ':100644 100644 111aaa 222bbb R099\t.codespec.lock.json\t.specode.lock.json\n'),
      BOTH,
    );
    expect(e).toMatchObject({ path: '.specode.lock.json', deleted: false, blobOid: '222bbb' });
  });

  it('prefers the restored legacy lock over the removed current one (migration revert)', () => {
    const [e] = parseLockLog(
      rec('a'.repeat(40), ':100644 000000 111aaa 000000 D\t.specode.lock.json\n:000000 100644 000000 222bbb A\t.codespec.lock.json\n'),
      BOTH,
    );
    expect(e).toMatchObject({ path: '.codespec.lock.json', deleted: false, blobOid: '222bbb' });
  });

  it('counts a deletion only when no lock survives the commit', () => {
    const [e] = parseLockLog(
      rec('b'.repeat(40), ':100644 000000 111aaa 000000 D\t.specode.lock.json\n:100644 000000 222bbb 000000 D\t.codespec.lock.json\n'),
      BOTH,
    );
    expect(e).toMatchObject({ path: '.specode.lock.json', deleted: true });
  });

  it('falls back to the legacy path when the commit touched only it', () => {
    const [e] = parseLockLog(rec('c'.repeat(40), ':100644 100644 111aaa 222bbb M\t.codespec.lock.json\n'), BOTH);
    expect(e).toMatchObject({ path: '.codespec.lock.json', blobOid: '222bbb' });
  });

  it('drops a commit that removes only the legacy remnant once the current path existed', () => {
    // newest first: the removal is a cleanup AFTER the current lock already existed.
    const text =
      rec('d'.repeat(40), ':100644 000000 333ccc 000000 D\t.codespec.lock.json\n') +
      rec('e'.repeat(40), ':000000 100644 000000 111aaa A\t.specode.lock.json\n');
    expect(parseLockLog(text, BOTH).map((e2) => e2.sha)).toEqual(['e'.repeat(40)]);
  });

  it('keeps a legacy-path deletion that predates the current path', () => {
    // newest first: the current lock was added only AFTER the legacy one was deleted.
    const text =
      rec('a'.repeat(40), ':000000 100644 000000 111aaa A\t.specode.lock.json\n') +
      rec('b'.repeat(40), ':100644 000000 222bbb 000000 D\t.codespec.lock.json\n');
    const entries = parseLockLog(text, BOTH);
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ path: '.codespec.lock.json', deleted: true });
  });

  it('keeps a legacy-path deletion when the current path never had history', () => {
    const entries = parseLockLog(rec('f'.repeat(40), ':100644 000000 333ccc 000000 D\t.codespec.lock.json\n'), BOTH);
    expect(entries.map((e2) => [e2.path, e2.deleted])).toEqual([['.codespec.lock.json', true]]);
  });
});

describe('packBlobChunks', () => {
  it('packs sequentially without exceeding the cap and isolates oversize blobs', () => {
    expect(packBlobChunks([10, 40, 30, 5, 60], 64)).toEqual([[0, 1], [2, 3], [4]]);
    expect(packBlobChunks([70, 1], 64)).toEqual([[0], [1]]);
    expect(packBlobChunks([], 64)).toEqual([]);
  });
});

describe('summarizeLockHistory: unavailable versions', () => {
  const commit = (sha: string, lock: LockVersion): LockCommit => ({ sha, date: '2026-01-01T00:00:00Z', subject: 's', lock });
  it('counts unavailable blobs separately from deleted and unparsable ones', () => {
    const s = summarizeLockHistory([
      commit('a'.repeat(40), { kind: 'unavailable' }),
      commit('b'.repeat(40), { kind: 'deleted' }),
      commit('c'.repeat(40), { kind: 'invalid' }),
    ]);
    expect(s.commits).toBe(3);
    expect(s.unavailable).toBe(1);
    expect(s.deleted).toBe(1);
    expect(s.unparsable).toBe(1);
    expect(s.relocks).toBe(0);
  });
});
