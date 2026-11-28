/**
 * `specode ci` in-process with a stubbed fetch: stale marking of the old
 * card, single canonical comment, and degradation of every posting failure.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { FetchFn } from '../../src/adapters/github.js';

let root: string;
let repo: string;
let base: string;
let head: string;
let eventPath: string;
let summary: string;
const git = (args: string[]) => execFileSync('git', args, { cwd: repo, shell: false, encoding: 'utf8' }).trim();

beforeAll(() => {
  // Repo, event payload and job summary share one temp dir, removed as a whole.
  root = mkdtempSync(join(tmpdir(), 'specode-ci-unit-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n');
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
  summary = join(root, 'sum.md');
  writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: head } } }));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const env = () => ({ GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', GITHUB_STEP_SUMMARY: summary });
// The card carries its notify state (`ready`): a passing re-run keeps the same state, so it is
// overwritten in place. A card without the state line is re-created instead — see ci-silence.spec.ts.
const oldCard = `<!-- specode:decision-card:v1 sha:${'a'.repeat(40)} -->\n<!-- specode:card-state:v1 ready -->\n## 🟢 specode — PASS\n\nbody`;

function quiet<T>(f: () => Promise<T>): Promise<T> {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  return f().finally(() => spy.mockRestore());
}

describe('cmdCi with a stubbed GitHub API', () => {
  it('marks the previous card stale first, then overwrites it with a fresh (non-stale) card', async () => {
    const patches: string[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      if (init.method === 'PATCH') {
        patches.push(String(JSON.parse(String(init.body)).body));
        return new Response('{"id":9}');
      }
      if (url.includes('/labels')) return new Response('[]');
      return new Response(JSON.stringify([{ id: 9, body: oldCard, user: { login: 'github-actions[bot]' } }]));
    };
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
    expect(result?.comment).toBe('updated');
    expect(patches).toHaveLength(2);
    expect(patches[0]).toContain('STALE');
    expect(patches[1]).toContain(`sha:${head}`);
    expect(patches[1]).not.toContain('STALE');
    expect(patches[1]).toContain(`supersedes card for \`${'a'.repeat(7)}\``);
  });

  it('uses the spec-change-approved label', async () => {
    const fetchFn: FetchFn = async (url, init) =>
      url.includes('/labels')
        ? new Response('[{"name":"spec-change-approved"}]')
        : init.method === 'POST'
          ? new Response('{"id":1}', { status: 201 })
          : new Response('[]');
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
    expect(result?.allowSpecChange).toBe(true);
    expect(result?.comment).toBe('created');
  });

  it.each([
    ['rate limit (403, remaining 0)', new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), 'rate_limited', 'COMMENT_RATE_LIMITED'],
    ['fork PR (403)', new Response('{}', { status: 403 }), 'forbidden', 'COMMENT_FORBIDDEN'],
    ['401', new Response('{}', { status: 401 }), 'failed', 'COMMENT_POST_FAILED'],
    ['200 with HTML body', new Response('<html>', { status: 200 }), 'failed', 'COMMENT_POST_FAILED'],
  ])('%s degrades to the job summary with a coded warning', async (_name, resp, status, code) => {
    writeFileSync(summary, '');
    const fetchFn: FetchFn = async (url) => (url.includes('/labels') ? new Response('[]') : resp.clone());
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
    expect(result?.comment).toBe(status);
    expect(result?.exitCode).toBe(0);
    expect(result?.warnings.map((w) => w.code)).toContain(code);
    expect(readFileSync(summary, 'utf8')).toContain(`sha:${head}`);
  });

  it('only the card POST fails (the comment list is empty): COMMENT_POST_FAILED, one POST, card in the job summary', async () => {
    writeFileSync(summary, '');
    const methods: string[] = [];
    const fetchFn: FetchFn = async (_url, init) => {
      methods.push(init.method ?? 'GET');
      if (init.method === 'POST') return new Response('{"message":"boom"}', { status: 500 });
      return new Response('[]');
    };
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
    expect(result).toMatchObject({ comment: 'failed', exitCode: 0, verdict: 'pass' });
    expect(result?.warnings.map((w) => w.code)).toEqual(['COMMENT_POST_FAILED']);
    expect(methods.filter((m) => m === 'POST')).toHaveLength(1);
    expect(readFileSync(summary, 'utf8')).toContain(`sha:${head}`);
  });

  it('a comment scan stopped by its page cap posts nothing and still writes the card to the job summary', async () => {
    writeFileSync(summary, '');
    let gets = 0;
    const fetchFn: FetchFn = async (url, init) => {
      if (init.method !== undefined && init.method !== 'GET') throw new Error(`unexpected ${init.method}`);
      if (url.includes('/labels')) return new Response('[]');
      gets++;
      const next = `https://api.github.com/repos/o/r/issues/4/comments?per_page=100&page=${gets + 1}`;
      return new Response('[]', { headers: { link: `<${next}>; rel="next"` } });
    };
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
    expect(result).toMatchObject({ comment: 'skipped', exitCode: 0 });
    expect(result?.warnings.map((w) => w.code)).toEqual(['CARD_SCAN_INCOMPLETE']);
    expect(readFileSync(summary, 'utf8')).toContain(`sha:${head}`);
  });

  it('an explicit --base wins over the event base SHA', async () => {
    const fetchFn: FetchFn = async (_url, init) => (init.method === 'POST' ? new Response('{"id":1}', { status: 201 }) : new Response('[]'));
    const fromEvent = await quiet(() => cmdCi({ cwd: repo }, { env: env(), fetchFn }));
    expect(fromEvent.result?.baseRef).toBe(base);
    const explicit = await quiet(() => cmdCi({ cwd: repo, base: head }, { env: env(), fetchFn }));
    expect(explicit.result?.baseRef).toBe(head);
  });
});
