/**
 * Deep Path correctness specs: coded errors that keep their code, SHA-256
 * object ids in persisted reports, Python `from pkg import name` boundaries,
 * the Tier-0 auto-merge kill switch, honest score display, literal glob
 * proposals, and half-specified `evidence` requests.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import picomatch from 'picomatch';
import { parse as parseYaml } from 'yaml';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorOutcome, failureFromError, toFailure } from '../../src/cli/errors.js';
import { renderFailure } from '../../src/cli/dispatch.js';
import { PipelineError } from '../../src/cli/pipeline.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdMutate } from '../../src/cli/commands/mutate.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import { cmdLearn } from '../../src/cli/commands/learn.js';
import { cmdEvidence } from '../../src/cli/commands/evidence.js';
import { parseMutationReportFile } from '../../src/domain/mutation.js';
import { parseAuditFile } from '../../src/domain/audit.js';
import { analyzeGaps, parseGitLog, parseLearnFile } from '../../src/domain/learn.js';
import { checkBoundaries } from '../../src/domain/boundary.js';
import { renderDecisionCard } from '../../src/domain/decision-card.js';
import type { DecisionCardInput } from '../../src/domain/decision-card.js';
import { parseConfig } from '../../src/domain/config.js';
import type { BoundaryRule, SpecodeConfig } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { TIER0_AUTOMERGE_YML } from '../../src/templates/workflow.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(yaml: string, init = true): string {
  const dir = mkdtempSync(join(tmpdir(), 'specode-deepfix-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'specode.yaml'), yaml);
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'calc.ts'), 'export const pos = (x: number) => x > 0;\n');
  if (!init) return dir;
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return dir;
}

const YAML = 'version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/**"]\n';
const WITH_CMD = `${YAML}mutation:\n  testCommand: ["node", "-e", "0"]\n`;

function config(yaml: string): SpecodeConfig {
  const res = parseConfig(yaml);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

describe('PipelineError keeps its machine code (never CONFIG_INVALID)', () => {
  it('`check --base ""` is BASE_REF_EMPTY, without a bogus specode.yaml location', async () => {
    const out = await cmdCheck({ cwd: repo(YAML), base: '' });
    const f = toFailure('check', out);
    expect(f.code).toBe('BASE_REF_EMPTY');
    expect(f.file).toBeUndefined();
    expect(f.why).toContain('empty base ref');
    expect(f.fix).toContain('--base origin/main');
    const doc: unknown = JSON.parse(renderFailure('check', f, { json: true, color: false }).stdout);
    expect(doc).toMatchObject({ ok: false, code: 'BASE_REF_EMPTY' });
    expect(doc).not.toHaveProperty('file');
  });

  it.each([
    ['LOCK_WRITE_FAILED', '.specode.lock.json'],
    ['FILE_UNREADABLE', 'src/secret.ts'],
    ['CONFIG_UNREADABLE', 'C:\\repo\\specode.yaml'],
  ])('a thrown %s points at its own file with the issue Why/Fix', (code, path) => {
    const e = new PipelineError(`cannot use ${path}`, [{ path, message: 'the why', fix: 'the fix' }], code);
    const expected = { code, file: path.replace(/\\/g, '/'), why: 'the why', fix: 'the fix' };
    expect(failureFromError(e)).toMatchObject(expected);
    // Commands that catch the error hand the code over structurally and classify the same way.
    expect(toFailure('lock', errorOutcome(e) ?? {})).toMatchObject(expected);
    expect(toFailure('lock', { error: e.message, issues: e.issues, code })).toMatchObject(expected);
  });

  it('uncoded pipeline errors are still config failures', () => {
    const invalid = new PipelineError('invalid config', [{ path: 'mode', message: 'bad', fix: 'use enforce' }]);
    expect(failureFromError(invalid)).toMatchObject({ code: 'CONFIG_INVALID', file: 'specode.yaml' });
    expect(failureFromError(new PipelineError('specode.yaml not found at /x — run `specode init` first.'))?.code).toBe('CONFIG_NOT_FOUND');
    // A message that merely looks like `WORD: …` is not promoted to a code.
    expect(toFailure('check', { error: 'YAML: bad indent', issues: [{ path: 'mode', message: 'm', fix: 'f' }] }).code).toBe('CONFIG_INVALID');
  });
});

describe('git failures in deep-path commands carry the same codes as `check`', () => {
  it('mutate / audit with an unknown --base → REF_NOT_FOUND with the --base fix', async () => {
    const dir = repo(WITH_CMD);
    const checked = toFailure('check', await cmdCheck({ cwd: dir, base: 'no-such-ref' }));
    expect(checked.code).toBe('REF_NOT_FOUND');
    for (const [name, out] of [
      ['mutate', await cmdMutate({ cwd: dir, base: 'no-such-ref' })],
      ['audit', await cmdAudit({ cwd: dir, base: 'no-such-ref' }, { env: {} })],
    ] as const) {
      const f = toFailure(name, out);
      expect(f.code, name).toBe('REF_NOT_FOUND');
      expect(f.fix, name).toBe(checked.fix);
    }
  });

  it('learn outside a work tree → NOT_A_GIT_REPO', async () => {
    const f = toFailure('learn', await cmdLearn({ cwd: repo(YAML, false) }));
    expect(f.code).toBe('NOT_A_GIT_REPO');
    expect(f.fix).toContain('git init');
  });
});

describe('SHA-256 repositories (64-hex object ids)', () => {
  const SHA1 = 'a'.repeat(40);
  const SHA256 = 'b'.repeat(64);

  it.each([SHA1, SHA256])('reports bound to %s parse', (sha) => {
    const mutation = { version: 1, sha, recordedAt: 't', score: 1, killed: 1, survived: 0, timeouts: 0, survivors: [] };
    expect(parseMutationReportFile(JSON.stringify(mutation))?.sha).toBe(sha);
    expect(parseAuditFile(JSON.stringify({ version: 1, sha, source: 'deterministic', findings: [] }))?.sha).toBe(sha);
    const learn = { version: 1, sha, recordedAt: 't', scanned: 0, incidents: [], proposals: [] };
    expect(parseLearnFile(JSON.stringify(learn))?.sha).toBe(sha);
  });

  it.each(['c'.repeat(39), 'c'.repeat(41), 'c'.repeat(63), 'c'.repeat(65), 'C'.repeat(40), 'g'.repeat(64)])(
    'reports bound to the non-sha %s are rejected',
    (sha) => {
      expect(parseAuditFile(JSON.stringify({ version: 1, sha, source: 'deterministic', findings: [] }))).toBeNull();
      const learn = { version: 1, sha, recordedAt: 't', scanned: 0, incidents: [], proposals: [] };
      expect(parseLearnFile(JSON.stringify(learn))).toBeNull();
    },
  );

  it('parseGitLog keeps 64-hex commits', () => {
    const log = `\x1f${SHA256}\x1fRevert "x"\n\nsrc/a.ts\n\x1f${SHA1}\x1ffeat: y\n\nsrc/b.ts\n`;
    expect(parseGitLog(log).map((c) => c.sha)).toEqual([SHA256, SHA1]);
    expect(parseGitLog(`\x1f${'d'.repeat(65)}\x1fnope\n`)).toEqual([]);
  });
});

describe('Python: `from pkg import name` is checked as `pkg/name`', () => {
  const RULE: BoundaryRule = { name: 'purity', from: ['src/domain/**'], forbidImports: ['src/adapters/**'] };
  const scan = (content: string, rules: readonly BoundaryRule[] = [RULE]) =>
    checkBoundaries([{ path: toPosixPath('src/domain/s.py'), content }], rules);

  it.each([
    'from src import adapters',
    'from src import models, adapters as a',
    'from src import (\n    models,\n    adapters,\n)',
    'from src.adapters import git',
    'import src.adapters.git',
    'from .. import adapters',
    'from ..adapters import git',
  ])('%s → one violation', (src) => {
    const v = scan(src);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ code: 'BOUNDARY_VIOLATION', file: 'src/domain/s.py', line: 1 });
  });

  it('names the imported submodule in the violation', () => {
    expect(scan('from src import adapters')[0]?.imported).toBe('src.adapters');
  });

  it('does not flag unrelated names or star imports', () => {
    expect(scan('from src import models\nfrom src import *\nfrom srcx import adapters')).toEqual([]);
    expect(scan('from src import adapters_api')).toEqual([]);
  });

  it('an imported name is never mistaken for a forbidden package', () => {
    const pkg: BoundaryRule = { name: 'no-requests', from: ['src/domain/**'], forbidImports: ['requests'] };
    expect(scan('from mylib import requests', [pkg])).toEqual([]);
    expect(scan('from requests import get', [pkg])).toHaveLength(1);
  });
});

describe('Tier-0 auto-merge workflow', () => {
  interface Step { name?: string; if?: string; env?: Record<string, string>; run?: string }
  const wf = parseYaml(TIER0_AUTOMERGE_YML) as { jobs: Record<string, { steps: Step[] }> };
  const steps = Object.values(wf.jobs)[0]?.steps ?? [];
  const enable = steps.find((s) => s.run?.includes('--auto') === true);
  const disable = steps.find((s) => s.name === 'disable auto-merge when the gate no longer holds');

  it('disables auto-merge whenever the gate does not hold — even when the gate step itself failed', () => {
    expect(enable?.if).toBe("steps.gate.outputs.automerge == 'true'");
    expect(disable?.if).toBe("always() && steps.gate.outputs.automerge != 'true'");
    expect(steps.indexOf(disable!)).toBeGreaterThan(steps.findIndex((s) => s.name === 'gate on tier0'));
  });

  it('does not fail when auto-merge was never enabled, and passes the PR number through env', () => {
    expect(disable?.env).toEqual({
      GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}',
      GH_REPO: '${{ github.repository }}',
      PR_NUMBER: '${{ github.event.pull_request.number }}',
      HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
      EVENT_AT: '${{ github.event.pull_request.updated_at }}',
    });
    expect(disable?.run).not.toContain('${{');
    expect(disable?.run).toContain('--json headRefOid,autoMergeRequest');
    expect(disable?.run).toMatch(/if \[ "\$\{stale\}" = "true" \]; then\s+gh pr merge "\$\{PR_NUMBER\}" --disable-auto/);
  });
});

describe('Decision Card mutation score never rounds up past the threshold', () => {
  const SHA = 'a'.repeat(40) as CommitSha;
  const input = (score: number): DecisionCardInput => ({
    headSha: SHA,
    certifiedSha: SHA,
    mode: 'enforce',
    risk: { tier: 'tier1', files: [] },
    specLock: { violations: [], addedSpecFiles: [], acknowledged: false },
    escapeHatchViolations: [],
    boundaryViolations: [],
    mutationReport: { version: 1, sha: SHA, recordedAt: 't', score, killed: 159, survived: 41, timeouts: 0, survivors: [] },
    evidenceRecords: [],
    evidenceViolations: [],
    sha: { status: 'verified', violations: [] },
    changedFiles: [],
    changedSpecFiles: [],
    addedTestNames: [],
    llmSpec: null,
    durationMs: 1,
  });

  it('0.795 is shown as 79%, 0.8 as 80%', () => {
    expect(renderDecisionCard(input(0.795))).toContain('| Mutation score | 79% (159 killed');
    expect(renderDecisionCard(input(0.8))).toContain('| Mutation score | 80% (');
  });

  it('PBT: the displayed percentage never exceeds the real score', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 1, noNaN: true }), (score) => {
        const shown = /\| Mutation score \| (\d+)%/.exec(renderDecisionCard(input(score)))?.[1];
        return shown !== undefined && Number(shown) <= score * 100 + 1e-6;
      }),
    );
  });
});

describe('learn: proposed tier2 globs match the incident file literally', () => {
  const cfg = config('version: 1\nspecPaths: ["tests/**"]\n');
  const propose = (file: string) =>
    analyzeGaps([{ kind: 'revert', sha: 'a'.repeat(40), subject: 'Revert', files: [toPosixPath(file)] }], cfg)[0];

  it.each(['src/(group)/x.ts', 'app/[id]/page.tsx', 'a/{b,c}/d.ts', 'w*ld/?/x.ts', '!neg/x.ts', '+(a)/@(b)/x.ts', '[slug].ts'])(
    '%s is covered by its own proposal',
    (file) => {
      const p = propose(file);
      expect(p?.kind).toBe('promote_tier2');
      expect(picomatch.isMatch(file, p?.glob ?? '', { dot: true })).toBe(true);
    },
  );

  it('escaped globs stay literal and the Fix is valid YAML that yields the glob', () => {
    const p = propose('src/(group)/x.ts');
    expect(picomatch.isMatch('src/group/x.ts', p?.glob ?? '', { dot: true })).toBe(false);
    const quoted = /^Add (.+) to riskTiers\.tier2 in specode\.yaml\.$/.exec(p?.fix ?? '')?.[1] ?? '';
    expect(parseYaml(quoted)).toBe(p?.glob);
    // Paths without glob metacharacters keep the plain proposal.
    expect(propose('src/api/h.ts')).toMatchObject({ glob: 'src/api/**', fix: 'Add "src/api/**" to riskTiers.tier2 in specode.yaml.' });
  });

  it('PBT: any path built from glob metacharacters is matched by its proposal', () => {
    const seg = fc.stringMatching(/^[a-z()[\]{}*?!+@|.-]{1,6}$/).filter((s) => s !== '.' && s !== '..');
    fc.assert(
      fc.property(fc.array(seg, { minLength: 1, maxLength: 4 }), (segs) => {
        const file = segs.join('/');
        const p = propose(file);
        return p !== undefined && p.glob !== undefined && picomatch.isMatch(file, p.glob, { dot: true });
      }),
    );
  });
});

describe('evidence: a half-specified recording request is a coded error', () => {
  const never = async (): Promise<never> => {
    throw new Error('the command must not run');
  };

  it('--kind without a command → EVIDENCE_COMMAND_MISSING', async () => {
    const out = await cmdEvidence({ cwd: repo(YAML), kind: 'tests' }, [], { runCommandImpl: never });
    expect(out.result).toBeUndefined();
    const f = toFailure('evidence', out);
    expect(f).toMatchObject({ code: 'EVIDENCE_COMMAND_MISSING' });
    expect(f.fix).toContain('specode evidence --kind tests -- <command...>');
    expect(renderFailure('evidence', f, { json: false, color: false }).code).toBe(2);
  });

  it('a command without --kind → EVIDENCE_KIND_MISSING', async () => {
    const out = await cmdEvidence({ cwd: repo(YAML) }, ['echo', 'hi'], { runCommandImpl: never });
    expect(out.result).toBeUndefined();
    const f = toFailure('evidence', out);
    expect(f).toMatchObject({ code: 'EVIDENCE_KIND_MISSING' });
    expect(f.fix).toContain('specode evidence --kind <name> -- echo hi');
    expect(f.why.length).toBeGreaterThan(0);
  });

  it('neither → still lists', async () => {
    const out = await cmdEvidence({ cwd: repo(YAML) }, [], { runCommandImpl: never });
    expect(out.result?.records).toEqual([]);
  });
});

describe('mutate --dry-run reports whether a test command is configured', () => {
  it.each([
    [WITH_CMD, true],
    [YAML, false],
  ])('testCommandConfigured for config %#', async (yaml, configured) => {
    const { result } = await cmdMutate({ cwd: repo(yaml), 'dry-run': true });
    expect(result?.testCommandConfigured).toBe(configured);
  });
});
