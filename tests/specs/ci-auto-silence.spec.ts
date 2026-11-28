/**
 * `specode ci` with `remediation.auto: true` (in-process, stubbed fetch):
 * a failing card is withheld even before the loop has recorded anything,
 * and the safety valves (coded warnings, job summary, same-commit repeat,
 * corrupt state, tripped breaker) keep a FAIL from staying silent forever.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { CiResult } from '../../src/cli/commands/ci.js';
import type { FetchFn } from '../../src/adapters/github.js';
import { readCardState, stampCardState } from '../../src/domain/card-notify.js';
import type { CardState } from '../../src/domain/card-notify.js';

interface Repo {
  readonly dir: string;
  readonly head: string;
  readonly eventPath: string;
  readonly summary: string;
}
const dirs: string[] = [];

function makeRepo(config: string, source: string): Repo {
  const dir = mkdtempSync(join(tmpdir(), 'specode-ci-auto-'));
  dirs.push(dir);
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'specode.yaml'), config);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']);
  writeFileSync(join(dir, 'f.ts'), source);
  git(['add', '-A']);
  git(['commit', '-qm', 'f']);
  const head = git(['rev-parse', 'HEAD']);
  const eventPath = `${dir}-ev.json`;
  writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: head } } }));
  return { dir, head, eventPath, summary: `${dir}-sum.md` };
}

const BASE = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n';
const AUTO = `${BASE}remediation:\n  auto: true\n`;
const HATCH = `export const f: an${'y'} = 1;\n`;
let failing: Repo;
let passing: Repo;
let optedOut: Repo;

beforeAll(() => {
  failing = makeRepo(AUTO, HATCH);
  passing = makeRepo(AUTO, 'export const f = 1;\n');
  optedOut = makeRepo(`${BASE}remediation:\n  auto: false\n`, HATCH);
});
afterAll(() => {
  for (const d of dirs) {
    rmSync(d, { recursive: true, force: true });
    rmSync(`${d}-ev.json`, { force: true });
    rmSync(`${d}-sum.md`, { force: true });
  }
});
beforeEach(() => {
  for (const r of [failing, passing, optedOut]) {
    rmSync(join(r.dir, '.specode'), { recursive: true, force: true });
    writeFileSync(r.summary, '');
  }
});

type Outcome = 'applied' | 'no_fix' | 'stuck' | 'rejected' | 'not_applied';
function remediateState(r: Repo, attempts: readonly (readonly [string, string, Outcome])[]): void {
  mkdirSync(join(r.dir, '.specode'), { recursive: true });
  const body = { version: 1, attempts: attempts.map(([sha, signature, outcome]) => ({ sha, signature, outcome, at: 't' })) };
  writeFileSync(join(r.dir, '.specode', 'remediate.json'), JSON.stringify(body));
}

const BOT = { user: { login: 'github-actions[bot]' } };
const OTHER = 'c'.repeat(40);
const cardOf = (state: CardState, sha: string): string =>
  stampCardState(`<!-- specode:decision-card:v1 sha:${sha} -->\n## old card\n`, state);

function github(previous?: string) {
  const writes: { method: string; body: string }[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const method = init.method ?? 'GET';
    if (method === 'GET') {
      if (new URL(url).pathname.endsWith('/labels')) return new Response('[]');
      return new Response(JSON.stringify(previous === undefined ? [] : [{ id: 9, body: previous, ...BOT }]));
    }
    const body = init.body === undefined || init.body === null ? '' : String(JSON.parse(String(init.body)).body);
    writes.push({ method, body });
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (method === 'POST') return new Response('{"id":50}', { status: 201 });
    return new Response('{"id":9}');
  };
  const publish = () => writes.filter((x) => !(x.method === 'PATCH' && x.body.includes('STALE')));
  return { fetchFn, publish, methods: () => publish().map((x) => x.method) };
}

async function run(r: Repo, fetchFn: FetchFn): Promise<CiResult> {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const env = { GITHUB_EVENT_PATH: r.eventPath, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', GITHUB_STEP_SUMMARY: r.summary };
    const { result } = await cmdCi({ cwd: r.dir }, { env, fetchFn });
    if (result === undefined) throw new Error('no result');
    return result;
  } finally {
    spy.mockRestore();
  }
}
const codes = (r: CiResult) => r.warnings.map((w) => w.code);

describe('auto: true — ci runs before the loop has started', () => {
  it('no state file, no card: nothing is posted, the card is in the job summary, and the run says so', async () => {
    const gh = github();
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'fail', exitCode: 1, cardState: 'in_progress', comment: 'skipped', commentAction: 'suppressed' });
    expect(gh.methods()).toEqual([]);
    expect(readCardState(readFileSync(failing.summary, 'utf8'))).toBe('in_progress');
    expect(codes(r)).toEqual(['REMEDIATION_NOT_STARTED']);
    expect(r.warnings[0]?.fix).toContain('remediation.auto');
  });

  it('state recorded for another commit: still withheld', async () => {
    remediateState(failing, [[OTHER, 'old', 'applied']]);
    const gh = github();
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ cardState: 'in_progress', commentAction: 'suppressed' });
    expect(gh.methods()).toEqual([]);
    expect(codes(r)).toEqual(['REMEDIATION_NOT_STARTED']);
  });

  it('an existing card from an earlier commit is edited in place (no notification)', async () => {
    const gh = github(cardOf('ready', OTHER));
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ cardState: 'in_progress', comment: 'updated', commentAction: 'updated' });
    expect(gh.methods()).toEqual(['PATCH']);
  });

  it.each(['no_fix', 'rejected', 'not_applied', 'applied'] as const)('an attempt (%s) recorded for this commit: withheld without a warning', async (o) => {
    remediateState(failing, [[failing.head, 'earlier', o]]);
    const r = await run(failing, github().fetchFn);
    expect(r).toMatchObject({ cardState: 'in_progress', commentAction: 'suppressed' });
    expect(r.warnings).toEqual([]);
  });
});

describe('auto: true — the breaker and the safety valves notify', () => {
  it('cap reached: the FAIL card is created', async () => {
    remediateState(failing, [[failing.head, 's1', 'applied'], [failing.head, 's2', 'applied'], [failing.head, 's3', 'applied']]);
    const gh = github();
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'fail', cardState: 'needs_human', comment: 'created', commentAction: 'created' });
    expect(gh.methods()).toEqual(['POST']);
    expect(r.warnings).toEqual([]);
  });

  it('cap reached by attempts for another commit: also notifies', async () => {
    remediateState(failing, [[OTHER, 's1', 'applied'], [OTHER, 's2', 'applied'], [OTHER, 's3', 'applied']]);
    expect(await run(failing, github().fetchFn)).toMatchObject({ cardState: 'needs_human', comment: 'created' });
  });

  it('stuck: NEEDS HUMAN card is created', async () => {
    remediateState(failing, [[failing.head, 's1', 'stuck']]);
    const gh = github();
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'stuck', cardState: 'needs_human', comment: 'created' });
    expect(gh.publish()[0]?.body).toContain('NEEDS HUMAN');
  });

  it('corrupt state file: notifies, with a coded warning', async () => {
    mkdirSync(join(failing.dir, '.specode'), { recursive: true });
    writeFileSync(join(failing.dir, '.specode', 'remediate.json'), '{not json');
    const gh = github();
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ cardState: 'needs_human', comment: 'created' });
    expect(codes(r)).toEqual(['REMEDIATION_STATE_INVALID']);
  });

  it('valve: this commit was already withheld on the card and still has no attempt → re-created once', async () => {
    const gh = github(cardOf('in_progress', failing.head));
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ cardState: 'needs_human', comment: 'created', commentAction: 'recreated' });
    expect(gh.methods()).toEqual(['DELETE', 'POST']);
    expect(codes(r)).toEqual(['REMEDIATION_STALLED']);
  });

  it('valve: after that notification the card is edited in place (no second notification)', async () => {
    const gh = github(cardOf('needs_human', failing.head));
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ cardState: 'needs_human', commentAction: 'updated' });
    expect(gh.methods()).toEqual(['PATCH']);
  });

  it('valve stays closed for a card of another commit and once an attempt exists', async () => {
    expect(await run(failing, github(cardOf('in_progress', OTHER)).fetchFn)).toMatchObject({ cardState: 'in_progress', commentAction: 'updated' });
    remediateState(failing, [[failing.head, 'earlier', 'applied']]);
    expect(await run(failing, github(cardOf('in_progress', failing.head)).fetchFn)).toMatchObject({ cardState: 'in_progress', commentAction: 'updated' });
  });

  it('a passing card is ready and notifies, with no warning', async () => {
    const gh = github(cardOf('in_progress', OTHER));
    const r = await run(passing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'pass', cardState: 'ready', commentAction: 'recreated' });
    expect(r.warnings).toEqual([]);
  });
});

describe('auto: false (explicit) behaves like the default', () => {
  it('no state file: the FAIL card is created, no warning', async () => {
    const gh = github();
    const r = await run(optedOut, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'fail', cardState: 'needs_human', comment: 'created', commentAction: 'created' });
    expect(r.warnings).toEqual([]);
  });

  it('a corrupt state file and a withheld card for this commit change nothing', async () => {
    mkdirSync(join(optedOut.dir, '.specode'), { recursive: true });
    writeFileSync(join(optedOut.dir, '.specode', 'remediate.json'), '{not json');
    const r = await run(optedOut, github(cardOf('needs_human', optedOut.head)).fetchFn);
    expect(r).toMatchObject({ cardState: 'needs_human', commentAction: 'updated' });
    expect(r.warnings).toEqual([]);
  });
});
