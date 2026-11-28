/**
 * After a card POST whose outcome is unknown (5xx, network), the PR is
 * re-scanned to see whether the card landed. Only a card that did not exist
 * before the POST may be adopted: a card that refused its PATCH (still there,
 * old content) or one just deleted must never be reported as `created`.
 * Stubbed fetch only.
 */
import { describe, expect, it, vi } from 'vitest';
import { publishDecisionCard } from '../../src/adapters/github-card.js';
import { upsertDecisionCardComment } from '../../src/adapters/github.js';
import type { PrContext } from '../../src/adapters/github.js';
import { stampCardState } from '../../src/domain/card-notify.js';

const CTX: PrContext = { owner: 'o', repo: 'r', prNumber: 7, token: 'tk' };
const RAW = `<!-- specode:decision-card:v1 sha:${'a'.repeat(40)} -->\n## card\n`;
const BOT = { user: { login: 'github-actions[bot]' } };
const READY = stampCardState(RAW, 'ready');
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

/** Card 9 exists and refuses every PATCH (403); the POST answers 502 and `lands` decides whether it was stored as 50. */
function api(lands: boolean) {
  const list: { id: number; body: string; user: { login: string } }[] = [{ id: 9, body: READY, ...BOT }];
  const f = vi.fn(async (_url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    if (method === 'GET') return json(list);
    if (method === 'PATCH') return json({ message: 'Forbidden' }, 403);
    if (method === 'POST') {
      if (lands && !list.some((c) => c.id === 50)) list.push({ id: 50, body: String(JSON.parse(String(init.body)).body), ...BOT });
      return json({ message: 'bad gateway' }, 502);
    }
    return json(null, 204);
  });
  const posts = (): number => f.mock.calls.filter((c) => c[1].method === 'POST').length;
  return { f, posts };
}

describe('create confirmation never adopts a card that existed before the POST', () => {
  it('publish: a refused (still present) card is not adopted after an ambiguous POST — the error stands', async () => {
    const a = api(false);
    await expect(publishDecisionCard(CTX, READY, 'ready', a.f)).rejects.toMatchObject({ kind: 'server' });
    expect(a.posts()).toBe(1);
  });

  it('publish: the card the POST really created is adopted', async () => {
    const a = api(true);
    expect(await publishDecisionCard(CTX, READY, 'ready', a.f)).toEqual({ status: 'created', id: 50 });
    expect(a.posts()).toBe(1);
  });

  it('upsert: same rule on the legacy path', async () => {
    const missing = api(false);
    await expect(upsertDecisionCardComment(CTX, RAW, missing.f)).rejects.toMatchObject({ kind: 'server' });
    expect(missing.posts()).toBe(1);
    const landed = api(true);
    expect(await upsertDecisionCardComment(CTX, RAW, landed.f)).toEqual({ status: 'created', id: 50 });
    expect(landed.posts()).toBe(1);
  });
});

/** No card before the POST; while it is in flight `other` (if any) is posted by a concurrent run, and `ours` decides whether this POST was stored. */
function race(other: string | null, ours: string | null) {
  const list: { id: number; body: string; user: { login: string } }[] = [];
  const f = vi.fn(async (_url: string, init: RequestInit) => {
    if ((init.method ?? 'GET') !== 'POST') return json(list);
    if (other !== null) list.push({ id: 60, body: other, ...BOT });
    if (ours !== null) list.push({ id: 61, body: ours, ...BOT });
    return json({ message: 'bad gateway' }, 502);
  });
  return f;
}

describe('create confirmation adopts only a card carrying the body this POST sent', () => {
  const OTHER = `<!-- specode:decision-card:v1 sha:${'b'.repeat(40)} -->\n## another run\n`;

  it('a card another run posted meanwhile (different body) is not adopted — the error stands', async () => {
    await expect(publishDecisionCard(CTX, READY, 'ready', race(OTHER, null))).rejects.toMatchObject({ kind: 'server' });
    await expect(upsertDecisionCardComment(CTX, RAW, race(OTHER, null))).rejects.toMatchObject({ kind: 'server' });
  });

  it('our own body landed next to another run’s card → ours is adopted', async () => {
    expect(await publishDecisionCard(CTX, READY, 'ready', race(OTHER, READY))).toEqual({ status: 'created', id: 61 });
    expect(await upsertDecisionCardComment(CTX, RAW, race(OTHER, RAW))).toEqual({ status: 'created', id: 61 });
  });

  it('line endings and trailing whitespace GitHub may rewrite do not block the match', async () => {
    const stored = `${READY.replace(/\n/g, '  \r\n')}\n\n`;
    expect(await publishDecisionCard(CTX, READY, 'ready', race(null, stored))).toEqual({ status: 'created', id: 61 });
  });
});
