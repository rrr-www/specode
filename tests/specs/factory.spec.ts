import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import {
  botResolveYml,
  mergeQueueYml,
  tier0AutomergeYml,
  workflowYml,
} from '../../src/templates/workflow.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selectThreadsToResolve } from '../../src/domain/bot-threads.js';
import type { ReviewThread } from '../../src/domain/bot-threads.js';
import { parseConfig } from '../../src/domain/config.js';
import { cmdInit } from '../../src/cli/commands/init.js';
import { cmdResolveThreads } from '../../src/cli/commands/resolve-threads.js';

const thread = (overrides: Partial<ReviewThread> = {}): ReviewThread => ({
  id: 'T1',
  isResolved: false,
  isOutdated: true,
  authorLogin: 'github-actions[bot]',
  ...overrides,
});

const BOTS = ['github-actions[bot]', 'specode[bot]'];

// ---------- selectThreadsToResolve ----------

describe('selectThreadsToResolve', () => {
  it('resolves outdated unresolved bot threads only', () => {
    const threads = [
      thread({ id: 'a' }),                                  // resolve
      thread({ id: 'b', isResolved: true }),                // already resolved
      thread({ id: 'c', authorLogin: 'human' }),            // not a bot
      thread({ id: 'd', isOutdated: false }),               // still current
      thread({ id: 'e', authorLogin: 'specode[bot]' }),    // resolve
    ];
    const ids = selectThreadsToResolve(threads, BOTS).map((t) => t.id);
    expect(ids.sort()).toEqual(['a', 'e']);
  });

  it('returns empty when nothing is outdated', () => {
    expect(
      selectThreadsToResolve([thread({ isOutdated: false })], BOTS),
    ).toEqual([]);
  });

  it('never resolves threads authored by non-[bot] logins, even when configured', () => {
    // A tampered specode.yaml could list a human — human threads stay untouchable.
    const threads = [thread({ id: 'x', authorLogin: 'maintainer' })];
    expect(selectThreadsToResolve(threads, ['maintainer'])).toEqual([]);
  });
});

// ---------- config: factory ----------

describe('config: factory', () => {
  it('defaults botLogins and tier0AutoMerge', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(res.ok && res.value.factory.tier0AutoMerge).toBe(false);
    expect(res.ok && res.value.factory.botLogins).toContain('github-actions[bot]');
  });
  it('parses explicit factory config', () => {
    const res = parseConfig(
      'version: 1\nspecPaths: ["tests/**"]\nfactory:\n  tier0AutoMerge: true\n  botLogins: ["mybot[bot]"]\n',
    );
    expect(res.ok && res.value.factory.tier0AutoMerge).toBe(true);
    expect(res.ok && res.value.factory.botLogins).toEqual(['mybot[bot]']);
  });
});

// ---------- PBT ----------

describe('PBT', () => {
  it('never selects resolved, human, or fresh threads', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            id: fc.string(),
            isResolved: fc.boolean(),
            isOutdated: fc.boolean(),
            authorLogin: fc.constantFrom('github-actions[bot]', 'human', null),
          }),
          { maxLength: 10 },
        ),
        (threads) => {
          const picked = selectThreadsToResolve(threads, BOTS);
          return picked.every(
            (t) => !t.isResolved && t.isOutdated && t.authorLogin !== null && BOTS.includes(t.authorLogin),
          );
        },
      ),
    );
  });
});

// ---------- init --factory ----------

describe('cmdInit --factory', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'specode-factory-'));
    writeFileSync(join(dir, 'package.json'), '{}');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('writes merge-queue, bot-resolve, and tier0-automerge workflows', async () => {
    const { result, error } = await cmdInit({ cwd: dir, greenfield: true, factory: true });
    expect(error).toBeUndefined();
    for (const w of [
      '.github/workflows/specode-merge-queue.yml',
      '.github/workflows/specode-bot-resolve.yml',
      '.github/workflows/specode-tier0-automerge.yml',
    ]) {
      expect(result!.written).toContain(w);
      expect(readFileSync(join(dir, w), 'utf8').length).toBeGreaterThan(100);
    }
    const yml = readFileSync(join(dir, '.github/workflows/specode-merge-queue.yml'), 'utf8');
    expect(yml).toContain('merge_group');
    const auto = readFileSync(join(dir, '.github/workflows/specode-tier0-automerge.yml'), 'utf8');
    expect(auto).toContain('tier0');
    const cfg = readFileSync(join(dir, 'specode.yaml'), 'utf8');
    expect(cfg).toContain('factory');
  });

  it('pins generated workflows to a fixed specode version (no floating @latest)', async () => {
    const { error } = await cmdInit({ cwd: dir, greenfield: true, factory: true, force: true });
    expect(error).toBeUndefined();
    for (const w of [
      '.github/workflows/specode.yml',
      '.github/workflows/specode-merge-queue.yml',
      '.github/workflows/specode-bot-resolve.yml',
      '.github/workflows/specode-tier0-automerge.yml',
    ]) {
      const yml = readFileSync(join(dir, w), 'utf8');
      expect(yml, w).not.toContain('@latest');
      expect(yml, w).toMatch(/specode@\d+\.\d+\.\d+/);
    }
  });
});

// ---------- cmdResolveThreads ----------

const TOKEN_ARGV_WARNING =
  'warning: --token puts the token in argv, where other processes and shell history can read it — set GITHUB_TOKEN instead.\n';

/** Run `fn` with process.stderr.write captured (nothing reaches the real stderr). */
async function captureStderr<T>(fn: () => Promise<T>): Promise<{ stderr: string[]; value: T }> {
  const stderr: string[] = [];
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation((s: string | Uint8Array) => {
    stderr.push(String(s));
    return true;
  });
  try {
    return { stderr, value: await fn() };
  } finally {
    spy.mockRestore();
  }
}

describe('cmdResolveThreads', () => {
  it('resolves only eligible threads via injected fetch', async () => {
    const calls: { url: string; body?: string }[] = [];
    const fetchFn = async (url: string, init: RequestInit): Promise<Response> => {
      calls.push({ url, ...(init.body !== undefined ? { body: String(init.body) } : {}) });
      if (String(init.body).includes('reviewThreads')) {
        return new Response(
          JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: {
                    nodes: [
                      { id: 'T1', isResolved: false, isOutdated: true, comments: { nodes: [{ author: { login: 'github-actions[bot]' } }] } },
                      { id: 'T2', isResolved: false, isOutdated: true, comments: { nodes: [{ author: { login: 'human' } }] } },
                      { id: 'T3', isResolved: true, isOutdated: true, comments: { nodes: [{ author: { login: 'github-actions[bot]' } }] } },
                    ],
                  },
                },
              },
            },
          }),
        );
      }
      return new Response(JSON.stringify({ data: { resolveReviewThread: { thread: { id: 'T1' } } } }));
    };
    // `--token` warns on stderr: capture it so the run stays quiet, and pin it.
    const { stderr, value } = await captureStderr(() =>
      cmdResolveThreads({ cwd: '/tmp', repo: 'o/r', pr: '5', token: 'x' }, { fetchFn }),
    );
    const { result, error } = value;
    expect(stderr).toEqual([TOKEN_ARGV_WARNING]);
    expect(error).toBeUndefined();
    expect(result!.resolved).toEqual(['T1']);
    expect(result!.skipped).toBe(2);
    const mutations = calls.filter((c) => c.body?.includes('resolveReviewThread'));
    expect(mutations).toHaveLength(1);
  });

  it('errors without PR context', async () => {
    const { result, error } = await cmdResolveThreads({ cwd: '/tmp' }, {});
    expect(result).toBeUndefined();
    expect(error).toContain('GITHUB_TOKEN');
  });
});

// ---------- generated workflows: permissions, triggers, history ----------

describe('workflow templates', () => {
  const all = { workflowYml: workflowYml(), mergeQueueYml: mergeQueueYml(), botResolveYml: botResolveYml(), tier0AutomergeYml: tier0AutomergeYml() };
  const load = (y: string) => parseYaml(y) as {
    on: Record<string, { types?: string[] }>;
    permissions: Record<string, string>;
    jobs: Record<string, { steps: { uses?: string; with?: Record<string, unknown>; env?: Record<string, string>; run?: string }[] }>;
  };

  it('every template parses as YAML with jobs and explicit permissions', () => {
    for (const [name, y] of Object.entries(all)) {
      const wf = load(y);
      expect(Object.keys(wf.jobs).length, name).toBeGreaterThan(0);
      expect(wf.permissions, name).toBeDefined();
    }
  });

  it('the main workflow can read labels / post the card, and grants nothing unused', () => {
    const wf = load(workflowYml());
    expect(wf.permissions).toEqual({ contents: 'read', issues: 'write', 'pull-requests': 'write' });
  });

  it('re-runs when the spec-change-approved label is added or removed', () => {
    expect(load(workflowYml()).on['pull_request']?.types).toEqual(
      expect.arrayContaining(['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled']),
    );
  });

  it('checks out full history so the PR base commit is present', () => {
    const steps = Object.values(load(workflowYml()).jobs)[0]?.steps ?? [];
    const checkout = steps.find((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['fetch-depth']).toBe(0);
  });

  it('the merge-queue gate diffs against the merge group base SHA', () => {
    const steps = Object.values(load(mergeQueueYml()).jobs)[0]?.steps ?? [];
    // `specode ci`, not the offline `check`: only `ci` can read the queued PR's approval label.
    const gate = steps.find((s) => s.run?.includes(' ci ') === true);
    expect(gate?.env?.['BASE_SHA']).toBe('${{ github.event.merge_group.base_sha }}');
    expect(gate?.run).toContain('--base "${BASE_SHA}"');
    expect(gate?.run).toContain('--all');
    expect(gate?.run).toContain('--no-llm');
    expect(gate?.env?.['GITHUB_TOKEN']).toBe('${{ secrets.GITHUB_TOKEN }}');
    expect(steps.some((s) => s.run?.includes(' check') === true)).toBe(false);
  });
});

describe('cmdInit — lock handling', () => {
  it('does not regenerate an existing lock file without --force', async () => {
    const d = mkdtempSync(join(tmpdir(), 'specode-init-lock-'));
    try {
      mkdirSync(join(d, 'tests'), { recursive: true });
      writeFileSync(join(d, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
      writeFileSync(join(d, '.specode.lock.json'), 'SENTINEL');
      const { result } = await cmdInit({ cwd: d });
      expect(readFileSync(join(d, '.specode.lock.json'), 'utf8')).toBe('SENTINEL');
      expect(result?.skipped).toContain('.specode.lock.json');
      expect(result?.written).not.toContain('.specode.lock.json');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('generated config passes the config schema', async () => {
    const d = mkdtempSync(join(tmpdir(), 'specode-init-cfg-'));
    try {
      writeFileSync(join(d, 'package.json'), '{}');
      await cmdInit({ cwd: d, 'with-ci': true, factory: true });
      const res = parseConfig(readFileSync(join(d, 'specode.yaml'), 'utf8'));
      expect(res.ok).toBe(true);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('cmdResolveThreads — token handling', () => {
  it('warns when the token is passed on the command line and prefers GITHUB_TOKEN', async () => {
    const seen: string[] = [];
    const fetchFn = async (_url: string, init: RequestInit): Promise<Response> => {
      seen.push(String((init.headers as Record<string, string>)['authorization']));
      return new Response(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [] } } } } }));
    };
    const { stderr, value } = await captureStderr(() =>
      cmdResolveThreads(
        { cwd: '/tmp', repo: 'o/r', pr: '5', token: 'flag-token' },
        { fetchFn, env: { GITHUB_TOKEN: 'env-token' } },
      ),
    );
    expect(value.error).toBeUndefined();
    expect(stderr.join('')).toContain('--token puts the token in argv');
    expect(stderr).toEqual([TOKEN_ARGV_WARNING]);
    expect(stderr.join('')).not.toContain('flag-token');
    expect(seen.every((h) => h === 'Bearer env-token')).toBe(true);
  });

  it('does not warn when the token comes from GITHUB_TOKEN only', async () => {
    const fetchFn = async (): Promise<Response> =>
      new Response(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [] } } } } }));
    const { stderr, value } = await captureStderr(() =>
      cmdResolveThreads({ cwd: '/tmp', repo: 'o/r', pr: '5' }, { fetchFn, env: { GITHUB_TOKEN: 'env-token' } }),
    );
    expect(value.error).toBeUndefined();
    expect(stderr).toEqual([]);
  });

  it('rejects an empty owner/repo instead of calling /repos///', async () => {
    const { error } = await cmdResolveThreads({ cwd: '/tmp', pr: '5' }, { env: { GITHUB_TOKEN: 't', GITHUB_REPOSITORY: '/' } });
    expect(error).toContain('Missing PR context');
  });
});
