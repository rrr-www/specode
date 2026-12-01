/**
 * Tier-0 auto-merge disarm inside `specode ci` (SPECODE_AUTOMERGE_DISARM=on):
 * the live reservation state is read through a Zod-validated GraphQL call, a
 * pure domain rule decides whether it is stale for this run, and only then is
 * the disable mutation sent. A re-run of an old run, a fork pull request, or a
 * reservation armed after the event must never reach the mutation.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { autoMergeDisarmDecision } from '../../src/domain/automerge-disarm.js';
import { disableAutoMerge, getAutoMergeReservation } from '../../src/adapters/github-automerge.js';
import { GithubApiError } from '../../src/adapters/github.js';
import type { FetchFn } from '../../src/adapters/github.js';
import { cmdCi } from '../../src/cli/commands/ci.js';
import { ciView } from '../../src/cli/views-core.js';
import { ciReportSchema } from '../../src/cli/json-schema-reports.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';

const SHA_A = 'a'.repeat(40) as CommitSha;
const SHA_B = 'b'.repeat(40) as CommitSha;
const T0 = Date.parse('2026-01-01T00:00:00Z');
const T1 = Date.parse('2026-01-01T00:01:00Z');

describe('autoMergeDisarmDecision — a disarm fires only on a stale reservation', () => {
  const at = (armedAtMs: number | null, headRefOid: CommitSha = SHA_A): Parameters<typeof autoMergeDisarmDecision>[0] => ({
    armedAtMs,
    headRefOid,
    eventHeadSha: SHA_A,
    eventAtMs: T0,
  });

  it('unarmed → unarmed; the head is irrelevant', () => {
    expect(autoMergeDisarmDecision(at(null))).toBe('unarmed');
    expect(autoMergeDisarmDecision(at(null, SHA_B))).toBe('unarmed');
  });

  it('the PR head moved past this run → head_moved (a newer run owns the disarm)', () => {
    expect(autoMergeDisarmDecision(at(T0 - 1, SHA_B))).toBe('head_moved');
  });

  it('armed for this head but after the event → fresh (a newer run made it)', () => {
    expect(autoMergeDisarmDecision(at(T0))).toBe('fresh');
    expect(autoMergeDisarmDecision(at(T1))).toBe('fresh');
  });

  it('armed before the event for the head this run was started for → disarm', () => {
    expect(autoMergeDisarmDecision(at(T0 - 1))).toBe('disarm');
  });

  it('PBT: disarm iff armed AND head matches AND the arm strictly predates the event', () => {
    const ms = fc.integer({ min: 0, max: 10_000 });
    fc.assert(
      fc.property(fc.option(ms, { nil: null }), ms, ms, fc.boolean(), (armedAtMs, eventAtMs, armDelta, sameHead) => {
        const armed = armedAtMs === null ? null : armedAtMs + armDelta;
        const d = autoMergeDisarmDecision({
          armedAtMs: armed,
          headRefOid: sameHead ? SHA_A : SHA_B,
          eventHeadSha: SHA_A,
          eventAtMs,
        });
        const expected = armed === null ? 'unarmed' : !sameHead ? 'head_moved' : armed >= eventAtMs ? 'fresh' : 'disarm';
        return d === expected;
      }),
    );
  });
});

// ---------- GitHub adapter: the response is Zod-validated before use ----------

const CTX = { owner: 'o', repo: 'r', prNumber: 7, token: 'tk' };
const PR_NODE = 'PR_node_id';

function graphqlFetch(state: unknown, opts: { status?: number; seen?: string[]; mutation?: unknown } = {}): FetchFn {
  return async (_url, init) => {
    opts.seen?.push(String(init.body));
    if (String(init.body).includes('disablePullRequestAutoMerge')) {
      const ok = { data: { disablePullRequestAutoMerge: { pullRequest: { id: PR_NODE } } } };
      return new Response(JSON.stringify(opts.mutation ?? ok));
    }
    return new Response(JSON.stringify(state), { status: opts.status ?? 200 });
  };
}

const armedState = {
  data: {
    repository: {
      pullRequest: { id: PR_NODE, headRefOid: SHA_A, autoMergeRequest: { enabledAt: '2026-01-01T00:00:00Z' } },
    },
  },
};

describe('getAutoMergeReservation / disableAutoMerge', () => {
  it('returns the node id, live head and arm time — all validated', async () => {
    const seen: string[] = [];
    const r = await getAutoMergeReservation(CTX, graphqlFetch(armedState, { seen }));
    expect(r).toEqual({ id: PR_NODE, headRefOid: SHA_A, armedAt: '2026-01-01T00:00:00Z' });
    expect(JSON.parse(seen[0] ?? '{}').variables).toMatchObject({ owner: 'o', repo: 'r', pr: 7 });
  });

  it('autoMergeRequest: null → not armed', async () => {
    const state = { data: { repository: { pullRequest: { id: PR_NODE, headRefOid: SHA_A, autoMergeRequest: null } } } };
    expect((await getAutoMergeReservation(CTX, graphqlFetch(state))).armedAt).toBeNull();
  });

  it.each([
    ['a head SHA that is not hex', { id: PR_NODE, headRefOid: 'not-a-sha', autoMergeRequest: null }],
    ['an enabledAt that is not a timestamp', { id: PR_NODE, headRefOid: SHA_A, autoMergeRequest: { enabledAt: 'soon' } }],
    ['a missing pullRequest id', { headRefOid: SHA_A, autoMergeRequest: null }],
  ])('malformed response: %s → GithubApiError(malformed)', async (_name, pullRequest) => {
    const state = { data: { repository: { pullRequest } } };
    await expect(getAutoMergeReservation(CTX, graphqlFetch(state))).rejects.toMatchObject({
      name: 'GithubApiError',
      kind: 'malformed',
    });
  });

  it('a null pullRequest is not_found; GraphQL errors surface their typed code', async () => {
    await expect(
      getAutoMergeReservation(CTX, graphqlFetch({ data: { repository: { pullRequest: null } } })),
    ).rejects.toMatchObject({ kind: 'not_found' });
    const errors = { errors: [{ type: 'FORBIDDEN', message: 'denied' }] };
    await expect(getAutoMergeReservation(CTX, graphqlFetch(errors))).rejects.toMatchObject({
      kind: 'forbidden',
      code: 'GRAPHQL_FORBIDDEN',
    });
  });

  it('disable posts the node id — never the number — and GraphQL errors throw', async () => {
    const seen: string[] = [];
    await disableAutoMerge(CTX, PR_NODE, graphqlFetch(armedState, { seen }));
    expect(JSON.parse(seen[0] ?? '{}').variables).toEqual({ pr: PR_NODE });
    const errors = { errors: [{ type: 'UNPROCESSABLE', message: 'no auto merge' }] };
    await expect(disableAutoMerge(CTX, PR_NODE, graphqlFetch(armedState, { mutation: errors }))).rejects.toBeInstanceOf(
      GithubApiError,
    );
  });
});

// ---------- `specode ci` wiring ----------

interface Repo {
  readonly dir: string;
  readonly eventPath: string;
  readonly output: string;
}
const dirs: string[] = [];
const CFG = (autoMerge: boolean): string =>
  'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n' +
  'riskTiers:\n  tier1: ["src/**"]\n  tier0: ["docs/**"]\n' +
  'decisionCard:\n  llm: false\n' +
  `factory:\n  tier0AutoMerge: ${autoMerge}\n`;

const EV_AT = '2026-02-02T00:00:00Z';
const ARMED_BEFORE = '2026-02-01T00:00:00Z';
const ARMED_AFTER = '2026-02-02T01:00:00Z';

function makeRepo(
  autoMerge: boolean,
  opts: { fork?: boolean; headRepo?: string; dropUpdatedAt?: boolean } = {},
): Repo {
  const dir = mkdtempSync(join(tmpdir(), 'specode-automerge-'));
  dirs.push(dir);
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'specode.yaml'), CFG(autoMerge));
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']);
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'a.md'), 'hello\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'docs']);
  const head = git(['rev-parse', 'HEAD']);
  const eventPath = `${dir}-ev.json`;
  const pr: Record<string, unknown> = {
    number: 4,
    base: { sha: base },
    head: { sha: head, repo: { fork: opts.fork === true, full_name: opts.headRepo ?? 'o/r' } },
    updated_at: EV_AT,
  };
  if (opts.dropUpdatedAt === true) delete pr['updated_at'];
  writeFileSync(eventPath, JSON.stringify({ pull_request: pr }));
  return { dir, eventPath, output: `${dir}-out.txt` };
}

let on: Repo;
let off: Repo;
let fork: Repo;
let forkInner: Repo;
let noStamp: Repo;
let headSha = '';

beforeAll(() => {
  on = makeRepo(true);
  off = makeRepo(false);
  // A pull request FROM another repository: head.repo.full_name differs.
  fork = makeRepo(true, { fork: true, headRepo: 'ext/f' });
  // A pull request INSIDE a repository that is itself a fork: head.repo.fork
  // is true but full_name still names this repository — the token is writable.
  forkInner = makeRepo(true, { fork: true, headRepo: 'o/r' });
  noStamp = makeRepo(true, { dropUpdatedAt: true });
  headSha = JSON.parse(readFileSync(on.eventPath, 'utf8')).pull_request.head.sha as string;
});
afterAll(() => {
  for (const d of dirs) {
    rmSync(d, { recursive: true, force: true });
    for (const s of ['-ev.json', '-out.txt']) rmSync(`${d}${s}`, { force: true });
  }
});
beforeEach(() => {
  for (const d of dirs) writeFileSync(`${d}-out.txt`, '');
});

function stateFetch(armedAt: string | null, headRefOid: string, opts: { failRead?: number; failWrite?: number } = {}) {
  const calls: string[] = [];
  const fetchFn: FetchFn = async (_url, init) => {
    const body = String(init.body);
    if (body.includes('disablePullRequestAutoMerge')) {
      calls.push('disable');
      if (opts.failWrite !== undefined) return new Response('{"message":"denied"}', { status: opts.failWrite });
      return new Response(JSON.stringify({ data: { disablePullRequestAutoMerge: { pullRequest: { id: PR_NODE } } } }));
    }
    calls.push('state');
    if (opts.failRead !== undefined) return new Response('{"message":"denied"}', { status: opts.failRead });
    const pullRequest = { id: PR_NODE, headRefOid, autoMergeRequest: armedAt === null ? null : { enabledAt: armedAt } };
    return new Response(JSON.stringify({ data: { repository: { pullRequest } } }));
  };
  return { calls, fetchFn };
}

async function runCi(
  r: Repo,
  fetchFn: FetchFn,
  extraEnv: Record<string, string | undefined> = {},
): Promise<{ autoMergeDisarm: string | undefined; warnings: string[] }> {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const env = {
      GITHUB_EVENT_PATH: r.eventPath,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_TOKEN: 't',
      GITHUB_OUTPUT: r.output,
      SPECODE_CI_COMMENT: 'off',
      SPECODE_AUTOMERGE_DISARM: 'on',
      ...extraEnv,
    };
    const { result } = await cmdCi({ cwd: r.dir }, { env, fetchFn });
    return { autoMergeDisarm: result?.autoMergeDisarm, warnings: (result?.warnings ?? []).map((w) => w.code) };
  } finally {
    spy.mockRestore();
  }
}

/** The head SHA of a repo's own event payload (each makeRepo commits anew). */
function headOf(r: Repo): string {
  const ev = JSON.parse(readFileSync(r.eventPath, 'utf8')) as { pull_request: { head: { sha: string } } };
  return ev.pull_request.head.sha;
}

describe('specode ci disarms a stale auto-merge reservation (SPECODE_AUTOMERGE_DISARM=on)', () => {
  it('armed before the event for this head → the disable mutation is sent with the node id', async () => {
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, headSha);
    const r = await runCi(on, fetchFn);
    expect(calls).toEqual(['state', 'disable']);
    expect(r).toEqual({ autoMergeDisarm: 'disarmed', warnings: [] });
  });

  it('the disarm outcome is also a step output — the required check confirms it', async () => {
    const { fetchFn } = stateFetch(ARMED_BEFORE, headSha);
    await runCi(on, fetchFn);
    const lines = readFileSync(on.output, 'utf8').split('\n').filter((l) => l !== '');
    expect(lines).toContain('automerge_disarm=disarmed');
  });

  it('not armed → only the read runs', async () => {
    const { calls, fetchFn } = stateFetch(null, headSha);
    const r = await runCi(on, fetchFn);
    expect(calls).toEqual(['state']);
    expect(r.autoMergeDisarm).toBe('unarmed');
  });

  it.each([
    ['armed after the event', ARMED_AFTER, 'fresh'],
  ] as const)('%s → %s, no mutation', async (_n, armedAt, expected) => {
    const { calls, fetchFn } = stateFetch(armedAt, headSha);
    expect((await runCi(on, fetchFn)).autoMergeDisarm).toBe(expected);
    expect(calls).toEqual(['state']);
  });

  it('the PR head moved → head_moved, no mutation', async () => {
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, SHA_B);
    expect((await runCi(on, fetchFn)).autoMergeDisarm).toBe('head_moved');
    expect(calls).toEqual(['state']);
  });

  it('a pull request from another repository gets no API call at all — outcome fork', async () => {
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, headSha);
    const r = await runCi(fork, fetchFn);
    expect(calls).toEqual([]);
    expect(r).toEqual({ autoMergeDisarm: 'fork', warnings: [] });
  });

  it('a pull request inside a fork repository (fork:true, same full_name) still disarms', async () => {
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, headOf(forkInner));
    const r = await runCi(forkInner, fetchFn);
    expect(calls).toEqual(['state', 'disable']);
    expect(r.autoMergeDisarm).toBe('disarmed');
  });

  it('flag off → the field is absent and no call is made', async () => {
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, headSha);
    const r = await runCi(on, fetchFn, { SPECODE_AUTOMERGE_DISARM: undefined });
    expect(r.autoMergeDisarm).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('factory.tier0AutoMerge: false does not spare a stale reservation — the disarm flag alone decides', async () => {
    // The config only gates NEW reservations; switching the feature off must
    // not strand an old one that could still merge the PR.
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, headOf(off));
    const r = await runCi(off, fetchFn);
    expect(calls).toEqual(['state', 'disable']);
    expect(r.autoMergeDisarm).toBe('disarmed');
  });

  it('no pull_request.updated_at → skipped with a coded warning (the staleness check needs it)', async () => {
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, headSha);
    const r = await runCi(noStamp, fetchFn);
    expect(r).toEqual({ autoMergeDisarm: 'skipped', warnings: ['AUTOMERGE_EVENT_INCOMPLETE'] });
    expect(calls).toEqual([]);
  });

  it('missing GITHUB_TOKEN → skipped with a coded warning', async () => {
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, headSha);
    const r = await runCi(on, fetchFn, { GITHUB_TOKEN: undefined });
    expect(r).toEqual({ autoMergeDisarm: 'skipped', warnings: ['AUTOMERGE_DISARM_SKIPPED'] });
    expect(calls).toEqual([]);
  });

  it('a refused state read → forbidden + warning, never a hidden success', async () => {
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, headSha, { failRead: 403 });
    const r = await runCi(on, fetchFn);
    expect(r).toEqual({ autoMergeDisarm: 'forbidden', warnings: ['AUTOMERGE_STATE_FAILED'] });
    expect(calls).toEqual(['state']);
  });

  it('a refused disable → forbidden + warning, never a hidden success', async () => {
    const { calls, fetchFn } = stateFetch(ARMED_BEFORE, headSha, { failWrite: 403 });
    const r = await runCi(on, fetchFn);
    expect(r).toEqual({ autoMergeDisarm: 'forbidden', warnings: ['AUTOMERGE_DISARM_FORBIDDEN'] });
    expect(calls).toEqual(['state', 'disable']);
  });

  it('a failed disable → failed + warning', async () => {
    const { fetchFn } = stateFetch(ARMED_BEFORE, headSha, { failWrite: 500 });
    const r = await runCi(on, fetchFn);
    expect(r).toEqual({ autoMergeDisarm: 'failed', warnings: ['AUTOMERGE_DISARM_FAILED'] });
  });

  it('ci --json carries autoMergeDisarm as an optional addition', async () => {
    const { fetchFn } = stateFetch(ARMED_BEFORE, headSha);
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const env = {
        GITHUB_EVENT_PATH: on.eventPath,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_TOKEN: 't',
        GITHUB_OUTPUT: on.output,
        SPECODE_CI_COMMENT: 'off',
        SPECODE_AUTOMERGE_DISARM: 'on',
      };
      const { result } = await cmdCi({ cwd: on.dir }, { env, fetchFn });
      if (result === undefined) throw new Error('no result');
      const doc = ciReportSchema.parse(JSON.parse(ciView.json(result)));
      expect(doc.autoMergeDisarm).toBe('disarmed');
    } finally {
      spy.mockRestore();
    }
  });
});
