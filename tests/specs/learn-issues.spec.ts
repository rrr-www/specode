/**
 * `specode learn --open-issues`: each new prevention proposal becomes one
 * GitHub issue (label `specode-learn`), found again by its marker so a
 * proposal is never filed twice, at most MAX_LEARN_ISSUES per run.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  LEARN_ISSUE_LABEL,
  MAX_LEARN_ISSUES,
  learnIssueKey,
  newLearnIssues,
  readLearnIssueKey,
  renderLearnIssue,
} from '../../src/domain/learn-issues.js';
import type { GapProposal } from '../../src/domain/learn.js';
import { toPosixPath } from '../../src/domain/types.js';
import { cmdLearn } from '../../src/cli/commands/learn.js';
import type { FetchFn } from '../../src/adapters/github.js';
import { MAX_ISSUE_PAGES } from '../../src/adapters/github-issues.js';

const CREATED = JSON.stringify({ number: 7, labels: [{ name: LEARN_ISSUE_LABEL }] });

const promote = (dir: string): GapProposal => ({
  kind: 'promote_tier2',
  path: toPosixPath(`${dir}/x.ts`),
  glob: `${dir}/**`,
  incidentSha: 'a'.repeat(40),
  message: `Incident aaaaaaaa touched ${dir}/x.ts, which no tier2 or boundary rule covers`,
  fix: `Add "${dir}/**" to riskTiers.tier2 in specode.yaml.`,
});

describe('learn issues (domain)', () => {
  it('renders a titled issue whose body carries a round-trippable marker', () => {
    const p = promote('src/api');
    const issue = renderLearnIssue(p);
    expect(issue.title).toBe('specode learn: add src/api/** to riskTiers.tier2');
    expect(issue.labels).toEqual([LEARN_ISSUE_LABEL]);
    expect(issue.body.split('\n')[0]).toMatch(/^<!-- specode:learn:v1 key:\S+ -->$/);
    expect(readLearnIssueKey(issue.body)).toBe(learnIssueKey(p));
    expect(issue.body).toContain('aaaaaaaa');
  });

  it('keys a spec gap by its path and a promotion by its glob', () => {
    expect(learnIssueKey(promote('src/api'))).toBe('promote_tier2:src/api/**');
    const gap: GapProposal = { ...promote('tests'), kind: 'spec_gap', path: toPosixPath('tests/a.spec.ts') };
    delete (gap as { glob?: string }).glob;
    expect(learnIssueKey(gap)).toBe('spec_gap:tests/a.spec.ts');
    expect(renderLearnIssue(gap).title).toBe('specode learn: add a regression spec for tests/a.spec.ts');
  });

  it('neutralises untrusted paths in the body and never lets them close the marker', () => {
    const p = promote('src/--> @here <!--');
    const issue = renderLearnIssue(p);
    expect(issue.body.split('\n')[0]).not.toContain(' @here');
    expect(issue.body.slice(issue.body.indexOf('\n'))).not.toContain('<!--');
    expect(readLearnIssueKey(issue.body)).toBe(learnIssueKey(p));
  });

  it('skips proposals already filed and caps one run', () => {
    const ps = Array.from({ length: MAX_LEARN_ISSUES + 5 }, (_, i) => promote(`src/m${i}`));
    const filed = new Set([learnIssueKey(ps[0] as GapProposal)]);
    const next = newLearnIssues(ps, filed);
    expect(next.issues).toHaveLength(MAX_LEARN_ISSUES);
    expect(next.issues[0]?.title).toContain('src/m1/**');
    expect(next.alreadyFiled).toBe(1);
    expect(next.deferred).toBe(4);
  });

  it('reads no key from a body without the marker on its first line', () => {
    expect(readLearnIssueKey('hello')).toBeNull();
    expect(readLearnIssueKey(`quoted\n<!-- specode:learn:v1 key:x -->`)).toBeNull();
    expect(readLearnIssueKey('<!-- specode:learn:v1 key:%E0%A4%A -->')).toBeNull();
  });
});

describe('cmdLearn --open-issues', () => {
  let repo: string;
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'specode-learn-issues-'));
    const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/domain/**"]\n');
    mkdirSync(join(repo, 'src', 'api'), { recursive: true });
    mkdirSync(join(repo, 'src', 'web'), { recursive: true });
    writeFileSync(join(repo, 'src', 'api', 'h.ts'), 'export const h = 1;\n');
    writeFileSync(join(repo, 'src', 'web', 'w.ts'), 'export const w = 1;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'feat: api']);
    writeFileSync(join(repo, 'src', 'api', 'h.ts'), 'export const h = 2;\n');
    writeFileSync(join(repo, 'src', 'web', 'w.ts'), 'export const w = 2;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'hotfix: broken handler']);
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  const env = { GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r' };

  it('files only the proposals that have no issue yet', async () => {
    const created: { title: string; labels: string[] }[] = [];
    const existing = renderLearnIssue(promote('src/api'));
    const fetchFn: FetchFn = async (url, init) => {
      if (init.method === 'POST') {
        expect(url).toContain('/repos/o/r/issues');
        created.push(JSON.parse(String(init.body)) as { title: string; labels: string[] });
        return new Response(CREATED, { status: 201 });
      }
      expect(url).toContain(`labels=${LEARN_ISSUE_LABEL}`);
      expect(url).toContain('state=all');
      return new Response(JSON.stringify([{ number: 3, body: existing.body }]));
    };
    const { result, error } = await cmdLearn({ cwd: repo, 'open-issues': true }, { env, fetchFn });
    expect(error).toBeUndefined();
    expect(result?.proposals.length).toBe(2);
    expect(created.map((c) => c.title)).toEqual(['specode learn: add src/web/** to riskTiers.tier2']);
    expect(created[0]?.labels).toEqual([LEARN_ISSUE_LABEL]);
    expect(result?.issues).toEqual({ opened: 1, alreadyFiled: 1, deferred: 0 });
  });

  it('refuses --repo without --open-issues instead of ignoring it', async () => {
    const r = await cmdLearn({ cwd: repo, repo: 'o/r' }, { env });
    expect(r.failure?.code).toBe('LEARN_REPO_WITHOUT_OPEN_ISSUES');
    expect(r.result).toBeUndefined();
  });

  it('makes no API call without --open-issues', async () => {
    const fetchFn: FetchFn = async () => {
      throw new Error('no call expected');
    };
    const { result } = await cmdLearn({ cwd: repo }, { env, fetchFn });
    expect(result?.issues).toBeUndefined();
  });

  it('fails with GITHUB_CONTEXT_MISSING when the token or repository is missing', async () => {
    const r = await cmdLearn({ cwd: repo, 'open-issues': true }, { env: { GITHUB_REPOSITORY: 'o/r' } });
    expect(r.failure?.code).toBe('GITHUB_CONTEXT_MISSING');
    const r2 = await cmdLearn({ cwd: repo, 'open-issues': true }, { env: { GITHUB_TOKEN: 't' } });
    expect(r2.failure?.code).toBe('GITHUB_CONTEXT_MISSING');
  });

  it('opens nothing when the issue listing was cut off by the page cap', async () => {
    let posts = 0;
    const pages: number[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      if (init.method === 'POST') {
        posts += 1;
        return new Response(CREATED, { status: 201 });
      }
      // Every page is distinct and always links to the next one: only the cap can stop the walk.
      const page = Number(new URL(url).searchParams.get('page') ?? '1');
      pages.push(page);
      const next = `<https://api.github.com/repos/o/r/issues?labels=${LEARN_ISSUE_LABEL}&state=all&per_page=100&page=${page + 1}>; rel="next"`;
      return new Response(JSON.stringify([{ number: page, body: `unrelated issue ${page}` }]), { headers: { link: next } });
    };
    const r = await cmdLearn({ cwd: repo, 'open-issues': true }, { env, fetchFn });
    expect(r.failure?.code).toBe('LEARN_ISSUES_SCAN_INCOMPLETE');
    expect(posts).toBe(0);
    expect(pages).toEqual(Array.from({ length: MAX_ISSUE_PAGES }, (_, i) => i + 1));
    expect(pages).not.toContain(MAX_ISSUE_PAGES + 1);
    expect(r.failure?.message).toContain(`more than ${MAX_ISSUE_PAGES} issues`);
    // Removing the label is how a proposal gets filed again: the Fix must never suggest it.
    expect(r.failure?.fix).toContain('Keep the `specode-learn` label');
    expect(r.failure?.fix).not.toMatch(/remove the/i);
  });

  it('stops with LEARN_ISSUE_LABEL_DROPPED when GitHub opens the issue without the label', async () => {
    const fetchFn: FetchFn = async (_url, init) =>
      init.method === 'POST' ? new Response('{"number":7,"labels":[]}', { status: 201 }) : new Response('[]');
    const r = await cmdLearn({ cwd: repo, 'open-issues': true }, { env, fetchFn });
    expect(r.failure?.code).toBe('LEARN_ISSUE_LABEL_DROPPED');
    expect(r.failure?.message).toContain('1 issue(s) opened in this run');
  });

  it('says how many issues were opened when a later create fails', async () => {
    let posts = 0;
    const fetchFn: FetchFn = async (_url, init) => {
      if (init.method !== 'POST') return new Response('[]');
      posts += 1;
      return posts === 1 ? new Response(CREATED, { status: 201 }) : new Response('{"message":"Validation Failed"}', { status: 422 });
    };
    const r = await cmdLearn({ cwd: repo, 'open-issues': true }, { env, fetchFn });
    expect(r.failure?.code).toMatch(/^GITHUB_/);
    expect(r.failure?.message).toContain('1 issue(s) were opened before it stopped');
  });

  it('reports a refused API call as a coded GitHub failure', async () => {
    const fetchFn: FetchFn = async () => new Response('{"message":"Resource not accessible by integration"}', { status: 403 });
    const r = await cmdLearn({ cwd: repo, 'open-issues': true }, { env, fetchFn });
    expect(r.failure?.code).toBe('GITHUB_FORBIDDEN');
  });
});

describe('learn issue keys are scoped to the specode root', () => {
  it('the top-level root keeps the unscoped key; packages get their own', () => {
    const p = promote('src/api');
    expect(learnIssueKey(p, '')).toBe('promote_tier2:src/api/**');
    expect(learnIssueKey(p, 'packages/a/')).toBe('promote_tier2@packages/a:src/api/**');
    expect(renderLearnIssue(p, 'packages/a/').title).toBe(renderLearnIssue(p).title);
    const filed = new Set([learnIssueKey(p, 'packages/a/')]);
    expect(newLearnIssues([p], filed, 'packages/a/').issues).toEqual([]);
    expect(newLearnIssues([p], filed, 'packages/b/').issues).toHaveLength(1);
    expect(newLearnIssues([p], filed).issues).toHaveLength(1);
  });

  it('PBT: different scopes never share a key, and every key survives the issue marker', () => {
    const seg = fc.stringMatching(/^[a-z0-9._-]{1,8}$/);
    const scope = fc.array(seg, { maxLength: 3 }).map((s) => (s.length === 0 ? '' : `${s.join('/')}/`));
    fc.assert(
      fc.property(seg, scope, scope, (dir, a, b) => {
        const p = promote(`src/${dir}`);
        if (a !== b) expect(learnIssueKey(p, a)).not.toBe(learnIssueKey(p, b));
        expect(readLearnIssueKey(renderLearnIssue(p, a).body)).toBe(learnIssueKey(p, a));
      }),
    );
  });

  it('the same glob in two packages of one repository files two issues; a rerun files none', async () => {
    const top = realpathSync(mkdtempSync(join(tmpdir(), 'specode-learn-pkgs-')));
    try {
      const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: top, shell: false, encoding: 'utf8' });
      const write = (rel: string, text: string) => {
        mkdirSync(dirname(join(top, rel)), { recursive: true });
        writeFileSync(join(top, rel), text);
      };
      git(['init', '-q', '-b', 'main']);
      git(['config', 'user.email', 't@t.dev']);
      git(['config', 'user.name', 't']);
      git(['config', 'commit.gpgsign', 'false']);
      for (const pkg of ['a', 'b']) {
        write(`packages/${pkg}/specode.yaml`, 'version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/domain/**"]\n');
        write(`packages/${pkg}/src/api/h.ts`, 'export const h = 1;\n');
      }
      git(['add', '-A']);
      git(['commit', '-qm', 'feat: handlers']);
      for (const pkg of ['a', 'b']) write(`packages/${pkg}/src/api/h.ts`, 'export const h = 2;\n');
      git(['add', '-A']);
      git(['commit', '-qm', 'hotfix: both handlers']);
      const bodies: string[] = [];
      const fetchFn: FetchFn = async (_url, init) => {
        if (init.method === 'POST') {
          bodies.push((JSON.parse(String(init.body)) as { body: string }).body);
          return new Response(CREATED, { status: 201 });
        }
        return new Response(JSON.stringify(bodies.map((body, i) => ({ number: i + 1, body }))));
      };
      const env = { GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r' };
      const learn = (pkg: string) =>
        cmdLearn({ cwd: top, config: `packages/${pkg}/specode.yaml`, 'open-issues': true }, { env, fetchFn });
      expect((await learn('a')).result?.issues).toEqual({ opened: 1, alreadyFiled: 0, deferred: 0 });
      expect((await learn('b')).result?.issues).toEqual({ opened: 1, alreadyFiled: 0, deferred: 0 });
      expect((await learn('a')).result?.issues).toEqual({ opened: 0, alreadyFiled: 1, deferred: 0 });
      expect((await learn('b')).result?.issues).toEqual({ opened: 0, alreadyFiled: 1, deferred: 0 });
      expect(bodies.map(readLearnIssueKey)).toEqual(['promote_tier2@packages/a:src/api/**', 'promote_tier2@packages/b:src/api/**']);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });
});
