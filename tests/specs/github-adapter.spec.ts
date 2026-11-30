import { describe, expect, it, vi } from 'vitest';
import {
  upsertDecisionCardComment,
  getPrLabels,
  getExistingCardSha,
  listReviewThreads,
  findExistingCard,
  updateCommentBody,
  GithubApiError,
  SPEC_CHANGE_LABEL,
} from '../../src/adapters/github.js';
import type { PrContext } from '../../src/adapters/github.js';

const CTX: PrContext = { owner: 'o', repo: 'r', prNumber: 7, token: 'tk' };
const CARD = '<!-- specode:decision-card:v1 sha:' + 'a'.repeat(40) + ' -->\n## card';
const BOT = { user: { login: 'github-actions[bot]' } };
const HUMAN = { user: { login: 'attacker' } };

function routes(map: Record<string, { status?: number; body: unknown }>) {
  return vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    for (const [pattern, resp] of Object.entries(map)) {
      const [m, p] = pattern.split(' ') as [string, string];
      if ((init.method ?? 'GET') !== m) continue;
      if (u.pathname === p || (p.endsWith('*') && u.pathname.startsWith(p.slice(0, -1)))) {
        return new Response(JSON.stringify(resp.body), {
          status: resp.status ?? 200,
          headers: { 'content-type': 'application/json' },
        });
      }
    }
    return new Response('not found', { status: 404 });
  });
}

describe('upsertDecisionCardComment', () => {
  it('POSTs a new comment when no card exists', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': { body: [{ id: 1, body: 'unrelated' }] },
      'POST /repos/o/r/issues/7/comments': { body: { id: 42 }, status: 201 },
    });
    const r = await upsertDecisionCardComment(CTX, CARD, f);
    expect(r).toEqual({ status: 'created', id: 42 });
  });

  it('PATCHes the existing card comment (single canonical comment)', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': {
        body: [
          { id: 9, body: CARD, ...BOT },
          { id: 10, body: 'other' },
        ],
      },
      'PATCH /repos/o/r/issues/comments/9': { body: { id: 9 } },
    });
    const r = await upsertDecisionCardComment(CTX, CARD, f);
    expect(r).toEqual({ status: 'updated', id: 9 });
    // no POST was made
    expect(f.mock.calls.every((c) => (c[1] as RequestInit).method !== 'POST')).toBe(true);
  });

  it('ignores marker comments not authored by a [bot] account (card spoofing guard)', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': {
        body: [
          { id: 7, body: CARD, ...HUMAN },           // spoofed marker — must not be PATCHed
          { id: 8, body: CARD, ...BOT },             // real card comment
        ],
      },
      'PATCH /repos/o/r/issues/comments/8': { body: { id: 8 } },
    });
    const r = await upsertDecisionCardComment(CTX, CARD, f);
    expect(r).toEqual({ status: 'updated', id: 8 });
  });

  it('POSTs a new card when only human-authored marker comments exist', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': { body: [{ id: 7, body: CARD, ...HUMAN }] },
      'POST /repos/o/r/issues/7/comments': { body: { id: 50 }, status: 201 },
    });
    const r = await upsertDecisionCardComment(CTX, CARD, f);
    expect(r).toEqual({ status: 'created', id: 50 });
  });

  it('retries on 429/5xx then succeeds', async () => {
    let calls = 0;
    const f = vi.fn(async (_url: string, init: RequestInit) => {
      calls++;
      if ((init.method ?? 'GET') === 'GET') {
        return new Response('[]', { status: 200 });
      }
      if (calls < 4) return new Response('rate limited', { status: 429 });
      return new Response('{"id": 5}', { status: 201 });
    });
    const r = await upsertDecisionCardComment(CTX, CARD, f);
    expect(r).toEqual({ status: 'created', id: 5 });
  });

  it('returns forbidden on 403 (fork PR) without throwing', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': { status: 403, body: {} },
    });
    const r = await upsertDecisionCardComment(CTX, CARD, f);
    expect(r).toEqual({ status: 'forbidden' });
  });
});

describe('getPrLabels / getExistingCardSha', () => {
  it('returns label names', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/labels': { body: [{ name: SPEC_CHANGE_LABEL }, { name: 'bug' }] },
    });
    expect(await getPrLabels(CTX, f)).toContain(SPEC_CHANGE_LABEL);
  });
  it('returns [] on API failure (best effort)', async () => {
    const f = routes({ 'GET /repos/o/r/issues/7/labels': { status: 500, body: {} } });
    expect(await getPrLabels(CTX, f)).toEqual([]);
  });
  it('extracts the sha from the existing card comment', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': { body: [{ id: 9, body: CARD, ...BOT }] },
    });
    expect(await getExistingCardSha(CTX, f)).toBe('a'.repeat(40));
  });

  it('ignores human-authored marker comments for staleness too', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': { body: [{ id: 9, body: CARD, ...HUMAN }] },
    });
    expect(await getExistingCardSha(CTX, f)).toBeNull();
  });
  it('returns null when there is no card', async () => {
    const f = routes({ 'GET /repos/o/r/issues/7/comments': { body: [] } });
    expect(await getExistingCardSha(CTX, f)).toBeNull();
  });
});

describe('response validation (Zod)', () => {
  it('throws GithubApiError on a malformed comments body', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': { body: { not: 'an array' } },
    });
    await expect(getExistingCardSha(CTX, f)).rejects.toBeInstanceOf(GithubApiError);
  });
  it('throws GithubApiError on a malformed comment-create body', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': { body: [] },
      'POST /repos/o/r/issues/7/comments': { body: { id: 'oops' }, status: 201 },
    });
    await expect(upsertDecisionCardComment(CTX, CARD, f)).rejects.toBeInstanceOf(GithubApiError);
  });
  it('throws GithubApiError on a malformed GraphQL body', async () => {
    const f = routes({ 'POST /graphql': { body: 'not-an-object' } });
    await expect(listReviewThreads(CTX, f)).rejects.toBeInstanceOf(GithubApiError);
  });
  it('tolerates extra fields in API responses', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/labels': { body: [{ name: 'x', color: 'red', node_id: 'n' }] },
    });
    expect(await getPrLabels(CTX, f)).toEqual(['x']);
  });
});

// ---------- hardening: identity, pagination, error classes ----------

type Handler = (u: URL, init: RequestInit) => Response | Promise<Response>;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
function fetchOf(h: Handler) {
  return vi.fn(async (url: string, init: RequestInit) => h(new URL(url), init));
}
const method = (i: RequestInit): string => i.method ?? 'GET';

describe('card identity', () => {
  it('ignores another bot that echoes the marker and PATCHes only our own card', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': {
        body: [
          { id: 5, body: CARD, user: { login: 'other-ci[bot]' } },
          { id: 8, body: CARD, ...BOT },
        ],
      },
      'PATCH /repos/o/r/issues/comments/8': { body: { id: 8 } },
    });
    expect(await upsertDecisionCardComment(CTX, CARD, f)).toEqual({ status: 'updated', id: 8 });
    expect(f.mock.calls.some((c) => String(c[0]).endsWith('/comments/5'))).toBe(false);
  });

  it('matches a configured bot login instead of the default', async () => {
    const f = routes({
      'GET /repos/o/r/issues/7/comments': {
        body: [
          { id: 8, body: CARD, ...BOT },
          { id: 9, body: CARD, user: { login: 'specode-app[bot]' } },
        ],
      },
      'PATCH /repos/o/r/issues/comments/9': { body: { id: 9 } },
    });
    const r = await upsertDecisionCardComment({ ...CTX, botLogin: 'specode-app[bot]' }, CARD, f);
    expect(r).toEqual({ status: 'updated', id: 9 });
  });

  it('falls through to the next candidate, then creates, when a PATCH is forbidden', async () => {
    const f = fetchOf((_u, i) => {
      if (method(i) === 'GET') return json([{ id: 1, body: CARD, ...BOT }, { id: 2, body: CARD, ...BOT }]);
      if (method(i) === 'PATCH') return json({ message: 'forbidden' }, 403);
      return json({ id: 77 }, 201);
    });
    expect(await upsertDecisionCardComment(CTX, CARD, f)).toEqual({ status: 'created', id: 77 });
    expect(f.mock.calls.filter((c) => method(c[1]) === 'PATCH')).toHaveLength(2);
  });
});

describe('pagination', () => {
  const page = (n: number, from: number) =>
    Array.from({ length: n }, (_, k) => ({ id: from + k, body: 'chatter', user: { login: 'human' } }));

  it('follows the Link header past 500 comments to find the existing card', async () => {
    const f = fetchOf((u, i) => {
      if (method(i) === 'PATCH') return json({ id: 999 });
      const p = Number(u.searchParams.get('page') ?? '1');
      const body = p < 7 ? page(100, p * 100) : [{ id: 999, body: CARD, ...BOT }];
      const link = p < 7 ? { link: `<https://api.github.com${u.pathname}?per_page=100&page=${p + 1}>; rel="next"` } : {};
      return json(body, 200, link);
    });
    expect(await upsertDecisionCardComment(CTX, CARD, f)).toEqual({ status: 'updated', id: 999 });
  });

  it('never follows a Link to another host (token exfiltration guard)', async () => {
    const f = fetchOf(() => json([], 200, { link: '<https://evil.example/x?page=2>; rel="next"' }));
    await expect(getExistingCardSha(CTX, f)).rejects.toMatchObject({ kind: 'malformed' });
    expect(f.mock.calls.every((c) => String(c[0]).startsWith('https://api.github.com/'))).toBe(true);
  });

  it('fails safe at the page cap: no duplicate card is created', async () => {
    const f = fetchOf((u, i) => {
      if (method(i) === 'POST') return json({ id: 1 }, 201);
      const p = Number(u.searchParams.get('page') ?? '1');
      return json(page(100, p * 100), 200, { link: `<https://api.github.com${u.pathname}?page=${p + 1}>; rel="next"` });
    });
    const r = await upsertDecisionCardComment(CTX, CARD, f);
    expect(r).toEqual({ status: 'skipped', reason: 'scan_incomplete' });
    expect(f.mock.calls.some((c) => method(c[1]) === 'POST')).toBe(false);
  });

  it('reads labels across pages', async () => {
    const f = fetchOf((u) =>
      u.searchParams.get('page') === '2'
        ? json([{ name: SPEC_CHANGE_LABEL }])
        : json([{ name: 'a' }], 200, { link: `<https://api.github.com${u.pathname}?per_page=100&page=2>; rel="next"` }),
    );
    expect(await getPrLabels(CTX, f)).toEqual(['a', SPEC_CHANGE_LABEL]);
  });

  it('reads review threads across GraphQL pages', async () => {
    const node = (id: string) => ({ id, isResolved: false, isOutdated: true, comments: { nodes: [{ author: { login: 'x[bot]' } }] } });
    const f = fetchOf(async (_u, i) => {
      const body = JSON.parse(String(i.body)) as { variables: { after: string | null } };
      const second = body.variables.after === 'c1';
      return json({
        data: { repository: { pullRequest: { reviewThreads: {
          nodes: [node(second ? 'T2' : 'T1')],
          pageInfo: { hasNextPage: !second, endCursor: second ? null : 'c1' },
        } } } },
      });
    });
    expect((await listReviewThreads(CTX, f)).map((t) => t.id)).toEqual(['T1', 'T2']);
  });
});

describe('error classification', () => {
  it('reports 403 with x-ratelimit-remaining: 0 as rate-limited, not forbidden', async () => {
    const f = fetchOf(() => json({ message: 'API rate limit exceeded' }, 403, { 'x-ratelimit-remaining': '0' }));
    expect(await upsertDecisionCardComment(CTX, CARD, f)).toEqual({ status: 'rate_limited' });
  });
  it('reports a persistent 429 as rate-limited', async () => {
    const f = fetchOf(() => json({}, 429));
    expect(await upsertDecisionCardComment(CTX, CARD, f)).toEqual({ status: 'rate_limited' });
  });
  it('throws a typed error on 401', async () => {
    const f = fetchOf(() => json({ message: 'Bad credentials' }, 401));
    await expect(upsertDecisionCardComment(CTX, CARD, f)).rejects.toMatchObject({ kind: 'unauthorized', status: 401 });
  });
  it('throws a typed error on 422 from the create call', async () => {
    const f = fetchOf((_u, i) => (method(i) === 'GET' ? json([]) : json({ message: 'body too long' }, 422)));
    await expect(upsertDecisionCardComment(CTX, CARD, f)).rejects.toMatchObject({ kind: 'unprocessable' });
  });
  it('wraps a network failure (after retries) in GithubApiError', async () => {
    const f = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(upsertDecisionCardComment(CTX, CARD, f)).rejects.toMatchObject({ kind: 'network' });
    expect(f).toHaveBeenCalledTimes(3);
  });
  it('wraps a timeout in GithubApiError', async () => {
    const f = vi.fn(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });
    await expect(getPrLabels(CTX, f)).rejects.toMatchObject({ kind: 'timeout' });
  });
  it('wraps HTTP 200 with a non-JSON body as malformed (no raw SyntaxError)', async () => {
    const f = fetchOf(() => new Response('<html>proxy error</html>', { status: 200 }));
    const e = await getExistingCardSha(CTX, f).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GithubApiError);
    expect(e).toMatchObject({ kind: 'malformed' });
  });
  it('updateCommentBody PATCHes a comment by id', async () => {
    const f = routes({ 'PATCH /repos/o/r/issues/comments/3': { body: { id: 3 } } });
    expect(await updateCommentBody(CTX, 3, 'x', f)).toBe(true);
    const g = routes({ 'PATCH /repos/o/r/issues/comments/3': { status: 403, body: {} } });
    expect(await updateCommentBody(CTX, 3, 'x', g)).toBe(false);
  });
  it('findExistingCard returns the card body and sha', async () => {
    const f = routes({ 'GET /repos/o/r/issues/7/comments': { body: [{ id: 9, body: CARD, ...BOT }] } });
    expect(await findExistingCard(CTX, f)).toEqual({ id: 9, body: CARD, sha: 'a'.repeat(40), complete: true });
  });
});

describe('transport', () => {
  it('never follows redirects — the bearer token cannot leak to a redirect target', async () => {
    let seen: RequestInit | undefined;
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      seen = init;
      return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    await getPrLabels(CTX, f);
    expect(seen?.redirect).toBe('manual');
  });
});
