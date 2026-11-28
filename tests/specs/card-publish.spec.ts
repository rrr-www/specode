/**
 * Silence Until Ready — GitHub call sequences of publishDecisionCard for
 * every (previous card × new state) pair, plus the failure orderings that
 * must never leave two Decision Cards on a PR. Stubbed fetch only.
 */
import { describe, expect, it, vi } from 'vitest';
import { publishDecisionCard } from '../../src/adapters/github-card.js';
import type { PrContext } from '../../src/adapters/github.js';
import { CARD_STATES, stampCardState } from '../../src/domain/card-notify.js';
import type { CardState, PreviousCard } from '../../src/domain/card-notify.js';

const CTX: PrContext = { owner: 'o', repo: 'r', prNumber: 7, token: 'tk' };
const RAW = `<!-- specode:decision-card:v1 sha:${'a'.repeat(40)} -->\n## card\n`;
const BOT = { user: { login: 'github-actions[bot]' } };
const LIST = '/repos/o/r/issues/7/comments';
const ONE = (id: number) => `/repos/o/r/issues/comments/${id}`;

type Handler = (method: string, path: string, init: RequestInit) => Response;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers });

function api(h: Handler) {
  const f = vi.fn(async (url: string, init: RequestInit) => h(init.method ?? 'GET', new URL(url).pathname, init));
  const calls = (): string[] => f.mock.calls.map((c) => `${c[1].method ?? 'GET'} ${new URL(c[0]).pathname}`);
  const writes = (): string[] => calls().filter((c) => !c.startsWith('GET '));
  return { f, calls, writes };
}

function existing(prev: PreviousCard): unknown[] {
  if (prev === 'none') return [{ id: 1, body: 'unrelated' }];
  const body = prev === 'unknown' ? RAW : stampCardState(RAW, prev);
  return [{ id: 1, body: 'unrelated' }, { id: 9, body, ...BOT }];
}

/** A well-behaved API holding `comments`; DELETE removes, POST appends id 50. */
function healthy(comments: unknown[]) {
  let list = [...comments];
  return api((m, p, init) => {
    if (m === 'GET') return json(list);
    if (m === 'DELETE') {
      list = list.filter((c) => ONE((c as { id: number }).id) !== p);
      return json(null, 204);
    }
    if (m === 'POST') {
      list.push({ id: 50, body: String(JSON.parse(String(init.body)).body), ...BOT });
      return json({ id: 50 }, 201);
    }
    return json({ id: 9 });
  });
}

describe('publishDecisionCard — transition table (previous × next → API writes)', () => {
  const POST = `POST ${LIST}`;
  const PATCH = `PATCH ${ONE(9)}`;
  const DELETE = `DELETE ${ONE(9)}`;
  const table: readonly [PreviousCard, CardState, string, readonly string[]][] = [
    ['none', 'in_progress', 'suppressed', []],
    ['none', 'ready', 'created', [POST]],
    ['none', 'needs_human', 'created', [POST]],
    ['in_progress', 'in_progress', 'updated', [PATCH]],
    ['in_progress', 'ready', 'recreated', [DELETE, POST]],
    ['in_progress', 'needs_human', 'recreated', [DELETE, POST]],
    ['ready', 'in_progress', 'updated', [PATCH]],
    ['ready', 'ready', 'updated', [PATCH]],
    ['ready', 'needs_human', 'recreated', [DELETE, POST]],
    ['needs_human', 'in_progress', 'updated', [PATCH]],
    ['needs_human', 'ready', 'recreated', [DELETE, POST]],
    ['needs_human', 'needs_human', 'updated', [PATCH]],
    ['unknown', 'in_progress', 'updated', [PATCH]],
    ['unknown', 'ready', 'recreated', [DELETE, POST]],
    ['unknown', 'needs_human', 'recreated', [DELETE, POST]],
  ];

  it.each(table)('previous %s → %s: %s', async (prev, next, status, writes) => {
    const a = healthy(existing(prev));
    const r = await publishDecisionCard(CTX, stampCardState(RAW, next), next, a.f);
    expect(r.status).toBe(status);
    expect(a.writes()).toEqual(writes);
  });

  it('covers every pair exactly once', () => {
    const prevs: PreviousCard[] = ['none', 'unknown', ...CARD_STATES];
    expect(new Set(table.map(([p, n]) => `${p}>${n}`)).size).toBe(prevs.length * CARD_STATES.length);
  });

  it('the body that is posted carries the new state', async () => {
    const a = healthy(existing('in_progress'));
    await publishDecisionCard(CTX, stampCardState(RAW, 'ready'), 'ready', a.f);
    const post = a.f.mock.calls.find((c) => c[1].method === 'POST');
    expect(JSON.parse(String(post?.[1].body)).body).toBe(stampCardState(RAW, 'ready'));
  });

  it('a marker comment by another author is neither read as the previous card nor deleted', async () => {
    const forged = { id: 3, body: stampCardState(RAW, 'ready'), user: { login: 'attacker' } };
    const a = healthy([forged]);
    const r = await publishDecisionCard(CTX, stampCardState(RAW, 'ready'), 'ready', a.f);
    expect(r).toEqual({ status: 'created', id: 50 });
    expect(a.writes()).toEqual([POST]);
  });

  it('uses a scan handed in by the caller instead of listing again', async () => {
    const a = healthy([]);
    const scan = { candidates: [{ id: 9, body: stampCardState(RAW, 'ready'), sha: null }], complete: true };
    const r = await publishDecisionCard(CTX, stampCardState(RAW, 'ready'), 'ready', a.f, scan);
    expect(r).toEqual({ status: 'updated', id: 9 });
    expect(a.calls()).toEqual([PATCH]);
  });
});

describe('publishDecisionCard — never two cards, never a silent loss', () => {
  const ready = stampCardState(RAW, 'ready');
  const prevInProgress = [{ id: 9, body: stampCardState(RAW, 'in_progress'), ...BOT }];

  it('recreate removes every one of our cards before the single POST', async () => {
    const a = healthy([
      { id: 9, body: stampCardState(RAW, 'in_progress'), ...BOT },
      { id: 12, body: RAW, ...BOT },
    ]);
    const r = await publishDecisionCard(CTX, ready, 'ready', a.f);
    expect(r).toEqual({ status: 'recreated', id: 50 });
    expect(a.writes()).toEqual([`DELETE ${ONE(9)}`, `DELETE ${ONE(12)}`, `POST ${LIST}`]);
  });

  it('a DELETE answered 404 counts as removed (the card is already gone)', async () => {
    const a = api((m) => (m === 'GET' ? json(prevInProgress) : m === 'DELETE' ? json({}, 404) : json({ id: 51 }, 201)));
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toEqual({ status: 'recreated', id: 51 });
  });

  it('DELETE refused (403): the old card is overwritten in place — no POST, still one card', async () => {
    const a = api((m) => (m === 'GET' ? json(prevInProgress) : m === 'DELETE' ? json({}, 403) : json({ id: 9 })));
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toEqual({ status: 'updated', id: 9 });
    expect(a.writes()).toEqual([`DELETE ${ONE(9)}`, `PATCH ${ONE(9)}`]);
  });

  it('DELETE fails with 5xx after retries: no POST is sent and the error surfaces', async () => {
    const a = api((m) => (m === 'GET' ? json(prevInProgress) : json({}, 500)));
    await expect(publishDecisionCard(CTX, ready, 'ready', a.f)).rejects.toMatchObject({ kind: 'server' });
    expect(a.writes().some((c) => c.startsWith('POST'))).toBe(false);
  });

  it('DELETE rate limited: typed rate_limited, no POST', async () => {
    const a = api((m) =>
      m === 'GET' ? json(prevInProgress) : json({}, 403, { 'x-ratelimit-remaining': '0' }),
    );
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toEqual({ status: 'rate_limited' });
    expect(a.writes().some((c) => c.startsWith('POST'))).toBe(false);
  });

  it('create fails after a successful delete: reported as recreate_failed, POST sent once', async () => {
    let deleted = false;
    const a = api((m) => {
      if (m === 'GET') return json(deleted ? [] : prevInProgress);
      if (m === 'DELETE') {
        deleted = true;
        return json(null, 204);
      }
      return json({ message: 'bad gateway' }, 502);
    });
    const r = await publishDecisionCard(CTX, ready, 'ready', a.f);
    expect(r).toMatchObject({ status: 'recreate_failed', kind: 'server' });
    expect(a.writes().filter((c) => c.startsWith('POST'))).toHaveLength(1);
  });

  it('create forbidden after a successful delete is also recreate_failed (the PR now has no card)', async () => {
    const a = api((m) => (m === 'GET' ? json(prevInProgress) : m === 'DELETE' ? json(null, 204) : json({}, 403)));
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toMatchObject({ status: 'recreate_failed', kind: 'forbidden' });
  });

  it('ambiguous create after a delete: a still-listed deleted card is not adopted as the new one', async () => {
    // The list endpoint lags and keeps returning the deleted comment.
    const a = api((m) => (m === 'GET' ? json(prevInProgress) : m === 'DELETE' ? json(null, 204) : json({}, 502)));
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toMatchObject({ status: 'recreate_failed' });
  });

  it('ambiguous create after a delete: the card that landed is adopted (no second POST)', async () => {
    let posted = false;
    const a = api((m) => {
      if (m === 'GET') return json(posted ? [{ id: 60, body: ready, ...BOT }] : prevInProgress);
      if (m === 'DELETE') return json(null, 204);
      posted = true;
      return json({}, 502);
    });
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toEqual({ status: 'recreated', id: 60 });
    expect(a.writes().filter((c) => c.startsWith('POST'))).toHaveLength(1);
  });

  it('incomplete scan with no card found: nothing is created (as before)', async () => {
    const a = healthy([]);
    const r = await publishDecisionCard(CTX, ready, 'ready', a.f, { candidates: [], complete: false });
    expect(r).toEqual({ status: 'skipped', reason: 'scan_incomplete' });
    expect(a.calls()).toEqual([]);
  });

  it('incomplete scan with a card found: overwritten in place, never deleted and re-created', async () => {
    const a = healthy(prevInProgress);
    const scan = { candidates: [{ id: 9, body: stampCardState(RAW, 'in_progress'), sha: null }], complete: false };
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f, scan)).toEqual({ status: 'updated', id: 9 });
    expect(a.writes()).toEqual([`PATCH ${ONE(9)}`]);
  });

  it('in progress with an incomplete scan and no card stays suppressed', async () => {
    const a = healthy([]);
    const r = await publishDecisionCard(CTX, stampCardState(RAW, 'in_progress'), 'in_progress', a.f, { candidates: [], complete: false });
    expect(r).toEqual({ status: 'suppressed' });
  });

  it('in progress never creates a card, even when the existing one refuses the PATCH', async () => {
    const a = api((m) => (m === 'GET' ? json(prevInProgress) : json({}, 404)));
    const r = await publishDecisionCard(CTX, stampCardState(RAW, 'in_progress'), 'in_progress', a.f);
    expect(r).toEqual({ status: 'suppressed' });
    expect(a.writes()).toEqual([`PATCH ${ONE(9)}`]);
  });

  it('same notify state with a vanished card (PATCH 404) falls through to one create', async () => {
    const prev = [{ id: 9, body: ready, ...BOT }];
    const a = api((m) => (m === 'GET' ? json(prev) : m === 'PATCH' ? json({}, 404) : json({ id: 70 }, 201)));
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toEqual({ status: 'created', id: 70 });
  });

  it('fork PR (403 on the list) degrades to forbidden; other list errors throw', async () => {
    const forbidden = api(() => json({}, 403));
    expect(await publishDecisionCard(CTX, ready, 'ready', forbidden.f)).toEqual({ status: 'forbidden' });
    const unauthorized = api(() => json({}, 401));
    await expect(publishDecisionCard(CTX, ready, 'ready', unauthorized.f)).rejects.toMatchObject({ kind: 'unauthorized' });
  });

  it('a transport failure of the create after a delete is reported as recreate_failed', async () => {
    const a = api((m) => {
      if (m === 'GET') return json(prevInProgress);
      if (m === 'DELETE') return json(null, 204);
      throw new TypeError('boom');
    });
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toMatchObject({ status: 'recreate_failed', kind: 'network' });
  });

  it('a transport failure on the in-place edit surfaces as a typed network error (nothing was deleted)', async () => {
    const scan = { candidates: [{ id: 9, body: ready, sha: null }], complete: true };
    const f = vi.fn(async () => {
      throw new TypeError('boom');
    });
    await expect(publishDecisionCard(CTX, ready, 'ready', f, scan)).rejects.toMatchObject({ kind: 'network' });
  });
});
