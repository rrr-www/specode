/**
 * Commands must not swallow failures:
 * - `init` reports a lock-generation failure instead of claiming success;
 * - `resolve-threads` uses the default bot logins only when no config exists —
 *   a config that exists but is invalid is an error, never ignored.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdInit } from '../../src/cli/commands/init.js';
import { cmdResolveThreads } from '../../src/cli/commands/resolve-threads.js';
import { toFailure } from '../../src/cli/errors.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specode-cmd-fail-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('cmdInit — lock generation failure is propagated', () => {
  it('a lock path that cannot be written fails init with code + Why + Fix', async () => {
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
    mkdirSync(join(dir, '.specode.lock.json')); // a directory: the lock cannot be written
    const outcome = await cmdInit({ cwd: dir, force: true });
    expect(outcome.result).toBeUndefined();
    expect(outcome.error).toContain('.specode.lock.json');
    const f = toFailure('init', outcome);
    expect(f.code).toBe('INIT_LOCK_FAILED');
    expect(f.message).toContain('LOCK_WRITE_FAILED');
    expect(f.why.length).toBeGreaterThan(0);
    expect(f.fix).toContain('specode lock');
    expect(f.file).toBe('.specode.lock.json');
    // init does not roll back what it already wrote, and says so
    expect(existsSync(join(dir, 'specode.yaml'))).toBe(true);
    expect(f.why).toContain('specode.yaml');
    expect(statSync(join(dir, '.specode.lock.json')).isDirectory()).toBe(true);
  });

  it('a successful lock is still reported as written', async () => {
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
    const outcome = await cmdInit({ cwd: dir });
    expect(outcome.error).toBeUndefined();
    expect(outcome.result?.written).toContain('.specode.lock.json');
  });
});

describe('cmdResolveThreads — config handling', () => {
  const threads = (login: string): Response =>
    new Response(
      JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              reviewThreads: {
                nodes: [{ id: 'T1', isResolved: false, isOutdated: true, comments: { nodes: [{ author: { login } }] } }],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  const deps = (login: string, calls: string[] = []) => ({
    env: { GITHUB_TOKEN: 't' },
    fetchFn: async (_u: string, init: RequestInit): Promise<Response> => {
      calls.push(String(init.body));
      if (String(init.body).includes('reviewThreads')) return threads(login);
      return new Response(JSON.stringify({ data: { resolveReviewThread: { thread: { id: 'T1' } } } }), { status: 200 });
    },
  });
  const opts = () => ({ cwd: dir, repo: 'o/r', pr: '5' });

  it('no specode.yaml → default bot logins, the command proceeds', async () => {
    const { result, error } = await cmdResolveThreads(opts(), deps('github-actions[bot]'));
    expect(error).toBeUndefined();
    expect(result?.resolved).toEqual(['T1']);
  });

  it('a valid specode.yaml → its factory.botLogins are used', async () => {
    writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\nfactory:\n  botLogins: ["my-bot[bot]"]\n');
    expect((await cmdResolveThreads(opts(), deps('my-bot[bot]'))).result?.resolved).toEqual(['T1']);
    expect((await cmdResolveThreads(opts(), deps('github-actions[bot]'))).result?.resolved).toEqual([]);
  });

  it('a schema-invalid specode.yaml → CONFIG_INVALID, and GitHub is never called', async () => {
    writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nmode: sometimes\nspecPaths: []\n');
    const calls: string[] = [];
    const outcome = await cmdResolveThreads(opts(), deps('github-actions[bot]', calls));
    expect(outcome.result).toBeUndefined();
    const f = toFailure('resolve-threads', outcome);
    expect(f.code).toBe('CONFIG_INVALID');
    expect(f.file).toBe('specode.yaml');
    expect(f.issues?.length).toBeGreaterThan(0);
    expect(f.fix.length).toBeGreaterThan(0);
    expect(calls).toEqual([]);
  });

  it('unparseable YAML → CONFIG_INVALID as well', async () => {
    writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: [unclosed\n  mode: : :\n');
    const calls: string[] = [];
    const outcome = await cmdResolveThreads(opts(), deps('github-actions[bot]', calls));
    expect(outcome.result).toBeUndefined();
    expect(toFailure('resolve-threads', outcome).code).toBe('CONFIG_INVALID');
    expect(calls).toEqual([]);
  });

  it('a specode.yaml that is not a regular file → CONFIG_UNREADABLE', async () => {
    mkdirSync(join(dir, 'specode.yaml'));
    const outcome = await cmdResolveThreads(opts(), deps('github-actions[bot]'));
    expect(outcome.result).toBeUndefined();
    expect(toFailure('resolve-threads', outcome).code).toBe('CONFIG_UNREADABLE');
  });

  it('an explicit --config that does not exist → CONFIG_NOT_FOUND (it was asked for by name)', async () => {
    const outcome = await cmdResolveThreads({ ...opts(), config: 'missing.yaml' }, deps('github-actions[bot]'));
    expect(outcome.result).toBeUndefined();
    expect(toFailure('resolve-threads', outcome).code).toBe('CONFIG_NOT_FOUND');
  });
});
