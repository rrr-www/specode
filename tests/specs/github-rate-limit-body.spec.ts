/**
 * A secondary rate limit can answer 403 without `retry-after`. It must be
 * classified `rate_limited` (re-run later), not `forbidden` (fork-PR advice).
 * Stubbed fetch only.
 */
import { describe, expect, it, vi } from 'vitest';
import { httpErrorOf } from '../../src/adapters/github-http.js';
import { publishDecisionCard } from '../../src/adapters/github-card.js';
import { scanCardComments } from '../../src/adapters/github.js';
import type { PrContext } from '../../src/adapters/github.js';
import { stampCardState } from '../../src/domain/card-notify.js';

const CTX: PrContext = { owner: 'o', repo: 'r', prNumber: 7, token: 'tk' };
const RAW = `<!-- specode:decision-card:v1 sha:${'a'.repeat(40)} -->\n## card\n`;
const BOT = { user: { login: 'github-actions[bot]' } };
const res = (status: number, body: string, headers: Record<string, string> = {}): Response => new Response(body, { status, headers });
const msg = (message: string): string => JSON.stringify({ message, documentation_url: 'https://docs.github.com/' });

describe('httpErrorOf — 403 classification', () => {
  it.each([
    'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.',
    'You have triggered an abuse detection mechanism. Please wait a few minutes before you try again.',
    'API rate limit exceeded for installation ID 1.',
    'You have exceeded a SECONDARY RATE LIMIT and have been temporarily blocked from content creation.',
  ])('403 without rate-limit headers, message %j → rate_limited', async (message) => {
    const e = await httpErrorOf(res(403, msg(message)), 'create comment');
    expect(e).toMatchObject({ kind: 'rate_limited', status: 403 });
    expect(e.message).toBe('create comment failed: HTTP 403 (rate limited)');
  });

  it('403 with x-ratelimit-remaining: 0 → rate_limited whatever the body is', async () => {
    expect((await httpErrorOf(res(403, 'x', { 'x-ratelimit-remaining': '0' }), 'w')).kind).toBe('rate_limited');
  });

  it.each([
    ['the fork-PR refusal', msg('Resource not accessible by integration')],
    ['a body that is not JSON', '<html>rate limit</html>'],
    ['an empty body', ''],
    ['JSON without a message', '{"error":"rate limit"}'],
    ['a message that is not a string', '{"message":{"rate limit":true}}'],
    ['a JSON array', '["rate limit"]'],
  ])('403 stays forbidden for %s', async (_n, body) => {
    expect((await httpErrorOf(res(403, body), 'w')).kind).toBe('forbidden');
  });

  it('a body that cannot be read is forbidden, not a crash', async () => {
    const r = res(403, msg('secondary rate limit'));
    await r.text();
    expect((await httpErrorOf(r, 'w')).kind).toBe('forbidden');
  });

  it('other statuses are classified from the status alone (the body is not consulted)', async () => {
    expect((await httpErrorOf(res(404, msg('secondary rate limit')), 'w')).kind).toBe('not_found');
    expect((await httpErrorOf(res(500, msg('rate limit')), 'w')).kind).toBe('server');
    expect((await httpErrorOf(res(401, msg('rate limit')), 'w')).kind).toBe('unauthorized');
    expect((await httpErrorOf(res(429, ''), 'w')).kind).toBe('rate_limited');
  });
});

describe('card publishing under a secondary rate limit without retry-after', () => {
  const limited = (): Response => res(403, msg('You have exceeded a secondary rate limit.'));
  const ready = stampCardState(RAW, 'ready');
  const path = (url: string): string => new URL(url).pathname;

  it('on the comment list → rate_limited', async () => {
    const f = vi.fn(async () => limited());
    await expect(scanCardComments(CTX, f)).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(await publishDecisionCard(CTX, ready, 'ready', f)).toEqual({ status: 'rate_limited' });
  });

  it('on the create POST → rate_limited, sent once', async () => {
    const f = vi.fn(async (_u: string, init: RequestInit) => (init.method === 'POST' ? limited() : res(200, '[]')));
    expect(await publishDecisionCard(CTX, ready, 'ready', f)).toEqual({ status: 'rate_limited' });
    expect(f.mock.calls.filter((c) => c[1].method === 'POST')).toHaveLength(1);
  });

  it('on the in-place PATCH → rate_limited, and no card is created instead', async () => {
    const list = JSON.stringify([{ id: 9, body: ready, ...BOT }]);
    const f = vi.fn(async (_u: string, init: RequestInit) => (init.method === 'PATCH' ? limited() : res(200, list)));
    expect(await publishDecisionCard(CTX, ready, 'ready', f)).toEqual({ status: 'rate_limited' });
    expect(f.mock.calls.map((c) => `${c[1].method} ${path(c[0])}`).filter((c) => c.startsWith('POST'))).toEqual([]);
  });

  it('a plain 403 on the PATCH is still a refusal that falls through to one create', async () => {
    const list = JSON.stringify([{ id: 9, body: ready, ...BOT }]);
    const f = vi.fn(async (_u: string, init: RequestInit) =>
      init.method === 'PATCH' ? res(403, msg('Resource not accessible by integration')) : init.method === 'POST' ? res(201, '{"id":70}') : res(200, list),
    );
    expect(await publishDecisionCard(CTX, ready, 'ready', f)).toEqual({ status: 'created', id: 70 });
  });
});
