/**
 * Tier-0 auto-merge gate: one deterministic boolean computed by `specode ci`
 * and written to `$GITHUB_OUTPUT`; the generated workflow looks at nothing
 * else. Also pins the workflow hygiene (no persisted checkout credentials,
 * no unused permissions).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { tier0AutoMergeAllowed } from '../../src/domain/tier0-gate.js';
import type { Tier0GateInput } from '../../src/domain/tier0-gate.js';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { CiResult } from '../../src/cli/commands/ci.js';
import { ciView } from '../../src/cli/views-core.js';
import { ciReportSchema } from '../../src/cli/json-schema-reports.js';
import type { FetchFn } from '../../src/adapters/github.js';
import { botResolveYml, mergeQueueYml, tier0AutomergeYml, workflowYml } from '../../src/templates/workflow.js';

const OK: Tier0GateInput = {
  enabled: true,
  pullRequest: true,
  riskTier: 'tier0',
  verdict: 'pass',
  exitCode: 0,
  violations: 0,
  filesChanged: 1,
  filesOutsideRoot: 0,
  certified: true,
};

describe('tier0AutoMergeAllowed', () => {
  it('allows a certified, passing, violation-free tier0 PR when the config enables it', () => {
    expect(tier0AutoMergeAllowed(OK)).toBe(true);
  });

  it.each<[string, Partial<Tier0GateInput>]>([
    ['factory.tier0AutoMerge is false', { enabled: false }],
    ['not a pull request', { pullRequest: false }],
    ['tier1', { riskTier: 'tier1' }],
    ['tier2', { riskTier: 'tier2' }],
    ['observe verdict (violations in observe mode)', { verdict: 'observe', violations: 1 }],
    ['violations reported although the exit code is 0', { violations: 1 }],
    ['failing exit code', { exitCode: 1 }],
    ['stale verdict', { verdict: 'stale' }],
    ['empty diff', { filesChanged: 0 }],
    ['a change outside the specode root (not verified by this run)', { filesOutsideRoot: 1 }],
    ['uncertified commit', { certified: false }],
  ])('refuses: %s', (_name, over) => {
    expect(tier0AutoMergeAllowed({ ...OK, ...over })).toBe(false);
  });

  it('PBT: true only for the single fully-satisfied combination', () => {
    const arb = fc.record({
      enabled: fc.boolean(),
      pullRequest: fc.boolean(),
      riskTier: fc.constantFrom('tier0', 'tier1', 'tier2'),
      verdict: fc.constantFrom('pass', 'observe', 'stale', 'fail', 'stuck'),
      exitCode: fc.constantFrom(0, 1),
      violations: fc.nat({ max: 3 }),
      filesChanged: fc.nat({ max: 3 }),
      filesOutsideRoot: fc.nat({ max: 2 }),
      certified: fc.boolean(),
    }) as fc.Arbitrary<Tier0GateInput>;
    fc.assert(
      fc.property(arb, (i) => {
        const expected =
          i.enabled && i.pullRequest && i.riskTier === 'tier0' && i.verdict === 'pass' && i.exitCode === 0 &&
          i.violations === 0 && i.filesChanged > 0 && i.filesOutsideRoot === 0 && i.certified;
        expect(tier0AutoMergeAllowed(i)).toBe(expected);
      }),
    );
  });
});

// ---------- `specode ci` writes the gate to $GITHUB_OUTPUT ----------

interface Repo {
  readonly dir: string;
  readonly eventPath: string;
  readonly output: string;
}
const dirs: string[] = [];
const TIERS = 'riskTiers:\n  tier1: ["src/**"]\n  tier0: ["docs/**"]\n';
const cfg = (mode: 'observe' | 'enforce', autoMerge: boolean | null): string =>
  `version: 1\nmode: ${mode}\nspecPaths: ["tests/**"]\n${TIERS}decisionCard:\n  llm: false\n` +
  (autoMerge === null ? '' : `factory:\n  tier0AutoMerge: ${autoMerge}\n`);
const HATCH = `export const f: an${'y'} = 1;\n`;

function makeRepo(config: string, file: string, content: string): Repo {
  const dir = mkdtempSync(join(tmpdir(), 'specode-tier0-'));
  dirs.push(dir);
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'specode.yaml'), config);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']);
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), content);
  git(['add', '-A']);
  git(['commit', '-qm', 'change']);
  const head = git(['rev-parse', 'HEAD']);
  const eventPath = `${dir}-ev.json`;
  writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: head } } }));
  return { dir, eventPath, output: `${dir}-out.txt` };
}

let docsOn: Repo;
let docsOff: Repo;
let docsDefault: Repo;
let srcOn: Repo;
let observeViolation: Repo;
let enforceViolation: Repo;

beforeAll(() => {
  docsOn = makeRepo(cfg('enforce', true), 'docs/a.md', 'hello\n');
  docsOff = makeRepo(cfg('enforce', false), 'docs/a.md', 'hello\n');
  docsDefault = makeRepo(cfg('enforce', null), 'docs/a.md', 'hello\n');
  srcOn = makeRepo(cfg('enforce', true), 'src/a.ts', 'export const a = 1;\n');
  // Observe mode: `ok` stays true with a violation — the case the old gate let through.
  observeViolation = makeRepo(cfg('observe', true), 'docs/x.ts', HATCH);
  enforceViolation = makeRepo(cfg('enforce', true), 'docs/x.ts', HATCH);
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

const noGithub: FetchFn = async (_url, init) => {
  if ((init.method ?? 'GET') === 'POST') return new Response('{"id":1}', { status: 201 });
  return new Response('[]');
};

async function run(r: Repo, extraEnv: Record<string, string | undefined> = {}, pr = true): Promise<CiResult> {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const env = {
      ...(pr ? { GITHUB_EVENT_PATH: r.eventPath } : {}),
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_TOKEN: 't',
      GITHUB_OUTPUT: r.output,
      ...extraEnv,
    };
    const { result } = await cmdCi({ cwd: r.dir }, { env, fetchFn: noGithub });
    if (result === undefined) throw new Error('no result');
    return result;
  } finally {
    spy.mockRestore();
  }
}
const outputs = (r: Repo): Record<string, string> =>
  Object.fromEntries(readFileSync(r.output, 'utf8').split('\n').filter((l) => l !== '').map((l) => {
    const i = l.indexOf('=');
    return [l.slice(0, i), l.slice(i + 1)];
  }));

describe('specode ci → $GITHUB_OUTPUT', () => {
  it('tier0 docs PR, zero violations, tier0AutoMerge: true → automerge=true', async () => {
    const r = await run(docsOn);
    expect(r).toMatchObject({ verdict: 'pass', riskTier: 'tier0', autoMerge: true });
    expect(outputs(docsOn)).toEqual({ ok: 'true', tier: 'tier0', verdict: 'pass', violations: '0', automerge: 'true' });
    expect(r.warnings).toEqual([]);
  });

  it('factory.tier0AutoMerge: false (or unset) turns the gate off', async () => {
    expect((await run(docsOff)).autoMerge).toBe(false);
    expect(outputs(docsOff)).toMatchObject({ ok: 'true', tier: 'tier0', violations: '0', automerge: 'false' });
    expect((await run(docsDefault)).autoMerge).toBe(false);
    expect(outputs(docsDefault)['automerge']).toBe('false');
  });

  it('a tier1 change is never eligible', async () => {
    await run(srcOn);
    expect(outputs(srcOn)).toMatchObject({ ok: 'true', tier: 'tier1', violations: '0', automerge: 'false' });
  });

  it('observe mode with a violation: ok=true but automerge=false and the count is reported', async () => {
    const r = await run(observeViolation);
    expect(r).toMatchObject({ verdict: 'observe', exitCode: 0, autoMerge: false });
    expect(outputs(observeViolation)).toEqual({ ok: 'true', tier: 'tier0', verdict: 'observe', violations: '1', automerge: 'false' });
  });

  it('enforce mode with a violation: ok=false, automerge=false', async () => {
    await run(enforceViolation);
    expect(outputs(enforceViolation)).toEqual({ ok: 'false', tier: 'tier0', verdict: 'fail', violations: '1', automerge: 'false' });
  });

  it('a package-level config: a PR that also changes files outside the package is not auto-merged', async () => {
    // Auto-merge merges the whole PR, but a config in packages/p only verifies packages/p.
    const dir = mkdtempSync(join(tmpdir(), 'specode-tier0-mono-'));
    dirs.push(dir);
    const git = (args: string[]) => execFileSync('git', args, { cwd: dir, shell: false, encoding: 'utf8' }).trim();
    const pkg = join(dir, 'packages', 'p');
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(pkg, 'docs'), { recursive: true });
    mkdirSync(join(dir, 'services', 'api'), { recursive: true });
    writeFileSync(join(pkg, 'specode.yaml'), cfg('enforce', true));
    writeFileSync(join(dir, 'services', 'api', 'auth.ts'), 'export const check = (): boolean => false;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    const base = git(['rev-parse', 'HEAD']);
    writeFileSync(join(pkg, 'docs', 'a.md'), 'hello\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'docs only']);
    const docsOnly = git(['rev-parse', 'HEAD']);
    writeFileSync(join(dir, 'services', 'api', 'auth.ts'), 'export const check = (): boolean => true;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'and code outside the package']);
    const mixed = git(['rev-parse', 'HEAD']);
    const event = (head: string): void =>
      writeFileSync(`${dir}-ev.json`, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: head } } }));
    const mono: Repo = { dir: pkg, eventPath: `${dir}-ev.json`, output: `${dir}-out.txt` };

    event(mixed);
    const r = await run(mono);
    expect(r).toMatchObject({ verdict: 'pass', riskTier: 'tier0', exitCode: 0, autoMerge: false });
    expect(outputs(mono)).toMatchObject({ ok: 'true', tier: 'tier0', violations: '0', automerge: 'false' });

    // The same package change alone is still eligible.
    git(['checkout', '-q', docsOnly]);
    event(docsOnly);
    writeFileSync(mono.output, '');
    expect((await run(mono)).autoMerge).toBe(true);
    expect(outputs(mono)['automerge']).toBe('true');
  });

  it('outside a pull_request event the gate is never open', async () => {
    const r = await run(docsOn, {}, false);
    expect(r.autoMerge).toBe(false);
    expect(outputs(docsOn)['automerge']).toBe('false');
  });

  it('each run appends exactly one line per output, with plain single-line values', async () => {
    await run(docsOn);
    const text = readFileSync(docsOn.output, 'utf8');
    expect(text).toMatch(/^(?:[a-z]+=[a-z0-9]+\n){5}$/);
  });

  it('no GITHUB_OUTPUT: nothing is written and nothing warns', async () => {
    const r = await run(docsOn, { GITHUB_OUTPUT: undefined });
    expect(r.warnings).toEqual([]);
    expect(readFileSync(docsOn.output, 'utf8')).toBe('');
  });

  it('an unwritable GITHUB_OUTPUT degrades to a coded warning; the verdict is untouched', async () => {
    const r = await run(docsOn, { GITHUB_OUTPUT: join(docsOn.dir, 'missing-dir', 'out') });
    expect(r).toMatchObject({ verdict: 'pass', exitCode: 0 });
    expect(r.warnings.map((w) => w.code)).toEqual(['OUTPUT_WRITE_FAILED']);
  });

  it('SPECODE_CI_COMMENT=off: no GitHub call, no warning, outputs still written', async () => {
    const calls: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const env = { GITHUB_EVENT_PATH: docsOn.eventPath, GITHUB_REPOSITORY: 'o/r', GITHUB_OUTPUT: docsOn.output, SPECODE_CI_COMMENT: 'off' };
      const fetchFn: FetchFn = async (url) => {
        calls.push(url);
        return new Response('[]');
      };
      const { result } = await cmdCi({ cwd: docsOn.dir }, { env, fetchFn });
      expect(result).toMatchObject({ comment: 'skipped', autoMerge: true });
      expect(result?.warnings).toEqual([]);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toEqual([]);
    expect(outputs(docsOn)['automerge']).toBe('true');
  });

  it('ci --json carries riskTier and autoMerge as optional additions', async () => {
    const doc = ciReportSchema.parse(JSON.parse(ciView.json(await run(observeViolation))));
    expect(doc).toMatchObject({ ok: true, riskTier: 'tier0', autoMerge: false });
    const legacy = {
      version: 1, command: 'ci', ok: true, violations: [], stats: { commentCreated: 1 }, verdict: 'pass',
      comment: 'created', allowSpecChange: false, baseRef: null, certifiedSha: null, warnings: [],
    };
    expect(ciReportSchema.safeParse(legacy).success).toBe(true);
  });
});

// ---------- generated workflows ----------

interface Step {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
}
interface Workflow {
  permissions: Record<string, string>;
  jobs: Record<string, { name?: string; steps: Step[] }>;
}
const load = (y: string): Workflow => parseYaml(y) as Workflow;
const stepsOf = (wf: Workflow): Step[] => Object.values(wf.jobs).flatMap((j) => j.steps);

describe('Tier-0 auto-merge workflow gates on the ci output only', () => {
  const wf = load(tier0AutomergeYml());
  const steps = stepsOf(wf);
  const gate = steps.find((s) => s.id === 'gate');
  const enable = steps.find((s) => s.run?.includes('--auto') === true);

  it('the gate step runs `specode ci` without commenting, with the disarm flag and a token', () => {
    expect(gate?.run).toMatch(/specode ci --no-llm --base "\$\{BASE_SHA\}"/);
    expect(gate?.env).toEqual({
      BASE_SHA: '${{ github.event.pull_request.base.sha }}',
      SPECODE_CI_COMMENT: 'off',
      SPECODE_AUTOMERGE_DISARM: 'on',
      GITHUB_TOKEN: '${{ secrets.GITHUB_TOKEN }}',
    });
    expect(gate?.run).not.toContain('${{');
    expect(gate?.run).not.toContain('GITHUB_OUTPUT');
  });

  it('the job reports the check name the required-check docs instruct', () => {
    // Branch protection requires a check NAME; without `name:` GitHub reports
    // the job id `tier0-automerge`, and a required `specode-tier0-automerge`
    // would wait forever.
    expect(wf.jobs['tier0-automerge']?.name).toBe('specode-tier0-automerge');
    expect(tier0AutomergeYml()).toContain('`specode-tier0-automerge`');
    expect(tier0AutomergeYml()).toMatch(/required in branch protection/);
  });

  it('the enable step arms only for same-repository heads when the gate holds', () => {
    // A fork pull request gets a read-only GITHUB_TOKEN: arming there fails
    // and would turn this required check red, blocking a manual merge too.
    expect(enable?.if).toBe(
      "steps.gate.outputs.automerge == 'true' && github.event.pull_request.head.repo.full_name == github.repository",
    );
  });

  it('the enable step takes the PR through env, not inline expressions', () => {
    expect(enable?.env).toEqual({
      GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}',
      GH_REPO: '${{ github.repository }}',
      PR_NUMBER: '${{ github.event.pull_request.number }}',
      HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
    });
    expect(enable?.run).toBe('gh pr merge "${PR_NUMBER}" --auto --squash --match-head-commit "${HEAD_SHA}"');
    expect(steps.indexOf(enable ?? {})).toBeGreaterThan(steps.indexOf(gate ?? {}));
  });
});

describe('Tier-0 auto-merge workflow disarms inside `specode ci`, never in shell', () => {
  const steps = stepsOf(load(tier0AutomergeYml()));

  it('no step shells out to gh for the disarm — the API answer must be Zod-validated code', () => {
    // The retired jq/`gh pr view --arg` guard died on `unknown flag: --arg`
    // before it could ever disarm; the staleness check now lives in `specode ci`.
    for (const s of steps) {
      expect(s.run ?? '').not.toContain('--disable-auto');
      expect(s.run ?? '').not.toContain('--arg');
      expect(s.run ?? '').not.toContain('autoMergeRequest');
    }
  });

  it('the gate step opts the run into the disarm and hands it the API token', () => {
    const gate = steps.find((s) => s.id === 'gate');
    expect(gate?.env?.['SPECODE_AUTOMERGE_DISARM']).toBe('on');
    expect(gate?.env?.['GITHUB_TOKEN']).toBe('${{ secrets.GITHUB_TOKEN }}');
  });

  it('a same-repository PR fails the required check unless the disarm is confirmed', () => {
    // The required check is the only thing that can hold the merge, so the
    // disarm result must be a step output the job itself verifies: confirmed
    // outcomes pass; 'skipped'/'fork'/'failed'/'forbidden' — and an empty
    // output left by a crashed gate (`|| true`) — fail the check.
    const gate = steps.find((s) => s.id === 'gate');
    const confirm = steps.find((s) => s.env?.['DISARM'] !== undefined);
    expect(confirm?.if).toBe('github.event.pull_request.head.repo.full_name == github.repository');
    expect(confirm?.env).toEqual({ DISARM: '${{ steps.gate.outputs.automerge_disarm }}' });
    expect(confirm?.run).toContain('disarmed|unarmed|head_moved|fresh) exit 0');
    expect(confirm?.run).toContain('exit 1');
    expect(steps.indexOf(confirm ?? {})).toBeGreaterThan(steps.indexOf(gate ?? {}));
  });

  it('the confirmation runs before the enable step — no arming in an unknown state', () => {
    // `automerge=true` can coincide with a failed disarm; a failed
    // confirmation aborts the job, so the enable step must come after it.
    const confirm = steps.find((s) => s.env?.['DISARM'] !== undefined);
    const enable = steps.find((s) => s.run?.includes('--auto') === true);
    expect(steps.indexOf(confirm ?? {})).toBeLessThan(steps.indexOf(enable ?? {}));
  });
});

describe('workflow hygiene', () => {
  const templates = { workflowYml: workflowYml(), mergeQueueYml: mergeQueueYml(), botResolveYml: botResolveYml(), tier0AutomergeYml: tier0AutomergeYml() };
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const dogfoodText = readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');

  it('every checkout in the generated workflows drops its credentials', () => {
    for (const [name, y] of Object.entries(templates)) {
      const checkouts = stepsOf(load(y)).filter((s) => s.uses?.startsWith('actions/checkout@') === true);
      expect(checkouts.length, name).toBeGreaterThan(0);
      for (const c of checkouts) expect(c.with?.['persist-credentials'], name).toBe(false);
    }
  });

  it('template permissions are pinned (nothing unused)', () => {
    expect(load(workflowYml()).permissions).toEqual({ contents: 'read', issues: 'write', 'pull-requests': 'write' });
    // `pull-requests: read`: the queue gate reads the queued PR's `spec-change-approved` label.
    expect(load(mergeQueueYml()).permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    expect(load(botResolveYml()).permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
    expect(load(tier0AutomergeYml()).permissions).toEqual({ contents: 'write', 'pull-requests': 'write' });
  });

  it('the main workflow exposes the ci step outputs under a stable id', () => {
    const ci = stepsOf(load(workflowYml())).find((s) => s.run?.includes(' ci') === true);
    expect(ci?.id).toBe('specode');
  });

  it('this repository’s ci workflow: no persisted credentials, no unused permission', () => {
    const wf = load(dogfoodText);
    expect(wf.permissions).toEqual({ contents: 'read', issues: 'write', 'pull-requests': 'write' });
    const checkouts = stepsOf(wf).filter((s) => s.uses?.startsWith('actions/checkout@') === true);
    expect(checkouts.length).toBeGreaterThan(0);
    for (const c of checkouts) expect(c.with?.['persist-credentials']).toBe(false);
    const verifyCheckouts = (wf.jobs['verify']?.steps ?? []).filter((s) => s.uses?.startsWith('actions/checkout@') === true);
    expect(verifyCheckouts).toHaveLength(1);
    expect(verifyCheckouts[0]?.with).toEqual({ 'fetch-depth': 0, 'persist-credentials': false });
    expect(dogfoodText).not.toContain('review-thread resolution');
  });

  it('the bot-resolve template does not claim to run after a successful verification', () => {
    expect(botResolveYml()).not.toMatch(/after a successful verification/i);
    expect(botResolveYml()).toContain('# Runs on every push to the PR');
  });
});
