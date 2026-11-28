/**
 * `specode stats` end to end on a real temp git repository: lock versions
 * read from history (first-parent), state files read safely, the stable
 * `--json` document, coded flag / git failures, and English + Japanese text.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdStats } from '../../src/cli/commands/stats.js';
import type { StatsResult } from '../../src/cli/commands/stats.js';
import { STATS_TEXT_ROWS, renderStatsText, statsView } from '../../src/cli/views-stats.js';
import { statsReportSchema } from '../../src/cli/json-schema-stats.js';
import { parseBatchCheck, splitCatFileBatch } from '../../src/adapters/git-lock-history.js';
import { formatFailure } from '../../src/cli/errors.js';
import { usageText } from '../../src/cli/usage-ja.js';
import { COMMANDS, parseCli, USAGE } from '../../src/cli/args.js';

const JA = /[぀-ヿ一-龯]/;

function lock(tests: readonly number[], reason: string): string {
  const files: Record<string, { sha256: string; lines: number; testCount: number }> = {};
  tests.forEach((t, i) => (files[`tests/f${i}.spec.ts`] = { sha256: 'a'.repeat(64), lines: 5, testCount: t }));
  return `${JSON.stringify({ version: 1, lockedAt: '2026-01-01T00:00:00Z', reason, files }, null, 2)}\n`;
}

function gitIn(dir: string) {
  // Pinned dates: `--since` assertions must not depend on the clock.
  const env = { ...process.env, GIT_AUTHOR_DATE: '2001-02-03T04:05:06Z', GIT_COMMITTER_DATE: '2001-02-03T04:05:06Z' };
  return (...args: string[]) => execFileSync('git', args, { cwd: dir, shell: false, encoding: 'utf8', env });
}

function initRepo(prefix: string): { dir: string; git: ReturnType<typeof gitIn> } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const git = gitIn(dir);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t.dev');
  git('config', 'user.name', 't');
  git('config', 'commit.gpgsign', 'false');
  return { dir, git };
}

async function stats(options: Record<string, string | boolean | undefined>): Promise<StatsResult> {
  const out = await cmdStats(options);
  if (out.result === undefined) throw new Error(`stats failed: ${out.error ?? ''}`);
  return out.result;
}

describe('cmdStats on a repository with lock history', () => {
  let dir: string;

  beforeAll(() => {
    const r = initRepo('specode-stats-');
    dir = r.dir;
    const commitLock = (content: string | null, msg: string) => {
      if (content === null) unlinkSync(join(dir, '.specode.lock.json'));
      else writeFileSync(join(dir, '.specode.lock.json'), content);
      r.git('add', '-A');
      r.git('commit', '-qm', msg);
    };
    writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
    commitLock(lock([3], 'initial'), 'chore: first lock');
    commitLock(lock([3, 2], 'more tests'), 'test: add f1');
    writeFileSync(join(dir, 'README.md'), 'x\n');
    r.git('add', '-A');
    r.git('commit', '-qm', 'docs: unrelated');
    commitLock(lock([1], ''), 'test: drop tests silently');
    commitLock('{ not json', 'chore: broken lock');
    commitLock(null, 'chore: delete lock');
    commitLock(lock([1, 4], 'restore'), 'chore: restore lock');
    // A merged side branch: its own lock commits must not be compared with mainline ones.
    r.git('checkout', '-qb', 'side');
    commitLock(lock([0], 'side'), 'test: side lock');
    r.git('checkout', '-q', 'main');
    r.git('merge', '-q', '--no-ff', '-X', 'theirs', '-m', 'merge side', 'side');
    mkdirSync(join(dir, '.specode'));
    writeFileSync(
      join(dir, '.specode', 'remediate.json'),
      JSON.stringify({ version: 1, attempts: [{ sha: 'a'.repeat(40), signature: 's', outcome: 'stuck', at: 't' }] }),
    );
    writeFileSync(join(dir, '.specode', 'evidence.json'), '{ broken');
    writeFileSync(join(dir, 'elsewhere.json'), '{}');
    symlinkSync(join(dir, 'elsewhere.json'), join(dir, '.specode', 'learn.json'));
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('summarizes the first-parent lock history and the state files as stable JSON', async () => {
    const r = await stats({ cwd: dir });
    expect(r.exitCode).toBe(0);
    const doc = statsReportSchema.parse(JSON.parse(statsView.json(r)));
    expect(doc.lock).toMatchObject({
      path: '.specode.lock.json',
      window: { since: null, max: 200, truncated: false },
      commits: 7,
      relocks: 5,
      emptyReasons: 1,
      unparsable: 1,
      deleted: 1,
      firstTests: 3,
      lastTests: 0,
      netTestGrowth: -3,
    });
    expect(doc.lock.history.map((h) => h.subject)).toEqual([
      'merge side',
      'chore: restore lock',
      'chore: delete lock',
      'chore: broken lock',
      'test: drop tests silently',
      'test: add f1',
      'chore: first lock',
    ]);
    expect(doc.lock.history.map((h) => h.testsDelta)).toEqual([-5, 4, null, null, -4, 2, null]);
    expect(doc.lock.testDecreases.map((h) => h.subject)).toEqual(['merge side', 'test: drop tests silently']);
    expect(doc.lock.history[0]?.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(doc.lock.history[0]?.date).toBe('2001-02-03T04:05:06Z');
    expect(doc.remediation).toMatchObject({ status: 'ok', attempts: 1, outcomes: { stuck: 1 } });
    expect(doc.learn.status).toBe('unsafe');
    expect(doc.evidence.status).toBe('invalid');
    expect(doc.mutation.status).toBe('none');
    expect(doc.warnings).toEqual([expect.objectContaining({ code: 'STATE_FILE_UNSAFE', message: expect.stringContaining('.specode/learn.json') })]);
  });

  it('is deterministic across runs', async () => {
    expect(statsView.json(await stats({ cwd: dir }))).toBe(statsView.json(await stats({ cwd: dir })));
  });

  it('--max caps the window and marks it truncated; --since is passed to git', async () => {
    const r = await stats({ cwd: dir, max: '2' });
    expect(r.report.lock.commits).toBe(2);
    expect(r.report.lock.window).toEqual({ since: null, max: 2, truncated: true });
    const future = await stats({ cwd: dir, since: '2002-01-01' });
    expect(future.report.lock.commits).toBe(0);
    expect(future.report.lock.window.since).toBe('2002-01-01');
    const hostile = await stats({ cwd: dir, since: '--output=/tmp/x' });
    expect(hostile.report.lock.window.since).toBe('--output=/tmp/x');
  });

  it('English text flags decreases, empty reasons and the unsafe state file', async () => {
    const out = statsView.text(await stats({ cwd: dir }), false, 'en');
    expect(out.stdout).toContain('7 commits, newest first');
    expect(out.stdout).toContain('relocks 5 · empty reason 1 · test total decreased 2 · unparsable 1 · deleted 1');
    expect(out.stdout).toContain('live tests 3 → 0 (net -3)');
    expect(out.stdout).toContain('test total decreased — review these relocks:');
    expect(out.stdout).toContain('reason: (empty)');
    expect(out.stdout).toContain('lock does not parse');
    expect(out.stdout).toContain('remediation (.specode/remediate.json): 1 attempt (stuck 1)');
    expect(out.stdout).toContain('learn (.specode/learn.json): not read (unsafe file');
    expect(out.stdout).toContain('evidence (.specode/evidence.json): invalid file (ignored)');
    expect(out.stderr).toContain('warning: STATE_FILE_UNSAFE: .specode/learn.json');
    expect(out.stdout).not.toMatch(JA);
  });

  it('Japanese text keeps command, file and code names', async () => {
    const out = statsView.text(await stats({ cwd: dir }), false, 'ja');
    expect(out.stdout).toContain('specode stats — 仕様ロックの履歴（.specode.lock.json、7 件のコミット、新しい順）');
    expect(out.stdout).toContain('ロック更新 5 回 · 理由なし 1 回 · テスト数の減少 2 回 · 読めない版 1 · 削除 1');
    expect(out.stdout).toContain('テスト数 3 → 0（増減 -3）');
    expect(out.stdout).toContain('テスト数が減ったロック更新');
    expect(out.stdout).toContain('自動修復（.specode/remediate.json）: 試行 1 回 (stuck 1)');
    expect(out.stdout).toContain('再発防止（.specode/learn.json）: 読み込んでいません');
    expect(out.stdout).not.toMatch(/relocks|empty reason|review these/);
  });
});

describe('cmdStats edge cases', () => {
  it('a repository whose lock never changed, with a specode root below the top', async () => {
    const { dir, git } = initRepo('specode-stats-sub-');
    try {
      mkdirSync(join(dir, 'pkg'));
      writeFileSync(join(dir, 'pkg', 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      expect((await stats({ cwd: join(dir, 'pkg') })).report.lock.commits).toBe(0); // unborn HEAD
      writeFileSync(join(dir, 'pkg', '.specode.lock.json'), lock([2], 'pkg'));
      writeFileSync(join(dir, '.specode.lock.json'), lock([9, 9], 'top'));
      git('add', '-A');
      git('commit', '-qm', 'both locks');
      const r = await stats({ cwd: join(dir, 'pkg') });
      expect(r.report.lock).toMatchObject({ commits: 1, relocks: 1, lastTests: 2 });
      const text = statsView.text(r, false, 'en').stdout ?? '';
      expect(text).toContain('remediation (.specode/remediate.json): none');
      const empty = renderStatsText({ ...r, report: { ...r.report, lock: { ...r.report.lock, commits: 0, history: [] } } }, false, 'ja');
      expect(empty.stdout).toContain('まだありません');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('counts the root commit even when log.showRoot is false', async () => {
    const { dir, git } = initRepo('specode-stats-noroot-');
    try {
      git('config', 'log.showRoot', 'false');
      writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      writeFileSync(join(dir, '.specode.lock.json'), lock([2], 'first'));
      git('add', '-A');
      git('commit', '-qm', 'chore: root lock');
      const r = await stats({ cwd: dir });
      expect(r.report.lock).toMatchObject({ commits: 1, relocks: 1, firstTests: 2 });
      expect(r.report.lock.history.map((h) => h.subject)).toEqual(['chore: root lock']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a codespec→specode migration commit counts the new lock, not a deletion', async () => {
    const { dir, git } = initRepo('specode-stats-mig-');
    try {
      git('config', 'diff.renames', 'false'); // delete+add rows, as without rename detection
      writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      writeFileSync(join(dir, '.codespec.lock.json'), lock([6, 6], 'legacy'));
      git('add', '-A');
      git('commit', '-qm', 'chore: legacy lock');
      unlinkSync(join(dir, '.codespec.lock.json'));
      writeFileSync(join(dir, '.specode.lock.json'), lock([3, 3, 3], 'specode'));
      git('add', '-A');
      git('commit', '-qm', 'chore: rename lock');
      const r = await stats({ cwd: dir });
      expect(r.report.lock).toMatchObject({ commits: 2, relocks: 2, deleted: 0, firstTests: 12, lastTests: 9, netTestGrowth: -3 });
      expect(r.report.lock.history.map((h) => [h.subject, h.testsDelta])).toEqual([['chore: rename lock', -3], ['chore: legacy lock', null]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a revert of the lock rename restores the legacy lock instead of a deletion', async () => {
    const { dir, git } = initRepo('specode-stats-rev-');
    try {
      git('config', 'diff.renames', 'false');
      writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      writeFileSync(join(dir, '.codespec.lock.json'), lock([5], 'legacy'));
      git('add', '-A');
      git('commit', '-qm', 'chore: legacy lock');
      unlinkSync(join(dir, '.codespec.lock.json'));
      writeFileSync(join(dir, '.specode.lock.json'), lock([7], 'specode'));
      git('add', '-A');
      git('commit', '-qm', 'chore: rename lock');
      git('revert', '--no-edit', 'HEAD');
      const r = await stats({ cwd: dir });
      // The revert leaves .codespec.lock.json live: its tests count, and the
      // swap is a relock — not a deletion.
      expect(r.report.lock).toMatchObject({ commits: 3, deleted: 0, lastTests: 5 });
      expect(r.report.lock.history[0]?.testsDelta).toBe(-2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--max counts valid lock changes, refetching past dropped cleanups', async () => {
    const { dir, git } = initRepo('specode-stats-max-');
    try {
      writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      writeFileSync(join(dir, '.codespec.lock.json'), lock([4], 'legacy'));
      git('add', '-A');
      git('commit', '-qm', 'chore: legacy lock');
      writeFileSync(join(dir, '.specode.lock.json'), lock([9], 'specode'));
      git('add', '-A');
      git('commit', '-qm', 'chore: new lock');
      unlinkSync(join(dir, '.codespec.lock.json'));
      git('add', '-A');
      git('commit', '-qm', 'chore: remove leftover');
      const r = await stats({ cwd: dir, max: '2' });
      expect(r.report.lock).toMatchObject({ commits: 2, deleted: 0, lastTests: 9 });
      expect(r.report.lock.history.map((h) => h.subject)).toEqual(['chore: new lock', 'chore: legacy lock']);
      expect(r.report.lock.window.truncated).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a later commit that removes only the leftover legacy lock is not a deletion', async () => {
    const { dir, git } = initRepo('specode-stats-left-');
    try {
      writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      writeFileSync(join(dir, '.codespec.lock.json'), lock([4], 'legacy'));
      git('add', '-A');
      git('commit', '-qm', 'chore: legacy lock');
      writeFileSync(join(dir, '.specode.lock.json'), lock([9], 'specode')); // both files coexist for a while
      git('add', '-A');
      git('commit', '-qm', 'chore: new lock');
      unlinkSync(join(dir, '.codespec.lock.json'));
      git('add', '-A');
      git('commit', '-qm', 'chore: remove leftover');
      const r = await stats({ cwd: dir });
      expect(r.report.lock.deleted).toBe(0);
      expect(r.report.lock.history.map((h) => h.subject)).toEqual(['chore: new lock', 'chore: legacy lock']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([['0'], ['5001'], ['1.5'], ['abc'], ['']])('rejects --max %j with INVALID_FLAG_VALUE', async (max) => {
    const out = await cmdStats({ cwd: tmpdir(), max });
    expect(out.result).toBeUndefined();
    expect(out.failure?.code).toBe('INVALID_FLAG_VALUE');
    expect(out.failure?.fix).toContain('--max 200');
  });

  it.each([[''], [' '], ['a\nb'], ['x'.repeat(201)]])('rejects --since %j with INVALID_FLAG_VALUE', async (since) => {
    const out = await cmdStats({ cwd: tmpdir(), since });
    expect(out.failure?.code).toBe('INVALID_FLAG_VALUE');
    const ja = formatFailure(out.failure!, false, 'ja');
    expect(ja).toContain('git の日付');
  });

  it('outside a git work tree → NOT_A_GIT_REPO', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-stats-nogit-'));
    try {
      writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      const out = await cmdStats({ cwd: dir });
      expect(out.gitError).toBe('NOT_A_GIT_REPO');
      expect(out.error).toContain('not a git repository');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caps the terminal list and points at --json', async () => {
    const { dir, git } = initRepo('specode-stats-many-');
    try {
      writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      writeFileSync(join(dir, '.specode.lock.json'), lock([0], 'r0'));
      git('add', '-A');
      git('commit', '-qm', 'lock 0');
      // One spawn per further version (`commit -a`): the file is already tracked.
      for (let i = 1; i <= STATS_TEXT_ROWS + 1; i++) {
        writeFileSync(join(dir, '.specode.lock.json'), lock([i], `r${i}`));
        git('commit', '-qam', `lock ${i}`);
      }
      const r = await stats({ cwd: dir });
      expect(statsView.text(r, false, 'en').stdout).toContain('… and 2 more (--json lists the full history)');
      expect(statsView.text(r, true, 'en').stdout).toContain('\x1b[');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('splitCatFileBatch', () => {
  it('splits blobs by byte size, maps missing and non-blob objects', () => {
    const body = 'é{}\n';
    const size = Buffer.byteLength(body);
    const out = Buffer.from(`${'a'.repeat(40)} blob ${size}\n${body}\nx:y missing\n${'b'.repeat(40)} tree 3\nabc\n`);
    expect(splitCatFileBatch(out, 4)).toEqual([body, null, '', null]);
    expect(splitCatFileBatch(Buffer.from('truncated'), 1)).toEqual([null]);
  });
});

describe('stats usage', () => {
  it('is a command with --since / --max in English and Japanese help', () => {
    expect(COMMANDS).toContain('stats');
    expect(parseCli(['stats', '--since', '2 weeks ago', '--max', '50', '--json']).options).toMatchObject({ since: '2 weeks ago', max: '50', json: true });
    expect(USAGE).toMatch(/^\s+stats\s+What specode delivered/m);
    expect(USAGE).toContain('stats     [--since <git date>] [--max <n>]');
    expect(usageText('ja')).toMatch(/^\s+stats\s+specode の効果をまとめる/m);
    expect(usageText('ja')).toContain('stats     [--since <git の日付>] [--max <数>]');
  });
});

describe('parseBatchCheck', () => {
  it('maps each requested oid to its size or null when missing', () => {
    const out = 'aa11 blob 350\nbb22 missing\ncc33 blob 12\n';
    expect(parseBatchCheck(out, 3)).toEqual([350, null, 12]);
    expect(parseBatchCheck('', 2)).toEqual([null, null]);
  });
});
