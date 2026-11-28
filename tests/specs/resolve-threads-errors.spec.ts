/**
 * `resolve-threads` keeps the kind of a GitHub API failure: the failure is
 * rendered as GITHUB_<KIND> with its Why / Fix, not the generic
 * RESOLVE_THREADS_FAILED.
 */
import { describe, expect, it } from 'vitest';
import { cmdResolveThreads } from '../../src/cli/commands/resolve-threads.js';
import { toFailure } from '../../src/cli/errors.js';
import { renderFailure } from '../../src/cli/dispatch.js';
import { errorReportSchema } from '../../src/cli/json-schema.js';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const run = (fetchFn: () => Promise<Response>) =>
  cmdResolveThreads({ cwd: '/nonexistent-specode-dir', repo: 'o/r', pr: '5' }, { fetchFn, env: { GITHUB_TOKEN: 't' } });

describe('cmdResolveThreads — GitHub failures keep their code', () => {
  it('a GraphQL FORBIDDEN is GITHUB_FORBIDDEN with Why and Fix', async () => {
    const outcome = await run(async () =>
      json({ data: { repository: null }, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] }),
    );
    expect(outcome.result).toBeUndefined();
    const f = toFailure('resolve-threads', outcome);
    expect(f.code).toBe('GITHUB_FORBIDDEN');
    expect(f.message).toContain('github: ');
    expect(f.message).toContain('GRAPHQL_FORBIDDEN');
    expect(f.why.length).toBeGreaterThan(0);
    expect(f.fix).toContain('GITHUB_TOKEN');
    expect(outcome.error).toBe(f.message);
  });

  it('HTTP 401 and 404 map to their own codes', async () => {
    expect(toFailure('resolve-threads', await run(async () => json({ message: 'Bad credentials' }, 401))).code).toBe(
      'GITHUB_UNAUTHORIZED',
    );
    expect(toFailure('resolve-threads', await run(async () => json({ message: 'Not Found' }, 404))).code).toBe('GITHUB_NOT_FOUND');
  });

  it('the --json error document carries the specific code', async () => {
    const outcome = await run(async () => json({ message: 'Bad credentials' }, 401));
    const r = renderFailure('resolve-threads', toFailure('resolve-threads', outcome), { json: true, color: false });
    expect(r.code).toBe(2);
    expect(errorReportSchema.parse(JSON.parse(r.stdout))).toMatchObject({
      command: 'resolve-threads',
      ok: false,
      code: 'GITHUB_UNAUTHORIZED',
    });
  });

  it('never reports the generic RESOLVE_THREADS_FAILED for an API error', async () => {
    for (const status of [401, 403, 404, 422]) {
      const f = toFailure('resolve-threads', await run(async () => json({ message: 'x' }, status)));
      expect(f.code, String(status)).toMatch(/^GITHUB_[A-Z_]+$/);
    }
  });
});
