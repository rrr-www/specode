/**
 * `specode ci` posts the commit status `specode/verify` on the PR head SHA.
 * It is `success` only when the gate passes AND the checked commit is
 * certified against that head (SHA discipline): a push after the run leaves
 * the new head without a status, so a required check blocks the merge until
 * it is verified. Posting never changes the verdict or exit code.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { FetchFn } from '../../src/adapters/github.js';
import { VERIFY_STATUS_CONTEXT, verifyStatusFor } from '../../src/domain/verify-status.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';

const SHA = 'c'.repeat(40) as CommitSha;

describe('verifyStatusFor', () => {
  it('is success only for exit 0 on a certified commit', () => {
    expect(verifyStatusFor({ exitCode: 0, certifiedSha: SHA, verdict: 'pass', tier: 'tier1', violations: 0 })).toEqual({
      state: 'success',
      description: 'PASS · tier1 · certified cccccccc',
    });
    expect(verifyStatusFor({ exitCode: 0, certifiedSha: null, verdict: 'pass', tier: 'tier1', violations: 0 }).state).toBe('failure');
    expect(verifyStatusFor({ exitCode: 1, certifiedSha: SHA, verdict: 'fail', tier: 'tier2', violations: 3 })).toEqual({
      state: 'failure',
      description: 'FAIL · tier2 · 3 violation(s)',
    });
  });

  it('keeps observe mode non-blocking, like the exit code', () => {
    expect(verifyStatusFor({ exitCode: 0, certifiedSha: SHA, verdict: 'observe', tier: 'tier1', violations: 2 })).toEqual({
      state: 'success',
      description: 'OBSERVE · tier1 · 2 violation(s) (not enforced)',
    });
  });

  it('fits GitHub’s 140-character description limit', () => {
    const d = verifyStatusFor({ exitCode: 1, certifiedSha: SHA, verdict: 'stuck', tier: 'tier2', violations: 10 ** 9 }).description;
    expect(d.length).toBeLessThanOrEqual(140);
  });
});

const CONFIG = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n';
const CONFIG_ON = `${CONFIG}ci:\n  commitStatus: true\n`;

let root: string;
let repo: string;
let base: string;
let head: string;
let eventPath: string;
const git = (args: string[]) => execFileSync('git', args, { cwd: repo, shell: false, encoding: 'utf8' }).trim();

beforeAll(() => {
  // Repo and every event payload share one temp dir, removed as a whole.
  root = mkdtempSync(join(tmpdir(), 'specode-ci-status-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'specode.yaml'), CONFIG_ON);
  mkdirSync(join(repo, 'tests'));
  writeFileSync(join(repo, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  base = git(['rev-parse', 'HEAD']);
  writeFileSync(join(repo, 'f.ts'), 'export const f = 1;\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'f']);
  head = git(['rev-parse', 'HEAD']);
  eventPath = join(root, 'ev.json');
  writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: head } } }));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const env = (extra: Record<string, string> = {}) => ({
  GITHUB_EVENT_PATH: eventPath,
  GITHUB_REPOSITORY: 'o/r',
  GITHUB_TOKEN: 't',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_RUN_ID: '77',
  ...extra,
});

function quiet<T>(f: () => Promise<T>): Promise<T> {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  return f().finally(() => spy.mockRestore());
}

interface Sent {
  readonly url: string;
  readonly body: Record<string, unknown>;
}

function stub(statusCode = 201, labels = '[]'): { fetchFn: FetchFn; statuses: Sent[] } {
  const statuses: Sent[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    if (url.includes('/statuses/')) {
      statuses.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return new Response(statusCode < 300 ? '{"id":1}' : '{"message":"Resource not accessible by integration"}', { status: statusCode });
    }
    if (init.method === 'POST') return new Response('{"id":1}', { status: 201 });
    if (url.includes('/labels')) return new Response(labels);
    return new Response('[]');
  };
  return { fetchFn, statuses };
}

describe('cmdCi: commit status', () => {
  it('posts specode/verify = success on the PR head with a link to the run', async () => {
    const { fetchFn, statuses } = stub();
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
    expect(result?.commitStatus).toBe('posted');
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.url).toContain(`/repos/o/r/statuses/${head}`);
    expect(statuses[0]?.body).toMatchObject({
      context: VERIFY_STATUS_CONTEXT,
      state: 'success',
      target_url: 'https://github.com/o/r/actions/runs/77',
    });
  });

  it('degrades a 403 to STATUS_FORBIDDEN without changing the verdict', async () => {
    const { fetchFn } = stub(403);
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
    expect(result?.exitCode).toBe(0);
    expect(result?.commitStatus).toBe('forbidden');
    expect(result?.warnings.map((w) => w.code)).toContain('STATUS_FORBIDDEN');
  });

  it('degrades a server error to STATUS_POST_FAILED', async () => {
    const { fetchFn } = stub(500);
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
    expect(result?.commitStatus).toBe('failed');
    expect(result?.warnings.map((w) => w.code)).toContain('STATUS_POST_FAILED');
  });

  it('is opt-in: nothing is posted unless ci.commitStatus is true', async () => {
    writeFileSync(join(repo, 'specode.yaml'), CONFIG);
    try {
      const { fetchFn, statuses } = stub();
      const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
      expect(statuses).toHaveLength(0);
      expect(result?.commitStatus).toBe('skipped');
    } finally {
      writeFileSync(join(repo, 'specode.yaml'), CONFIG_ON);
    }
  });

  it('is skipped with SPECODE_CI_STATUS=off or SPECODE_CI_COMMENT=off', async () => {
    for (const extra of [{ SPECODE_CI_STATUS: 'off' }, { SPECODE_CI_COMMENT: 'off' }]) {
      const { fetchFn, statuses } = stub();
      const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(extra), fetchFn }));
      expect(statuses).toHaveLength(0);
      expect(result?.commitStatus).toBe('skipped');
    }
  });

  it('posts error when the run stops before a verdict, so a required check does not wait forever', async () => {
    const { fetchFn, statuses } = stub();
    await expect(quiet(() => cmdCi({ cwd: repo, base: 'no-such-ref' }, { env: env(), fetchFn }))).rejects.toThrow();
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.url).toContain(`/statuses/${head}`);
    expect(statuses[0]?.body).toMatchObject({ context: VERIFY_STATUS_CONTEXT, state: 'error' });
    expect(String(statuses[0]?.body['description'])).toMatch(/^ERROR · /);
  });

  it('posts nothing when the config itself is invalid (it cannot say whether it opted in)', async () => {
    writeFileSync(join(repo, 'specode.yaml'), `${CONFIG_ON}unknownKey: 1\n`);
    try {
      const { fetchFn, statuses } = stub();
      await expect(quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }))).rejects.toThrow();
      expect(statuses).toHaveLength(0);
    } finally {
      writeFileSync(join(repo, 'specode.yaml'), CONFIG_ON);
    }
  });

  it('posts the status on the merge-queue commit for a merge_group event (no PR comment)', async () => {
    const ev = join(root, 'mq.json');
    const base = git(['rev-parse', 'HEAD~1']);
    writeFileSync(ev, JSON.stringify({ merge_group: { base_sha: base, head_sha: head, head_ref: 'gh-readonly-queue/main/pr-4' } }));
    const { fetchFn, statuses } = stub();
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env({ GITHUB_EVENT_PATH: ev }), fetchFn }));
    expect(result?.comment).toBe('skipped');
    expect(result?.certifiedSha).toBe(head);
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.url).toContain(`/statuses/${head}`);
    expect(statuses[0]?.body).toMatchObject({ state: 'success' });
  });

  it('does not count acknowledged violations in the description of a passing status', async () => {
    // A governance edit (specode.yaml in the diff) approved with the spec-change-approved label.
    writeFileSync(join(repo, 'specode.yaml'), `${CONFIG_ON}# approved tweak\n`);
    git(['add', '-A']);
    git(['commit', '-qm', 'cfg']);
    const cfgHead = git(['rev-parse', 'HEAD']);
    const ev = join(root, 'ev-ack.json');
    writeFileSync(ev, JSON.stringify({ pull_request: { number: 4, base: { sha: head }, head: { sha: cfgHead } } }));
    try {
      const { fetchFn, statuses } = stub(201, '[{"name":"spec-change-approved"}]');
      const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env({ GITHUB_EVENT_PATH: ev }), fetchFn }));
      expect(result?.exitCode).toBe(0);
      expect(result?.violations.length).toBeGreaterThan(0);
      expect(result?.violations.every((v) => v.acknowledged === true)).toBe(true);
      expect(statuses[0]?.body).toMatchObject({ state: 'success' });
      expect(String(statuses[0]?.body['description'])).not.toContain('violation');
    } finally {
      git(['reset', '-q', '--hard', head]);
    }
  });

  it('warns STATUS_SKIPPED when a merge-queue run has no token to post the status', async () => {
    const ev = join(root, 'mq2.json');
    writeFileSync(ev, JSON.stringify({ merge_group: { base_sha: git(['rev-parse', 'HEAD~1']), head_sha: head } }));
    const { fetchFn, statuses } = stub();
    const { result } = await quiet(() =>
      cmdCi({ cwd: repo }, { env: { GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: 'o/r' }, fetchFn }),
    );
    expect(statuses).toHaveLength(0);
    expect(result?.commitStatus).toBe('skipped');
    expect(result?.warnings.map((w) => w.code)).toContain('STATUS_SKIPPED');
  });

  it('posts failure when the gate fails', async () => {
    writeFileSync(join(repo, 'g.ts'), 'export const g = 1 as any;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'g']);
    const failingHead = git(['rev-parse', 'HEAD']);
    const ev = join(root, 'ev2.json');
    writeFileSync(ev, JSON.stringify({ pull_request: { number: 4, base: { sha: head }, head: { sha: failingHead } } }));
    const { fetchFn, statuses } = stub();
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env({ GITHUB_EVENT_PATH: ev }), fetchFn }));
    expect(result?.exitCode).toBe(1);
    expect(statuses[0]?.url).toContain(`/statuses/${failingHead}`);
    expect(statuses[0]?.body).toMatchObject({ state: 'failure' });
  });

  it('the event head differs from the checked commit: the PR head never gets success', async () => {
    // The checkout is `head`, but the event says the PR head is `base` (a push landed in between, or the wrong ref was checked out).
    const ev = join(root, 'ev-moved.json');
    writeFileSync(ev, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: base } } }));
    const { fetchFn, statuses } = stub();
    const { result } = await quiet(() => cmdCi({ cwd: repo, base }, { env: env({ GITHUB_EVENT_PATH: ev }), fetchFn }));
    expect(result?.certifiedSha).toBeNull();
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.url).toContain(`/statuses/${base}`);
    expect(statuses[0]?.body).toMatchObject({ state: 'failure' });
  });

  it('observe mode (exit 0) with a moved PR head: the status is failure, never success', async () => {
    writeFileSync(join(repo, 'specode.yaml'), CONFIG_ON.replace('mode: enforce', 'mode: observe'));
    const ev = join(root, 'ev-moved-observe.json');
    writeFileSync(ev, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: base } } }));
    try {
      const { fetchFn, statuses } = stub();
      const { result } = await quiet(() => cmdCi({ cwd: repo, base }, { env: env({ GITHUB_EVENT_PATH: ev }), fetchFn }));
      expect(result?.exitCode).toBe(0);
      expect(result?.certifiedSha).toBeNull();
      expect(result?.violations.some((v) => v.code === 'SHA_MISMATCH')).toBe(true);
      expect(statuses).toHaveLength(1);
      expect(statuses[0]?.url).toContain(`/statuses/${base}`);
      expect(statuses[0]?.body).toMatchObject({ state: 'failure' });
    } finally {
      writeFileSync(join(repo, 'specode.yaml'), CONFIG_ON);
    }
  });
});
