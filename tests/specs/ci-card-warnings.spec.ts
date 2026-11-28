/**
 * `specode ci` reports what happened to the Decision Card comment as coded
 * warnings: a posting identity that differs from the expected bot login, a
 * card that could not be deleted, duplicates that stay, and how many cards
 * are left when a re-create does not complete. In-process, stubbed fetch.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { CiResult } from '../../src/cli/commands/ci.js';
import { warnPublish } from '../../src/cli/commands/ci-output.js';
import { Warnings } from '../../src/cli/commands/ci-env.js';
import type { PublishResult } from '../../src/adapters/github-card.js';
import type { FetchFn } from '../../src/adapters/github.js';
import { stampCardState } from '../../src/domain/card-notify.js';
import type { CardState } from '../../src/domain/card-notify.js';

let dir = '';
let head = '';
let eventPath = '';

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'specode-ci-card-warn-'));
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']);
  writeFileSync(join(dir, 'f.ts'), 'export const f = 1;\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'f']);
  head = git(['rev-parse', 'HEAD']);
  eventPath = `${dir}-ev.json`;
  writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: head } } }));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(eventPath, { force: true });
});

const BOT = { user: { login: 'github-actions[bot]' } };
const oldCard = (state: CardState): string => stampCardState(`<!-- specode:decision-card:v1 sha:${head} -->\n## old card\n`, state);

interface Api {
  readonly comments: readonly unknown[];
  readonly respond?: (method: string, path: string) => Response | undefined;
  readonly poster?: string;
}
function github(api: Api) {
  const writes: string[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const method = init.method ?? 'GET';
    const path = new URL(url).pathname;
    if (method !== 'GET') writes.push(`${method} ${path}`);
    const forced = api.respond?.(method, path);
    if (forced !== undefined) return forced;
    if (method === 'GET') return new Response(path.endsWith('/labels') ? '[]' : JSON.stringify(api.comments));
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (method === 'POST') return new Response(JSON.stringify({ id: 50, user: { login: api.poster ?? BOT.user.login } }), { status: 201 });
    return new Response('{"id":9}');
  };
  return { fetchFn, writes };
}

async function run(fetchFn: FetchFn, extraEnv: Record<string, string> = {}): Promise<CiResult> {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const env = { GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', ...extraEnv };
    const { result } = await cmdCi({ cwd: dir }, { env, fetchFn });
    if (result === undefined) throw new Error('no result');
    return result;
  } finally {
    spy.mockRestore();
  }
}
const codes = (r: CiResult): string[] => r.warnings.map((w) => w.code);

describe('specode ci — posting identity', () => {
  it('a card posted by another login than the expected bot warns with BOT_LOGIN_MISMATCH and a one-step fix', async () => {
    const r = await run(github({ comments: [], poster: 'my-app[bot]' }).fetchFn);
    expect(r).toMatchObject({ verdict: 'pass', exitCode: 0, comment: 'created' });
    expect(codes(r)).toEqual(['BOT_LOGIN_MISMATCH']);
    expect(r.warnings[0]?.message).toContain('`my-app[bot]`');
    expect(r.warnings[0]?.message).toContain('`github-actions[bot]`');
    expect(r.warnings[0]?.fix).toBe('Set `SPECODE_BOT_LOGIN: my-app[bot]` in the env of the `specode ci` step.');
  });

  it('no warning once SPECODE_BOT_LOGIN names the posting identity, or with the default identity', async () => {
    const configured = await run(github({ comments: [], poster: 'my-app[bot]' }).fetchFn, { SPECODE_BOT_LOGIN: 'my-app[bot]' });
    expect(configured.warnings).toEqual([]);
    expect((await run(github({ comments: [] }).fetchFn)).warnings).toEqual([]);
  });
});

describe('specode ci — a GitHub App token across runs', () => {
  /** Stateful comment list: every POST is stored as authored by `poster`, like GitHub does. */
  function appApi(poster: string) {
    const list: { id: number; body: string; user: { login: string } }[] = [];
    const writes: string[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      const method = init.method ?? 'GET';
      const path = new URL(url).pathname;
      if (method === 'GET') return new Response(path.endsWith('/labels') ? '[]' : JSON.stringify(list));
      writes.push(`${method} ${path}`);
      const body = String(JSON.parse(String(init.body)).body);
      if (method === 'POST') {
        const id = 100 + list.length;
        list.push({ id, body, user: { login: poster } });
        return new Response(JSON.stringify({ id, user: { login: poster } }), { status: 201 });
      }
      const c = list.find((x) => path.endsWith(`/${x.id}`));
      if (c !== undefined) c.body = body;
      return new Response(JSON.stringify({ id: c?.id ?? 0 }));
    };
    return { fetchFn, writes, list };
  }

  it('with SPECODE_BOT_LOGIN set to the App login, the 2nd run updates the 1st run’s card (one card, one POST)', async () => {
    const gh = appApi('team-ci[bot]');
    const env = { SPECODE_BOT_LOGIN: 'team-ci[bot]' };
    expect(await run(gh.fetchFn, env)).toMatchObject({ comment: 'created', warnings: [] });
    expect(await run(gh.fetchFn, env)).toMatchObject({ comment: 'updated', commentAction: 'updated', warnings: [] });
    expect(gh.writes.filter((x) => x.startsWith('POST'))).toHaveLength(1);
    expect(gh.list).toHaveLength(1);
  });

  it('without it, matching stays strict: the 2nd run cannot see the App’s card, and both runs say how to fix it', async () => {
    const gh = appApi('team-ci[bot]');
    const first = await run(gh.fetchFn);
    const second = await run(gh.fetchFn);
    expect(codes(first)).toEqual(['BOT_LOGIN_MISMATCH']);
    expect(codes(second)).toEqual(['BOT_LOGIN_MISMATCH']);
    expect(second.warnings[0]?.fix).toBe('Set `SPECODE_BOT_LOGIN: team-ci[bot]` in the env of the `specode ci` step.');
  });
});

describe('specode ci — a card that cannot be deleted', () => {
  it('needs_human → ready with DELETE 500: the old card is overwritten, comment=updated, CARD_DELETE_FAILED', async () => {
    const gh = github({
      comments: [{ id: 9, body: oldCard('needs_human'), ...BOT }],
      respond: (m) => (m === 'DELETE' ? new Response('{}', { status: 500 }) : undefined),
    });
    const r = await run(gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'pass', exitCode: 0, cardState: 'ready', comment: 'updated', commentAction: 'updated' });
    expect(codes(r)).toEqual(['CARD_DELETE_FAILED']);
    expect(gh.writes.some((x) => x.startsWith('POST'))).toBe(false);
    expect(gh.writes[gh.writes.length - 1]).toBe('PATCH /repos/o/r/issues/comments/9');
  });

  it('same state with a duplicate whose DELETE is refused: updated, CARD_DUPLICATE_REMAINS', async () => {
    const gh = github({
      comments: [9, 12].map((id) => ({ id, body: oldCard('ready'), ...BOT })),
      respond: (m) => (m === 'DELETE' ? new Response('{}', { status: 403 }) : undefined),
    });
    const r = await run(gh.fetchFn);
    expect(r).toMatchObject({ comment: 'updated', exitCode: 0 });
    expect(codes(r)).toEqual(['CARD_DUPLICATE_REMAINS']);
    expect(gh.writes).toEqual(['PATCH /repos/o/r/issues/comments/9', 'DELETE /repos/o/r/issues/comments/12']);
  });

  it('a clean duplicate clean-up is silent', async () => {
    const gh = github({ comments: [9, 12].map((id) => ({ id, body: oldCard('ready'), ...BOT })) });
    expect((await run(gh.fetchFn)).warnings).toEqual([]);
    expect(gh.writes).toEqual(['PATCH /repos/o/r/issues/comments/9', 'DELETE /repos/o/r/issues/comments/12']);
  });
});

describe('warnPublish — CARD_RECREATE_FAILED says how many cards are left', () => {
  function warn(r: PublishResult) {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const w = new Warnings({});
      warnPublish(r, w);
      return w.list;
    } finally {
      spy.mockRestore();
    }
  }
  const failed = { status: 'recreate_failed', kind: 'server', message: 'HTTP 502' } as const;

  it('POST failed after every card was deleted: the PR has no card', () => {
    const [w] = warn({ ...failed, step: 'create', remaining: 0 });
    expect(w?.code).toBe('CARD_RECREATE_FAILED');
    expect(w?.message).toContain('could not be posted');
    expect(w?.why).toContain('the PR has no card now');
  });

  it('a card that could be neither deleted nor overwritten: says one outdated card remains, not "no card"', () => {
    const [w] = warn({ ...failed, step: 'overwrite', remaining: 1 });
    expect(w?.code).toBe('CARD_RECREATE_FAILED');
    expect(w?.message).toContain('neither deleted nor overwritten');
    expect(w?.why).toContain('1 outdated Decision Card remains on the PR');
    expect(w?.why).not.toContain('no card');
  });

  it('POST failed while refused cards stay: counts them', () => {
    const [w] = warn({ ...failed, step: 'create', remaining: 2 });
    expect(w?.why).toContain('2 outdated Decision Cards remain on the PR');
  });

  it('clean results add nothing; every warning has code, why and fix', () => {
    expect(warn({ status: 'created', id: 1 })).toEqual([]);
    expect(warn({ status: 'updated', id: 1 })).toEqual([]);
    expect(warn({ status: 'suppressed' })).toEqual([]);
    const all = [
      ...warn({ status: 'forbidden' }),
      ...warn({ status: 'rate_limited' }),
      ...warn({ status: 'skipped', reason: 'scan_incomplete' }),
      ...warn({ status: 'updated', id: 1, notes: [{ code: 'delete_failed', kind: 'server', message: 'm' }, { code: 'duplicates_left', count: 2 }] }),
    ];
    expect(all.map((x) => x.code)).toEqual(['COMMENT_FORBIDDEN', 'COMMENT_RATE_LIMITED', 'CARD_SCAN_INCOMPLETE', 'CARD_DELETE_FAILED', 'CARD_DUPLICATE_REMAINS']);
    for (const x of all) expect(x.why.length > 0 && x.fix.length > 0).toBe(true);
  });
});
