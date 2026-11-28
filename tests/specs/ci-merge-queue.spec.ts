/**
 * `spec-change-approved` in the merge queue. The PR check sees the label; the
 * queue run has no PR of its own, so an approved lock / config / workflow
 * change used to be rejected there. `specode ci` now reads the label of the
 * ONE pull request the merge group ref names and applies it only to the diff
 * of that pull request — never to a diff that can hold another PR's changes.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queueApprovalScope } from '../../src/domain/merge-queue.js';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { CiResult } from '../../src/cli/commands/ci.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { parseCli } from '../../src/cli/args.js';
import type { FetchFn } from '../../src/adapters/github.js';

const BASE = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const ref = (pr: number | string, sha = BASE, branch = 'main'): string => `refs/heads/gh-readonly-queue/${branch}/pr-${pr}-${sha}`;

describe('queueApprovalScope', () => {
  it('names the pull request of a merge group built on the event base', () => {
    expect(queueApprovalScope({ headRef: ref(104), eventBaseSha: BASE, baseRef: BASE })).toEqual({ pr: 104 });
    expect(queueApprovalScope({ headRef: `gh-readonly-queue/release/2.x/pr-7-${BASE}`, eventBaseSha: BASE, baseRef: BASE })).toEqual({ pr: 7 });
    const sha256 = 'c'.repeat(64);
    expect(queueApprovalScope({ headRef: ref(9, sha256), eventBaseSha: sha256, baseRef: sha256 })).toEqual({ pr: 9 });
  });

  it.each<[string, string | null, string | null]>([
    ['no head ref in the event', null, BASE],
    ['a ref outside the queue namespace', `refs/heads/feature/pr-5-${BASE}`, BASE],
    ['a queue ref without the base suffix', 'gh-readonly-queue/main/pr-4', BASE],
    ['a ref built on another commit', ref(5, OTHER), BASE],
    ['a non-numeric or zero PR number', ref('0'), BASE],
    ['text after the SHA', `${ref(5)}-x`, BASE],
    ['an overridden base (branch name)', ref(5), 'origin/main'],
    ['an overridden base (another commit)', ref(5), OTHER],
    ['no base at all', ref(5), null],
  ])('applies no label: %s', (_name, headRef, baseRef) => {
    const scope = queueApprovalScope({ headRef, eventBaseSha: BASE, baseRef });
    expect(scope.pr).toBeNull();
    expect('reason' in scope && scope.reason.length > 0).toBe(true);
  });

  it('PBT: a PR is named only when the ref suffix, the event base and the diff base all agree', () => {
    const sha = fc.constantFrom(BASE, OTHER, 'd'.repeat(40));
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 99999 }), sha, sha, sha, (n, suffix, eventBase, base) => {
        const scope = queueApprovalScope({ headRef: ref(n, suffix), eventBaseSha: eventBase, baseRef: base });
        expect(scope.pr).toBe(suffix === eventBase && base === eventBase ? n : null);
      }),
    );
  });
});

const CONFIG = 'version: 1\nmode: observe\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n';

describe('specode ci on merge_group: the approval follows its own PR', () => {
  let repo: string;
  let main: string;
  /** Queue entry A: PR 7 on top of main. Entry B: PR 8 on top of A. Both change the lock. */
  let headA: string;
  let headB: string;
  const eventPath = (): string => `${repo}-mq.json`;
  const git = (args: readonly string[]): string => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
  const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      return await fn();
    } finally {
      spy.mockRestore();
    }
  };

  async function specChange(name: string, message: string): Promise<string> {
    writeFileSync(join(repo, 'tests', `${name}.spec.ts`), `it("${name}", () => {});\n`);
    const locked = await quiet(() => cmdLock({ cwd: repo, reason: message }));
    expect(locked.result).toBeDefined();
    git(['add', '-A']);
    git(['commit', '-qm', message]);
    return git(['rev-parse', 'HEAD']);
  }

  beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), 'specode-mq-'));
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    git(['config', 'commit.gpgsign', 'false']);
    mkdirSync(join(repo, 'tests'));
    writeFileSync(join(repo, 'specode.yaml'), CONFIG);
    main = await specChange('base', 'base');
    headA = await specChange('a', 'feat: spec a (#7)');
    headB = await specChange('b', 'feat: spec b (#8)');
  });
  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(eventPath(), { force: true });
  });

  interface Run {
    readonly result: CiResult;
    /** PR numbers whose labels were requested. */
    readonly asked: number[];
  }
  /** `approved`: PRs carrying the label. `fail`: answer label requests with this HTTP status. */
  async function queueRun(
    entry: { pr: number; base: string; head: string; headRef?: string },
    approved: readonly number[],
    opts: { options?: Record<string, string | boolean>; env?: Record<string, string | undefined>; fail?: number } = {},
  ): Promise<Run> {
    git(['checkout', '-q', entry.head]);
    writeFileSync(eventPath(), JSON.stringify({
      merge_group: { base_sha: entry.base, head_sha: entry.head, head_ref: entry.headRef ?? ref(entry.pr, entry.base) },
    }));
    const asked: number[] = [];
    const fetchFn: FetchFn = async (url) => {
      const m = /\/issues\/(\d+)\/labels/.exec(url);
      if (m?.[1] === undefined) return new Response('[]');
      const n = Number(m[1]);
      asked.push(n);
      if (opts.fail !== undefined) return new Response('{"message":"nope"}', { status: opts.fail });
      return new Response(approved.includes(n) ? '[{"name":"spec-change-approved"}]' : '[{"name":"docs"}]');
    };
    const env = { GITHUB_EVENT_PATH: eventPath(), GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', ...opts.env };
    const { result } = await quiet(() => cmdCi({ cwd: repo, ...opts.options }, { env, fetchFn }));
    if (result === undefined) throw new Error('no result');
    return { result, asked };
  }
  const A = () => ({ pr: 7, base: main, head: headA });
  const B = () => ({ pr: 8, base: headA, head: headB });
  const codes = (r: CiResult): string[] => r.warnings.map((w) => w.code);

  it('an approved lock change passes the queue (it failed even in observe mode before)', async () => {
    const { result, asked } = await queueRun(A(), [7]);
    expect(asked).toEqual([7]);
    expect(result).toMatchObject({ exitCode: 0, allowSpecChange: true });
    expect(result.violations.length).toBeGreaterThan(0);
    expect(result.violations.every((v) => v.acknowledged === true)).toBe(true);
    expect(codes(result)).not.toContain('QUEUE_APPROVAL_UNREAD');
  });

  it('the same change without the label is rejected', async () => {
    const { result, asked } = await queueRun(A(), []);
    expect(asked).toEqual([7]);
    expect(result).toMatchObject({ exitCode: 1, allowSpecChange: false });
    // The label was read and is absent: nothing to warn about beyond the violations.
    expect(codes(result)).not.toContain('QUEUE_APPROVAL_UNREAD');
  });

  it('a mixed queue: each entry is judged by its own PR, in either order of approval', async () => {
    // A approved, B not.
    expect((await queueRun(A(), [7])).result.exitCode).toBe(0);
    const b = await queueRun(B(), [7]);
    expect(b.asked).toEqual([8]);
    expect(b.result).toMatchObject({ exitCode: 1, allowSpecChange: false });
    // B approved, A not: B's entry (its own diff on top of A) passes, A's fails.
    expect((await queueRun(B(), [8])).result.exitCode).toBe(0);
    expect((await queueRun(A(), [8])).result).toMatchObject({ exitCode: 1, allowSpecChange: false });
  });

  it('a diff that spans another PR gets no label, even when the named PR is approved', async () => {
    // B's entry diffed against main also holds A's (unapproved) lock change.
    const { result, asked } = await queueRun(B(), [8], { options: { base: main } });
    expect(asked).toEqual([]);
    expect(result).toMatchObject({ exitCode: 1, allowSpecChange: false });
    expect(codes(result)).toContain('QUEUE_APPROVAL_UNREAD');
    const w = result.warnings.find((x) => x.code === 'QUEUE_APPROVAL_UNREAD');
    expect(w?.message).toContain('can include other pull requests');
    expect(w?.fix.length).toBeGreaterThan(0);
  });

  it('a group ref that does not match the event base is not trusted', async () => {
    const { result, asked } = await queueRun({ ...B(), headRef: ref(8, main) }, [8]);
    expect(asked).toEqual([]);
    expect(result.exitCode).toBe(1);
    expect(codes(result)).toContain('QUEUE_APPROVAL_UNREAD');
  });

  it.each([403, 404, 500])('labels unavailable (HTTP %i): the change stays unapproved', async (status) => {
    const { result } = await queueRun(A(), [7], { fail: status });
    expect(result).toMatchObject({ exitCode: 1, allowSpecChange: false });
  });

  it('without a token the labels are not read: unapproved, with the reason', async () => {
    const { result, asked } = await queueRun(A(), [7], { env: { GITHUB_TOKEN: undefined } });
    expect(asked).toEqual([]);
    expect(result.exitCode).toBe(1);
    expect(result.warnings.find((x) => x.code === 'QUEUE_APPROVAL_UNREAD')?.message).toContain('GITHUB_TOKEN');
  });

  it('SPECODE_CI_COMMENT=off makes no GitHub call in the queue either', async () => {
    const { result, asked } = await queueRun(A(), [7], { env: { SPECODE_CI_COMMENT: 'off' } });
    expect(asked).toEqual([]);
    expect(result.exitCode).toBe(1);
  });

  it('an explicit --allow-spec-change needs no label lookup', async () => {
    const { result, asked } = await queueRun(A(), [], { options: { 'allow-spec-change': true } });
    expect(asked).toEqual([]);
    expect(result).toMatchObject({ exitCode: 0, allowSpecChange: true });
  });

  it('a queue entry without spec changes never warns about approvals', async () => {
    git(['checkout', '-q', headB]);
    writeFileSync(join(repo, 'README.md'), '# r\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'docs (#9)']);
    const head = git(['rev-parse', 'HEAD']);
    const { result } = await queueRun({ pr: 9, base: headB, head, headRef: 'gh-readonly-queue/main/pr-9' }, []);
    expect(result.exitCode).toBe(0);
    expect(result.warnings).toEqual([]);
  });
});

describe('specode ci --all', () => {
  it('is accepted by ci (the merge-queue gate scans every governed file for boundaries)', () => {
    expect(parseCli(['ci', '--all', '--no-llm', '--base', 'x'])).toMatchObject({ command: 'ci', options: { all: true, base: 'x' } });
    expect(parseCli(['ci']).options['all']).toBe(false);
  });

  it('reports a boundary violation in a file the diff does not touch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-ci-all-'));
    try {
      const git = (args: readonly string[]): string => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' }).trim();
      git(['init', '-q', '-b', 'main']);
      git(['config', 'user.email', 't@t.dev']);
      git(['config', 'user.name', 't']);
      mkdirSync(join(dir, 'src', 'edge'), { recursive: true });
      writeFileSync(join(dir, 'specode.yaml'), `${CONFIG}boundaries:\n  - name: b\n    from: ["src/edge/**"]\n    forbidImports: ["node:fs"]\n`);
      writeFileSync(join(dir, 'src', 'edge', 'old.ts'), "import { readFileSync } from 'node:fs';\nexport const r = readFileSync;\n");
      git(['add', '-A']);
      git(['commit', '-qm', 'base']);
      const base = git(['rev-parse', 'HEAD']);
      writeFileSync(join(dir, 'README.md'), '# r\n');
      git(['add', '-A']);
      git(['commit', '-qm', 'docs']);
      const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        const changedOnly = await cmdCi({ cwd: dir, base }, { env: {} });
        expect(changedOnly.result?.violations).toEqual([]);
        const all = await cmdCi({ cwd: dir, base, all: true }, { env: {} });
        expect(all.result?.violations.map((v) => v.file)).toEqual(['src/edge/old.ts']);
      } finally {
        spy.mockRestore();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
