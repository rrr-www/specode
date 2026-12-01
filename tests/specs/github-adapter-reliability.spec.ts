import { describe, expect, it, vi } from 'vitest';
import {
  upsertDecisionCardComment,
  getPrLabels,
  listReviewThreads,
  scanReviewThreads,
  resolveReviewThread,
  GithubApiError,
} from '../../src/adapters/github.js';
import type { PrContext } from '../../src/adapters/github.js';
import { cmdResolveThreads } from '../../src/cli/commands/resolve-threads.js';
import { resolveThreadsView } from '../../src/cli/views-maint.js';

const CTX: PrContext = { owner: 'o', repo: 'r', prNumber: 7, token: 'tk' };
const CARD = '<!-- specode:decision-card:v1 sha:' + 'a'.repeat(40) + ' -->\n## card';
const BOT = { user: { login: 'github-actions[bot]' } };

type Handler = (u: URL, init: RequestInit) => Response | Promise<Response>;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
function fetchOf(h: Handler) {
  return vi.fn(async (url: string, init: RequestInit) => h(new URL(url), init));
}
const method = (i: RequestInit): string => i.method ?? 'GET';
const posts = (f: ReturnType<typeof fetchOf>): number => f.mock.calls.filter((c) => method(c[1]) === 'POST').length;

describe('comment-create POST is never blindly re-sent (single Decision Card)', () => {
  it('502 then 201: the POST is sent once; the card that landed is found by a re-scan', async () => {
    let created = false;
    const f = fetchOf((_u, i) => {
      if (method(i) === 'GET') return json(created ? [{ id: 77, body: CARD, ...BOT }] : []);
      if (!created) {
        created = true; // the server stored the comment but answered 502
        return json({ message: 'bad gateway' }, 502);
      }
      return json({ id: 78 }, 201);
    });
    expect(await upsertDecisionCardComment(CTX, CARD, f)).toEqual({ status: 'created', id: 77 });
    expect(posts(f)).toBe(1);
  });

  it('502 and nothing landed: typed server error, still exactly one POST', async () => {
    const f = fetchOf((_u, i) => (method(i) === 'GET' ? json([]) : json({}, 502)));
    await expect(upsertDecisionCardComment(CTX, CARD, f)).rejects.toMatchObject({ kind: 'server', status: 502 });
    expect(posts(f)).toBe(1);
  });

  it('a network failure on the POST is not retried', async () => {
    const f = fetchOf((_u, i) => {
      if (method(i) === 'GET') return json([]);
      throw new TypeError('socket hang up');
    });
    await expect(upsertDecisionCardComment(CTX, CARD, f)).rejects.toMatchObject({ kind: 'network' });
    expect(posts(f)).toBe(1);
  });

  it('a failing re-scan surfaces the original create error', async () => {
    let gets = 0;
    const f = fetchOf((_u, i) => {
      if (method(i) === 'GET') return ++gets === 1 ? json([]) : json({}, 401);
      return json({}, 502);
    });
    await expect(upsertDecisionCardComment(CTX, CARD, f)).rejects.toMatchObject({ kind: 'server' });
  });

  it('GET is still retried on 5xx', async () => {
    let n = 0;
    const f = fetchOf(() => (++n < 3 ? json({}, 503) : json([{ name: 'x' }])));
    expect(await getPrLabels(CTX, f)).toEqual(['x']);
    expect(f).toHaveBeenCalledTimes(3);
  });
});

const threadsBody = (nodes: unknown[], pageInfo?: unknown) => ({
  data: { repository: { pullRequest: { reviewThreads: { nodes, ...(pageInfo !== undefined ? { pageInfo } : {}) } } } },
});
const node = (id: string, author: unknown) => ({ id, isResolved: false, isOutdated: true, comments: { nodes: [{ author }] } });

describe('GraphQL errors are never read as "no threads"', () => {
  it.each([
    ['FORBIDDEN', 'forbidden', 'GRAPHQL_FORBIDDEN'],
    ['RATE_LIMITED', 'rate_limited', 'GRAPHQL_RATE_LIMITED'],
    ['NOT_FOUND', 'not_found', 'GRAPHQL_NOT_FOUND'],
    ['SOMETHING_NEW', 'graphql', 'GRAPHQL_SOMETHING_NEW'],
  ])('HTTP 200 + errors[%s] throws kind %s / code %s', async (type, kind, code) => {
    const f = fetchOf(() => json({ data: { repository: null }, errors: [{ type, message: 'nope' }] }));
    const e: unknown = await listReviewThreads(CTX, f).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GithubApiError);
    expect(e).toMatchObject({ kind, code });
    expect(e instanceof Error ? e.message : '').toContain(code);
  });

  it('errors without a type still throw (GRAPHQL_ERROR)', async () => {
    const f = fetchOf(() => json({ errors: [{ message: 'Something went wrong' }] }));
    await expect(listReviewThreads(CTX, f)).rejects.toMatchObject({ kind: 'graphql', code: 'GRAPHQL_ERROR' });
  });

  it('a missing pull request without errors is not_found, not []', async () => {
    const f = fetchOf(() => json({ data: { repository: { pullRequest: null } } }));
    await expect(listReviewThreads(CTX, f)).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('resolveReviewThread throws on GraphQL errors', async () => {
    const f = fetchOf(() => json({ data: { resolveReviewThread: null }, errors: [{ type: 'FORBIDDEN', message: 'x' }] }));
    await expect(resolveReviewThread(CTX, 'T1', f)).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('GraphQL POSTs are idempotent and still retried on 5xx', async () => {
    let n = 0;
    const f = fetchOf(() => (++n < 2 ? json({}, 502) : json(threadsBody([]))));
    expect(await listReviewThreads(CTX, f)).toEqual([]);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('cmdResolveThreads reports the error instead of exiting 0 with nothing to do', async () => {
    const fetchFn = async (): Promise<Response> =>
      json({ data: { repository: null }, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] });
    const { result, error } = await cmdResolveThreads({ cwd: '/tmp', repo: 'o/r', pr: '5' }, { fetchFn, env: { GITHUB_TOKEN: 't' } });
    expect(result).toBeUndefined();
    expect(error).toContain('GRAPHQL_FORBIDDEN');
  });
});

describe('review-thread page cap is reported, not silently truncated', () => {
  const endless = () => {
    let n = 0;
    return fetchOf(() => {
      n++;
      return json(threadsBody([node(`T${n}`, { login: 'human' })], { hasNextPage: true, endCursor: `c${n}` }));
    });
  };

  it('scanReviewThreads: complete=false at the cap, true otherwise', async () => {
    const f = endless();
    const scan = await scanReviewThreads(CTX, f);
    expect(scan.complete).toBe(false);
    expect(scan.threads).toHaveLength(20);
    expect(f).toHaveBeenCalledTimes(20);
    const done = await scanReviewThreads(CTX, fetchOf(() => json(threadsBody([]))));
    expect(done).toEqual({ threads: [], complete: true });
  });

  it('cmdResolveThreads flags an incomplete scan in its result', async () => {
    const f = endless();
    const { result } = await cmdResolveThreads({ cwd: '/tmp', repo: 'o/r', pr: '5' }, { fetchFn: f, env: { GITHUB_TOKEN: 't' } });
    expect(result).toMatchObject({ complete: false, resolved: [] });
  });

  it('cmdResolveThreads warns THREADS_SCAN_INCOMPLETE on stderr and the --json report says complete: 0', async () => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const { result } = await cmdResolveThreads({ cwd: '/tmp', repo: 'o/r', pr: '5' }, { fetchFn: endless(), env: { GITHUB_TOKEN: 't' } });
      const warned = spy.mock.calls.map((c) => String(c[0])).join('');
      expect(warned).toContain('THREADS_SCAN_INCOMPLETE');
      expect(warned).toContain('re-run `specode resolve-threads`');
      if (result === undefined) throw new Error('no result');
      expect(JSON.parse(resolveThreadsView.json(result))).toMatchObject({ ok: true, stats: { complete: 0, resolved: 0 } });
      expect(resolveThreadsView.text(result, false).stdout).toContain('scan incomplete');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('GraphQL Bot authors are normalized to the REST `[bot]` login', () => {
  it('Bot → `<login>[bot]` (not doubled); users and missing authors are untouched', async () => {
    const f = fetchOf(() =>
      json(
        threadsBody([
          node('T1', { __typename: 'Bot', login: 'github-actions' }),
          node('T2', { __typename: 'Bot', login: 'specode[bot]' }),
          node('T3', { __typename: 'User', login: 'github-actions' }),
          node('T4', null),
          node('T5', { login: 'legacy[bot]' }),
        ]),
      ),
    );
    expect((await listReviewThreads(CTX, f)).map((t) => t.authorLogin)).toEqual([
      'github-actions[bot]',
      'specode[bot]',
      'github-actions',
      null,
      'legacy[bot]',
    ]);
    const query = String(JSON.parse(String(f.mock.calls[0]?.[1].body)).query);
    expect(query).toContain('__typename');
  });

  it('cmdResolveThreads resolves a GraphQL-shaped bot thread, never a same-named user', async () => {
    const resolved: string[] = [];
    const fetchFn = async (_u: string, init: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init.body)) as { query: string; variables: { threadId?: string } };
      if (body.query.includes('reviewThreads')) {
        return json(
          threadsBody([
            node('T1', { __typename: 'Bot', login: 'github-actions' }),
            node('T2', { __typename: 'User', login: 'github-actions' }),
          ]),
        );
      }
      resolved.push(body.variables.threadId ?? '');
      return json({ data: { resolveReviewThread: { thread: { id: body.variables.threadId } } } });
    };
    const { result } = await cmdResolveThreads({ cwd: '/tmp', repo: 'o/r', pr: '5' }, { fetchFn, env: { GITHUB_TOKEN: 't' } });
    expect(result?.resolved).toEqual(['T1']);
    expect(resolved).toEqual(['T1']);
  });
});

describe('timeouts and rate limits are classified as what they are', () => {
  it('a timeout while reading the body is `timeout`, not `malformed`', async () => {
    const f = fetchOf(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
            },
          }),
          { status: 200 },
        ),
    );
    await expect(getPrLabels(CTX, f)).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('403 + retry-after (secondary rate limit) is rate_limited, not forbidden', async () => {
    const f = fetchOf(() => json({ message: 'You have exceeded a secondary rate limit' }, 403, { 'retry-after': '3600' }));
    expect(await upsertDecisionCardComment(CTX, CARD, f)).toEqual({ status: 'rate_limited' });
    expect(f).toHaveBeenCalledTimes(1); // far beyond the cap: do not wait, do not hammer
  });

  // Fake timers: the waits are asserted exactly, independent of wall-clock speed.
  it('a 429 retry waits for retry-after — not a moment less', async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const f = fetchOf(() => (++n === 1 ? json({}, 429, { 'retry-after': '1' }) : json([{ name: 'x' }])));
      const labels = getPrLabels(CTX, f);
      await vi.advanceTimersByTimeAsync(999);
      expect(f).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await labels).toEqual(['x']);
      expect(f).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a retry-after beyond the cap fails fast instead of blocking the CLI', async () => {
    vi.useFakeTimers();
    try {
      const f = fetchOf(() => json({}, 429, { 'retry-after': '120' }));
      const result = upsertDecisionCardComment(CTX, CARD, f);
      // No timer is armed: the call settles without any fake time passing.
      expect(await result).toEqual({ status: 'rate_limited' });
      expect(vi.getTimerCount()).toBe(0);
      expect(f).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('getPrLabels failure contract (fail-closed either way)', () => {
  it.each([403, 404, 500])('HTTP %i → [] (approval label not visible)', async (status) => {
    expect(await getPrLabels(CTX, fetchOf(() => json({}, status)))).toEqual([]);
  });
  it('network and malformed failures throw a typed error the caller turns into a warning', async () => {
    const net = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(getPrLabels(CTX, net)).rejects.toMatchObject({ kind: 'network' });
    await expect(getPrLabels(CTX, fetchOf(() => json({ not: 'a list' })))).rejects.toMatchObject({ kind: 'malformed' });
  });
});
