/**
 * Spec: `resolve-threads` derives the PR number from the GitHub Actions
 * event payload (GITHUB_EVENT_PATH) when --pr is not passed.
 * - a valid event file supplies pull_request.number and the scan runs.
 * - malformed JSON, an unreadable file, or a payload without a pull_request
 *   number all degrade to the coded 'Missing PR context' error.
 * - --pr always wins over the event payload.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cmdResolveThreads } from '../../src/cli/commands/resolve-threads.js';

const dirs: string[] = [];
const eventFile = (content: string): string => {
  const d = mkdtempSync(join(tmpdir(), 'specode-event-'));
  dirs.push(d);
  const p = join(d, 'event.json');
  writeFileSync(p, content);
  return p;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const MISSING = 'Missing PR context';
const run = (
  options: Record<string, string | boolean | undefined>,
  env: Record<string, string | undefined>,
  fetchFn: (url: string | URL | Request, init?: RequestInit) => Promise<Response>,
) => cmdResolveThreads(options, { env: { GITHUB_TOKEN: 't', ...env }, fetchFn });

describe('resolve-threads PR number from GITHUB_EVENT_PATH', () => {
  it('a valid event file supplies the PR number and the scan runs', async () => {
    let seen = '';
    const fetchFn = async (_u: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen = String(init?.body ?? '');
      return new Response(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } } } } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const outcome = await run({ cwd: '/nonexistent-specode-dir', repo: 'o/r' }, { GITHUB_EVENT_PATH: eventFile('{"pull_request":{"number":7}}') }, fetchFn);
    expect(outcome.error).toBeUndefined();
    expect(outcome.result?.exitCode).toBe(0);
    expect(seen).toContain('"pr":7');
  });

  it('malformed event JSON → Missing PR context', async () => {
    const outcome = await run(
      { cwd: '/nonexistent-specode-dir', repo: 'o/r' },
      { GITHUB_EVENT_PATH: eventFile('{not json') },
      async () => new Response('{}'),
    );
    expect(outcome.error).toContain(MISSING);
  });

  it('an unreadable event file → Missing PR context', async () => {
    const outcome = await run(
      { cwd: '/nonexistent-specode-dir', repo: 'o/r' },
      { GITHUB_EVENT_PATH: '/nonexistent-dir/event.json' },
      async () => new Response('{}'),
    );
    expect(outcome.error).toContain(MISSING);
  });

  it('a payload without pull_request.number → Missing PR context', async () => {
    const outcome = await run(
      { cwd: '/nonexistent-specode-dir', repo: 'o/r' },
      { GITHUB_EVENT_PATH: eventFile('{"push":{}}') },
      async () => new Response('{}'),
    );
    expect(outcome.error).toContain(MISSING);
  });

  it('a non-integer pull_request.number → Missing PR context', async () => {
    const outcome = await run(
      { cwd: '/nonexistent-specode-dir', repo: 'o/r' },
      { GITHUB_EVENT_PATH: eventFile('{"pull_request":{"number":"7"}}') },
      async () => new Response('{}'),
    );
    expect(outcome.error).toContain(MISSING);
  });

  it('--pr wins over the event payload (event never read)', async () => {
    const outcome = await run(
      { cwd: '/nonexistent-specode-dir', repo: 'o/r', pr: '9' },
      { GITHUB_EVENT_PATH: eventFile('{not json') },
      async () =>
        new Response(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } } } } } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    expect(outcome.error).toBeUndefined();
    expect(outcome.result?.exitCode).toBe(0);
  });
});
