/**
 * Decision Card publishing — hardening found by independent review:
 * a card is recognised only by a marker line at the very start of the body,
 * a failed DELETE never leaves an outdated card behind, duplicates are
 * cleaned on every path, and the result says how many cards remain.
 * Stubbed fetch only; API call sequences are asserted.
 */
import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { publishDecisionCard } from '../../src/adapters/github-card.js';
import { getExistingCardSha, scanCardComments, upsertDecisionCardComment } from '../../src/adapters/github.js';
import type { PrContext } from '../../src/adapters/github.js';
import { CARD_STATES, stampCardState } from '../../src/domain/card-notify.js';
import type { CardState } from '../../src/domain/card-notify.js';

const CTX: PrContext = { owner: 'o', repo: 'r', prNumber: 7, token: 'tk' };
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const MARKER = `<!-- specode:decision-card:v1 sha:${SHA_A} -->`;
const RAW = `${MARKER}\n## card\n`;
const BOT = { user: { login: 'github-actions[bot]' } };
const LIST = '/repos/o/r/issues/7/comments';
const ONE = (id: number) => `/repos/o/r/issues/comments/${id}`;
const card = (id: number, state: CardState | null) => ({ id, body: state === null ? RAW : stampCardState(RAW, state), ...BOT });

interface Stored {
  id: number;
  body: string;
  user?: { login: string };
}
type Override = (method: string, path: string) => Response | undefined;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers });

/** In-memory issue comments; `override` answers a call instead of the store. POST appends id 50. */
function store(initial: readonly Stored[], override: Override = () => undefined, poster = BOT.user.login) {
  let list = initial.map((c) => ({ ...c }));
  const f = vi.fn(async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    const path = new URL(url).pathname;
    const forced = override(method, path);
    if (forced !== undefined) return forced;
    if (method === 'GET') return json(list);
    if (method === 'DELETE') {
      list = list.filter((c) => ONE(c.id) !== path);
      return json(null, 204);
    }
    const body = String(JSON.parse(String(init.body)).body);
    if (method === 'POST') {
      list.push({ id: 50, body, user: { login: poster } });
      return json({ id: 50, user: { login: poster } }, 201);
    }
    list = list.map((c) => (ONE(c.id) === path ? { ...c, body } : c));
    return json({ id: 0 });
  });
  const writes = (): string[] =>
    f.mock.calls.map((c) => `${c[1].method ?? 'GET'} ${new URL(c[0]).pathname}`).filter((c) => !c.startsWith('GET '));
  /** Writes with ghFetch retries of the same call collapsed. */
  const distinct = (): string[] => writes().filter((c, i, all) => c !== all[i - 1]);
  return { f, writes, distinct, comments: () => list };
}

describe('card identity: the marker must be the first line of the body', () => {
  const quote = { id: 3, body: `Thanks for the PR titled: ${MARKER} hi`, ...BOT };

  it('a same-author comment that only quotes the marker survives a recreate; the real card is replaced', async () => {
    const a = store([quote, card(9, 'ready')]);
    const next = stampCardState(RAW, 'needs_human');
    expect(await publishDecisionCard(CTX, next, 'needs_human', a.f)).toEqual({ status: 'recreated', id: 50 });
    expect(a.writes()).toEqual([`DELETE ${ONE(9)}`, `POST ${LIST}`]);
    expect(a.comments().find((c) => c.id === 3)?.body).toBe(quote.body);
  });

  it('a quoting comment alone is not a previous card: one card is created, nothing is edited', async () => {
    const a = store([quote]);
    expect(await publishDecisionCard(CTX, stampCardState(RAW, 'ready'), 'ready', a.f)).toEqual({ status: 'created', id: 50 });
    expect(a.writes()).toEqual([`POST ${LIST}`]);
  });

  it('the legacy upsert path does not overwrite a quoting comment either', async () => {
    const a = store([quote]);
    expect(await upsertDecisionCardComment(CTX, RAW, a.f)).toEqual({ status: 'created', id: 50 });
    expect(a.writes()).toEqual([`POST ${LIST}`]);
  });

  it('the previous SHA is never read from a quoting comment, even when it is the oldest', async () => {
    const real = { id: 9, body: `<!-- specode:decision-card:v1 sha:${SHA_B} -->\n## card\n`, ...BOT };
    expect(await getExistingCardSha(CTX, store([quote, real]).f)).toBe(SHA_B);
    expect(await getExistingCardSha(CTX, store([quote]).f)).toBeNull();
  });

  it.each([
    ['text after the marker on line 1', `${MARKER} hi\n## card\n`],
    ['leading whitespace', ` ${MARKER}\n## card\n`],
    ['leading blank line', `\n${MARKER}\n## card\n`],
    ['a first-line marker without a valid SHA, a valid one below', `<!-- specode:decision-card:v1 sha:zz -->\n${MARKER}\n`],
    ['another marker version', `<!-- specode:decision-card:v10 sha:${SHA_A} -->\n`],
  ])('not a card: %s', async (_name, body) => {
    expect((await scanCardComments(CTX, store([{ id: 3, body, ...BOT }]).f)).candidates).toEqual([]);
  });

  it.each([
    ['a card posted by an older version (no state line)', RAW],
    ['a stamped card', stampCardState(RAW, 'ready')],
    ['CRLF line endings', RAW.replace(/\n/g, '\r\n')],
    ['a 64-hex SHA', `<!-- specode:decision-card:v1 sha:${'c'.repeat(64)} -->\n## card\n`],
    ['the marker line alone', MARKER],
  ])('still a card: %s', async (_name, body) => {
    const scan = await scanCardComments(CTX, store([{ id: 3, body, ...BOT }]).f);
    expect(scan.candidates.map((c) => c.id)).toEqual([3]);
    expect(scan.candidates[0]?.sha).not.toBeNull();
  });

  it('the SHA comes from the first line, not from a marker further down', async () => {
    const body = `${MARKER}\n## card\n<!-- specode:decision-card:v1 sha:${SHA_B} -->\n`;
    expect((await scanCardComments(CTX, store([{ id: 3, body, ...BOT }]).f)).candidates[0]?.sha).toBe(SHA_A);
  });

  it('PBT: a comment with the marker anywhere but the start is never a candidate, deleted or overwritten', async () => {
    const prefix = fc.string({ minLength: 1, maxLength: 40 }).filter((s) => !s.startsWith('<!--'));
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(prefix, fc.string({ maxLength: 20 }), fc.constantFrom<CardState | null>(null, ...CARD_STATES)), { minLength: 1, maxLength: 3 }),
        fc.constantFrom<CardState | null | 'none'>('none', null, ...CARD_STATES),
        fc.constantFrom<CardState>(...CARD_STATES),
        fc.boolean(),
        async (quotes, real, next, realFirst) => {
          const decoys: Stored[] = quotes.map(([pre, post, st], i) => ({
            id: 100 + i,
            body: `${pre}${st === null ? RAW : stampCardState(RAW, st)}${post}`,
            ...BOT,
          }));
          const own: Stored[] = real === 'none' ? [] : [card(9, real)];
          const a = store(realFirst ? [...own, ...decoys] : [...decoys, ...own]);
          const scan = await scanCardComments(CTX, a.f);
          expect(scan.candidates.map((c) => c.id)).toEqual(own.map((c) => c.id));
          await publishDecisionCard(CTX, stampCardState(RAW, next), next, a.f);
          for (const d of decoys) {
            expect(a.writes().filter((w) => w.endsWith(ONE(d.id)))).toEqual([]);
            expect(a.comments().find((c) => c.id === d.id)?.body).toBe(d.body);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe('recreate: a card that cannot be deleted is overwritten, never left outdated', () => {
  const next = stampCardState(RAW, 'needs_human');

  it('DELETE 500: the old card is PATCHed with the new content, no POST', async () => {
    const a = store([card(9, 'ready')], (m) => (m === 'DELETE' ? json({}, 500) : undefined));
    const r = await publishDecisionCard(CTX, next, 'needs_human', a.f);
    expect(r).toMatchObject({ status: 'updated', id: 9, notes: [{ code: 'delete_failed', kind: 'server' }] });
    expect(a.distinct()).toEqual([`DELETE ${ONE(9)}`, `PATCH ${ONE(9)}`]);
    expect(a.comments()).toEqual([{ ...card(9, 'ready'), body: next }]);
  });

  it('DELETE transport failure: same — overwritten in place, no POST', async () => {
    const a = store([card(9, 'ready')], (m) => {
      if (m === 'DELETE') throw new TypeError('socket hang up');
      return undefined;
    });
    const r = await publishDecisionCard(CTX, next, 'needs_human', a.f);
    expect(r).toMatchObject({ status: 'updated', id: 9, notes: [{ code: 'delete_failed', kind: 'network' }] });
    expect(a.writes().some((w) => w.startsWith('POST'))).toBe(false);
    expect(a.comments()[0]?.body).toBe(next);
  });

  it('two cards, first deleted, second DELETE 500: the survivor is overwritten and reported as the one card', async () => {
    const a = store([card(9, 'in_progress'), card(12, null)], (m, p) => (m === 'DELETE' && p === ONE(12) ? json({}, 500) : undefined));
    const r = await publishDecisionCard(CTX, next, 'needs_human', a.f);
    expect(r).toMatchObject({ status: 'updated', id: 12, notes: [{ code: 'delete_failed', kind: 'server' }] });
    expect(a.distinct()).toEqual([`DELETE ${ONE(9)}`, `DELETE ${ONE(12)}`, `PATCH ${ONE(12)}`]);
    expect(a.comments().map((c) => c.body)).toEqual([next]);
  });

  it('two cards, first deleted, second can be neither deleted nor overwritten: one outdated card remains', async () => {
    const a = store([card(9, 'in_progress'), card(12, null)], (m, p) => (p === ONE(12) && m !== 'GET' ? json({}, 500) : undefined));
    const r = await publishDecisionCard(CTX, next, 'needs_human', a.f);
    expect(r).toMatchObject({ status: 'recreate_failed', kind: 'server', step: 'overwrite', remaining: 1 });
    expect(a.writes().some((w) => w.startsWith('POST'))).toBe(false);
  });

  it('every card deleted, POST fails: no card remains', async () => {
    const a = store([card(9, 'in_progress'), card(12, null)], (m) => (m === 'POST' ? json({}, 403) : undefined));
    const r = await publishDecisionCard(CTX, next, 'needs_human', a.f);
    expect(r).toMatchObject({ status: 'recreate_failed', kind: 'forbidden', step: 'create', remaining: 0 });
  });

  it('one card deleted, one refused (403) and its PATCH refused too, POST fails: one outdated card remains', async () => {
    const a = store([card(9, 'in_progress'), card(12, null)], (m, p) =>
      (p === ONE(12) && m !== 'GET') || m === 'POST' ? json({}, 403) : undefined,
    );
    const r = await publishDecisionCard(CTX, next, 'needs_human', a.f);
    expect(r).toMatchObject({ status: 'recreate_failed', step: 'create', remaining: 1 });
  });
});

describe('duplicate cards are removed on the in-place paths too', () => {
  it.each<[CardState, CardState]>([
    ['ready', 'ready'],
    ['needs_human', 'needs_human'],
    ['ready', 'in_progress'],
    ['in_progress', 'in_progress'],
  ])('previous %s → %s with two cards: first PATCHed, second DELETEd', async (prev, next) => {
    const a = store([card(9, prev), card(12, prev)]);
    expect(await publishDecisionCard(CTX, stampCardState(RAW, next), next, a.f)).toEqual({ status: 'updated', id: 9 });
    expect(a.writes()).toEqual([`PATCH ${ONE(9)}`, `DELETE ${ONE(12)}`]);
  });

  it('a duplicate that cannot be deleted (500) is a note; the update still succeeds', async () => {
    const a = store([card(9, 'ready'), card(12, 'ready'), card(13, 'ready')], (m) => (m === 'DELETE' ? json({}, 500) : undefined));
    const r = await publishDecisionCard(CTX, stampCardState(RAW, 'ready'), 'ready', a.f);
    expect(r).toEqual({ status: 'updated', id: 9, notes: [{ code: 'duplicates_left', count: 2 }] });
    // The API is failing: the clean-up stops at the first failed DELETE.
    expect(a.distinct()).toEqual([`PATCH ${ONE(9)}`, `DELETE ${ONE(12)}`]);
  });

  it('a duplicate whose DELETE is refused (403) is counted, later ones are still removed', async () => {
    const a = store([card(9, 'ready'), card(12, 'ready'), card(13, 'ready')], (m, p) => (m === 'DELETE' && p === ONE(12) ? json({}, 403) : undefined));
    const r = await publishDecisionCard(CTX, stampCardState(RAW, 'ready'), 'ready', a.f);
    expect(r).toEqual({ status: 'updated', id: 9, notes: [{ code: 'duplicates_left', count: 1 }] });
    expect(a.writes()).toEqual([`PATCH ${ONE(9)}`, `DELETE ${ONE(12)}`, `DELETE ${ONE(13)}`]);
  });

  it('a card whose PATCH is refused is cleaned up once a later card took the update', async () => {
    const a = store([card(9, 'ready'), card(12, 'ready')], (m, p) => (m === 'PATCH' && p === ONE(9) ? json({}, 404) : undefined));
    expect(await publishDecisionCard(CTX, stampCardState(RAW, 'ready'), 'ready', a.f)).toEqual({ status: 'updated', id: 12 });
    expect(a.writes()).toEqual([`PATCH ${ONE(9)}`, `PATCH ${ONE(12)}`, `DELETE ${ONE(9)}`]);
  });

  it('an incomplete scan still never deletes', async () => {
    const a = store([card(9, 'ready'), card(12, 'ready')]);
    const scan = { candidates: [9, 12].map((id) => ({ id, body: stampCardState(RAW, 'ready'), sha: null })), complete: false };
    expect(await publishDecisionCard(CTX, stampCardState(RAW, 'ready'), 'ready', a.f, scan)).toEqual({ status: 'updated', id: 9 });
    expect(a.writes()).toEqual([`PATCH ${ONE(9)}`]);
  });
});

describe('the identity that posted the card is compared with the expected bot login', () => {
  const ready = stampCardState(RAW, 'ready');

  it('a different author yields an author_mismatch note', async () => {
    const a = store([], undefined, 'my-app[bot]');
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toEqual({
      status: 'created',
      id: 50,
      notes: [{ code: 'author_mismatch', expected: 'github-actions[bot]', actual: 'my-app[bot]' }],
    });
  });

  it('also on a recreate', async () => {
    const a = store([card(9, 'in_progress')], undefined, 'octocat');
    const r = await publishDecisionCard(CTX, ready, 'ready', a.f);
    expect(r).toMatchObject({ status: 'recreated', notes: [{ code: 'author_mismatch', actual: 'octocat' }] });
  });

  it('the same login in another case, or the configured botLogin, is no mismatch', async () => {
    expect(await publishDecisionCard(CTX, ready, 'ready', store([], undefined, 'GitHub-Actions[bot]').f)).toEqual({ status: 'created', id: 50 });
    const ctx = { ...CTX, botLogin: 'my-app[bot]' };
    expect(await publishDecisionCard(ctx, ready, 'ready', store([], undefined, 'my-app[bot]').f)).toEqual({ status: 'created', id: 50 });
  });

  it.each([
    ['no user', { id: 50 }],
    ['null user', { id: 50, user: null }],
    ['a non-string login', { id: 50, user: { login: 5 } }],
    ['a login that is not a GitHub login', { id: 50, user: { login: 'x\n::error::y' } }],
  ])('%s in the create response: the card is created, no note, nothing re-sent', async (_n, response) => {
    const a = store([], (m) => (m === 'POST' ? json(response, 201) : undefined));
    expect(await publishDecisionCard(CTX, ready, 'ready', a.f)).toEqual({ status: 'created', id: 50 });
    expect(a.writes()).toEqual([`POST ${LIST}`]);
  });

  it('the legacy upsert result keeps its shape', async () => {
    expect(await upsertDecisionCardComment(CTX, RAW, store([], undefined, 'octocat').f)).toEqual({ status: 'created', id: 50 });
  });
});
