/**
 * Silence Until Ready through `specode ci` (in-process, stubbed fetch):
 * a failing card is withheld while auto-remediation is in progress, and a
 * comment is created (notifying) only when the card turns ready or needs a
 * human. Repositories that do not run the loop keep their FAIL card.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { CiResult } from '../../src/cli/commands/ci.js';
import { ciView } from '../../src/cli/views-core.js';
import { ciReportSchema } from '../../src/cli/json-schema-reports.js';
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

/** A two-commit repo; `source` is the file the PR adds. */
function makeRepo(config: string, source: string): Repo {
  const dir = mkdtempSync(join(tmpdir(), 'specode-ci-silence-'));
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

const ENFORCE = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n';
const HATCH = `export const f: an${'y'} = 1;\n`;
let failing: Repo;
let passing: Repo;
let minimal: Repo;

beforeAll(() => {
  failing = makeRepo(ENFORCE, HATCH);
  passing = makeRepo(ENFORCE, 'export const f = 1;\n');
  minimal = makeRepo('version: 1\nspecPaths: ["tests/**"]\n', HATCH); // v0.1.0 minimal config: observe mode, defaults only
});
afterAll(() => {
  for (const d of dirs) {
    rmSync(d, { recursive: true, force: true });
    rmSync(`${d}-ev.json`, { force: true });
    rmSync(`${d}-sum.md`, { force: true });
  }
});
beforeEach(() => {
  for (const r of [failing, passing, minimal]) {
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
const cardOf = (state: CardState | null): string => {
  const raw = `<!-- specode:decision-card:v1 sha:${'a'.repeat(40)} -->\n## old card\n`;
  return state === null ? raw : stampCardState(raw, state);
};

/** Stub API: `previous` is the body of our existing card (id 9), or undefined for none. */
function github(previous?: string, createStatus = 201) {
  const writes: { method: string; path: string; body: string }[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const method = init.method ?? 'GET';
    const path = new URL(url).pathname;
    if (method === 'GET') {
      if (path.endsWith('/labels')) return new Response('[]');
      return new Response(JSON.stringify(previous === undefined ? [] : [{ id: 9, body: previous, ...BOT }]));
    }
    const body = init.body === undefined || init.body === null ? '' : String(JSON.parse(String(init.body)).body);
    writes.push({ method, path, body });
    if (method === 'DELETE') return new Response(null, { status: 204 });
    if (method === 'POST') return new Response('{"id":50}', { status: createStatus });
    return new Response('{"id":9}');
  };
  // The stale banner PATCH on the previous card is not part of the publish step.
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

describe('repositories that do not run auto-remediation keep today’s cards', () => {
  it('a failing PR without remediation state gets its FAIL card created (needs_human)', async () => {
    const gh = github();
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'fail', exitCode: 1, cardState: 'needs_human', comment: 'created', commentAction: 'created' });
    expect(gh.methods()).toEqual(['POST']);
    expect(readCardState(gh.publish()[0]?.body ?? '')).toBe('needs_human');
    expect(r.warnings).toEqual([]);
  });

  it('the v0.1.0 minimal config still posts its card on the first run, with no warnings', async () => {
    const gh = github();
    const r = await run(minimal, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'observe', exitCode: 0, cardState: 'needs_human', comment: 'created' });
    expect(r.warnings).toEqual([]);
  });

  it('a passing PR gets its card created (ready)', async () => {
    const gh = github();
    const r = await run(passing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'pass', cardState: 'ready', comment: 'created', commentAction: 'created' });
    expect(readCardState(gh.publish()[0]?.body ?? '')).toBe('ready');
  });

  it('remediation state recorded for another commit does not withhold the card', async () => {
    remediateState(failing, [['c'.repeat(40), 'old', 'applied']]);
    const r = await run(failing, github().fetchFn);
    expect(r).toMatchObject({ cardState: 'needs_human', comment: 'created' });
  });

  it('an invalid remediation state file does not withhold the card', async () => {
    mkdirSync(join(failing.dir, '.specode'), { recursive: true });
    writeFileSync(join(failing.dir, '.specode', 'remediate.json'), '{not json');
    expect(await run(failing, github().fetchFn)).toMatchObject({ cardState: 'needs_human', comment: 'created' });
  });
});

describe('auto-remediation in progress stays silent', () => {
  beforeEach(() => remediateState(failing, [[failing.head, 'earlier-signature', 'applied']]));

  it('no card yet: nothing is posted; the card goes to the job summary without a warning', async () => {
    const gh = github();
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'fail', exitCode: 1, cardState: 'in_progress', comment: 'skipped', commentAction: 'suppressed' });
    expect(gh.methods()).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(readCardState(readFileSync(failing.summary, 'utf8'))).toBe('in_progress');
  });

  it.each(['ready', 'needs_human', 'in_progress', null] as const)('existing card (%s) is edited in place', async (prev) => {
    const gh = github(cardOf(prev));
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ cardState: 'in_progress', comment: 'updated', commentAction: 'updated' });
    expect(gh.methods()).toEqual(['PATCH']);
    expect(readCardState(gh.publish()[0]?.body ?? '')).toBe('in_progress');
  });
});

describe('a change into a notify state creates exactly one new comment', () => {
  it('in progress → cap reached: the old card is deleted, then one card is created', async () => {
    remediateState(failing, [
      [failing.head, 's1', 'applied'],
      [failing.head, 's2', 'applied'],
      [failing.head, 's3', 'applied'],
    ]);
    const gh = github(cardOf('in_progress'));
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'fail', cardState: 'needs_human', comment: 'created', commentAction: 'recreated' });
    expect(gh.methods()).toEqual(['DELETE', 'POST']);
  });

  it('in progress → stuck: NEEDS HUMAN card is re-created', async () => {
    remediateState(failing, [[failing.head, 's1', 'applied'], [failing.head, 's1', 'stuck']]);
    const gh = github(cardOf('in_progress'));
    const r = await run(failing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'stuck', cardState: 'needs_human', commentAction: 'recreated' });
    expect(gh.publish().at(-1)?.body).toContain('NEEDS HUMAN');
  });

  it('stuck with the same state already notified: edited in place, no second notification', async () => {
    remediateState(failing, [[failing.head, 's1', 'stuck']]);
    const gh = github(cardOf('needs_human'));
    expect(await run(failing, gh.fetchFn)).toMatchObject({ cardState: 'needs_human', commentAction: 'updated' });
    expect(gh.methods()).toEqual(['PATCH']);
  });

  it.each(['in_progress', 'needs_human', null] as const)('previous %s → ready: re-created', async (prev) => {
    const gh = github(cardOf(prev));
    const r = await run(passing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'pass', cardState: 'ready', comment: 'created', commentAction: 'recreated' });
    expect(gh.methods()).toEqual(['DELETE', 'POST']);
    expect(readCardState(gh.publish().at(-1)?.body ?? '')).toBe('ready');
  });

  it('ready → ready: edited in place', async () => {
    const gh = github(cardOf('ready'));
    expect(await run(passing, gh.fetchFn)).toMatchObject({ commentAction: 'updated' });
    expect(gh.methods()).toEqual(['PATCH']);
  });

  it('ready → needs_human: re-created', async () => {
    const gh = github(cardOf('ready'));
    expect(await run(failing, gh.fetchFn)).toMatchObject({ cardState: 'needs_human', commentAction: 'recreated' });
    expect(gh.methods()).toEqual(['DELETE', 'POST']);
  });

  it('create fails after the delete: coded warning, card in the job summary, verdict untouched', async () => {
    const gh = github(cardOf('in_progress'), 502);
    const r = await run(passing, gh.fetchFn);
    expect(r).toMatchObject({ verdict: 'pass', exitCode: 0, comment: 'failed' });
    expect(r.commentAction).toBeUndefined();
    expect(r.warnings.map((w) => w.code)).toEqual(['CARD_RECREATE_FAILED']);
    expect(gh.methods()).toEqual(['DELETE', 'POST']);
    expect(readFileSync(passing.summary, 'utf8')).toContain(`sha:${passing.head}`);
  });
});

describe('ci --json carries the notification fields as optional additions', () => {
  it('suppressed run: cardState and commentAction are present and the document validates', async () => {
    remediateState(failing, [[failing.head, 'earlier-signature', 'applied']]);
    const doc = ciReportSchema.parse(JSON.parse(ciView.json(await run(failing, github().fetchFn))));
    expect(doc).toMatchObject({ comment: 'skipped', cardState: 'in_progress', commentAction: 'suppressed', stats: { commentCreated: 0 } });
  });

  it('re-created counts as a created comment', async () => {
    const doc = ciReportSchema.parse(JSON.parse(ciView.json(await run(passing, github(cardOf('in_progress')).fetchFn))));
    expect(doc).toMatchObject({ comment: 'created', commentAction: 'recreated', stats: { commentCreated: 1 } });
  });

  it('a document without the new fields (older output) still validates', () => {
    const legacy = {
      version: 1, command: 'ci', ok: true, violations: [], stats: { commentCreated: 1 }, verdict: 'pass',
      comment: 'created', allowSpecChange: false, baseRef: null, certifiedSha: null, warnings: [],
    };
    expect(ciReportSchema.safeParse(legacy).success).toBe(true);
  });

  it('the text view names the state and the comment action', async () => {
    remediateState(failing, [[failing.head, 'earlier-signature', 'applied']]);
    const text = ciView.text(await run(failing, github().fetchFn), false).stdout;
    expect(text).toContain('state: in_progress, comment: suppressed');
  });
});
