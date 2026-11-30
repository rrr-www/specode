import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSpecSeparation, specChangeSets } from '../../src/domain/spec-separation.js';
import { evaluateRiskTier, fileTier } from '../../src/domain/risk-tier.js';
import { parseConfig } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { PosixPath } from '../../src/domain/types.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { localizeViolation } from '../../src/domain/i18n.js';
import type { ChangedFile } from '../../src/domain/diff-file.js';
import { checkView } from '../../src/cli/views-core.js';
import { renderDecisionCard } from '../../src/domain/decision-card.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';

/**
 * Spec/implementation separation: when one PR writes both a spec and the
 * tier2 code it constrains, the two can be fitted to each other — the lock
 * then pins whatever the code already does. With `specSeparation: tier2`,
 * such a PR is a SPEC_IMPL_COUPLED violation until a human acknowledges it
 * (`spec-change-approved`). Off unless configured (Additive-Only).
 */

const TIERS = { tier2: ['src/domain/**'], tier1: ['src/**'], tier0: ['docs/**'] };
const p = (s: string): PosixPath => toPosixPath(s);

function run(changed: readonly string[], spec: readonly string[], opts: { policy?: 'off' | 'tier2' | undefined; ack?: boolean } = {}) {
  return checkSpecSeparation({
    policy: 'policy' in opts ? opts.policy : 'tier2',
    changedSpecFiles: spec.map(p),
    risk: evaluateRiskTier([...changed, ...spec], TIERS),
    allowSpecChange: opts.ack === true,
  });
}

describe('checkSpecSeparation (pure)', () => {
  it('spec + tier2 source in one change → one SPEC_IMPL_COUPLED anchored at the first spec file', () => {
    const v = run(['src/domain/price.ts'], ['tests/specs/z.spec.ts', 'tests/specs/a.spec.ts']);
    expect(v).toHaveLength(1);
    expect(v[0]?.code).toBe('SPEC_IMPL_COUPLED');
    expect(v[0]?.file).toBe('tests/specs/a.spec.ts');
    expect(v[0]?.line).toBe(1);
    expect(v[0]?.message).toContain('src/domain/price.ts');
    expect(v[0]?.why.length).toBeGreaterThan(0);
    expect(v[0]?.fix).toContain('spec-change-approved');
    expect(v[0]?.fix).toContain('--allow-spec-change');
    expect(v[0]?.acknowledged).toBeUndefined();
  });

  it.each([
    ['policy absent', ['src/domain/price.ts'], ['tests/specs/a.spec.ts'], { policy: undefined }],
    ['policy off', ['src/domain/price.ts'], ['tests/specs/a.spec.ts'], { policy: 'off' as const }],
    ['spec only', [], ['tests/specs/a.spec.ts'], {}],
    ['impl only', ['src/domain/price.ts'], [], {}],
    ['tier1 impl + spec', ['src/cli/x.ts'], ['tests/specs/a.spec.ts'], {}],
    ['colocated test file is not impl', ['src/domain/price.test.ts'], ['tests/specs/a.spec.ts'], {}],
  ])('no violation: %s', (_l, changed, spec, opts) => {
    expect(run(changed, spec, opts)).toEqual([]);
  });

  it('a tier2 spec file is never counted as implementation of itself', () => {
    const v = checkSpecSeparation({
      policy: 'tier2',
      changedSpecFiles: [p('src/domain/price.spec.ts')],
      risk: evaluateRiskTier(['src/domain/price.spec.ts'], TIERS),
      allowSpecChange: false,
    });
    expect(v).toEqual([]);
  });

  it('governance files are not implementation (they have their own gate)', () => {
    const v = checkSpecSeparation({
      policy: 'tier2',
      changedSpecFiles: [p('tests/specs/a.spec.ts')],
      risk: evaluateRiskTier(['specode.yaml', 'tests/specs/a.spec.ts'], { tier2: ['**'], tier1: [], tier0: [] }),
      allowSpecChange: false,
    });
    expect(v).toEqual([]);
  });

  it('GitHub metadata paths are never implementation — a preset may rate .github/** tier2', () => {
    const tiers = { tier2: ['**'], tier1: [], tier0: [] };
    const meta = [
      '.github/PULL_REQUEST_TEMPLATE.md',
      '.github/PULL_REQUEST_TEMPLATE/bugfix.txt',
      '.github/pull_request_template/security.md',
      'pull_request_template/release.md',
      'docs/pull_request_template/hotfix.txt',
      '.github/ISSUE_TEMPLATE/bug.md',
      '.github/ISSUE_TEMPLATE/config.yml',
      '.github/ISSUE_TEMPLATE/form.yaml',
      '.github/DISCUSSION_TEMPLATE/general.yml',
      '.github/FUNDING.yml',
      '.github/CONTRIBUTING.md',
      '.github/README.md',
      'PULL_REQUEST_TEMPLATE.md',
      'PULL_REQUEST_TEMPLATE.txt',
      'docs/ISSUE_TEMPLATE.md',
      'docs/CODE_OF_CONDUCT.md',
      'LICENSE',
      'CITATION.cff',
    ];
    for (const file of meta) {
      const v = checkSpecSeparation({
        policy: 'tier2',
        changedSpecFiles: [p('tests/specs/a.spec.ts')],
        risk: evaluateRiskTier([file, 'tests/specs/a.spec.ts'], tiers),
        allowSpecChange: false,
      });
      expect(v, file).toEqual([]);
    }
  });

  it('GitHub paths that are NOT known metadata still count as implementation', () => {
    const tiers = { tier2: ['**'], tier1: [], tier0: [] };
    const notMeta = [
      '.github/dependabot.yml',
      '.github/labeler.yml',
      '.github/scripts/deploy.sh',
      // A template directory only hides the file forms GitHub reads there —
      // helper scripts, nested paths and wrong-extension files stay impl.
      '.github/ISSUE_TEMPLATE/validate.mjs',
      '.github/ISSUE_TEMPLATE/helper.sh',
      '.github/pull_request_template/merge.py',
      '.github/DISCUSSION_TEMPLATE/notes.md',
      '.github/ISSUE_TEMPLATE/nested/deep.md',
      'docs/pull_request_template/helper.sh',
    ];
    for (const file of notMeta) {
      const v = checkSpecSeparation({
        policy: 'tier2',
        changedSpecFiles: [p('tests/specs/a.spec.ts')],
        risk: evaluateRiskTier([file, 'tests/specs/a.spec.ts'], tiers),
        allowSpecChange: false,
      });
      expect(v.map((x) => x.code), file).toEqual(['SPEC_IMPL_COUPLED']);
      expect(v[0]?.message).toContain(file);
    }
  });

  it('in one template directory: the template is metadata, its helper script still couples', () => {
    const v = checkSpecSeparation({
      policy: 'tier2',
      changedSpecFiles: [p('tests/specs/validate.spec.ts')],
      risk: evaluateRiskTier(
        ['.github/ISSUE_TEMPLATE/form.yml', '.github/ISSUE_TEMPLATE/validate.mjs', 'tests/specs/validate.spec.ts'],
        { tier2: ['**'], tier1: [], tier0: [] },
      ),
      allowSpecChange: false,
    });
    expect(v.map((x) => x.code)).toEqual(['SPEC_IMPL_COUPLED']);
    expect(v[0]?.message).toContain('.github/ISSUE_TEMPLATE/validate.mjs');
    expect(v[0]?.message).not.toContain('form.yml');
  });

  it('a metadata path does not mask a real impl change in the same diff', () => {
    const v = checkSpecSeparation({
      policy: 'tier2',
      changedSpecFiles: [p('tests/specs/a.spec.ts')],
      risk: evaluateRiskTier(['.github/PULL_REQUEST_TEMPLATE.md', 'src/domain/x.ts', 'tests/specs/a.spec.ts'], {
        tier2: ['src/domain/**', '.github/**'],
        tier1: [],
        tier0: [],
      }),
      allowSpecChange: false,
    });
    expect(v).toHaveLength(1);
    expect(v[0]?.message).toContain('src/domain/x.ts');
    expect(v[0]?.message).not.toContain('PULL_REQUEST_TEMPLATE');
  });

  it('anchors at a spec file that still exists, not a deleted one', () => {
    const v = checkSpecSeparation({
      policy: 'tier2',
      changedSpecFiles: [p('tests/specs/a.spec.ts'), p('tests/specs/b.spec.ts')],
      deletedSpecFiles: [p('tests/specs/a.spec.ts')],
      risk: evaluateRiskTier(['src/domain/price.ts', 'tests/specs/a.spec.ts', 'tests/specs/b.spec.ts'], TIERS),
      allowSpecChange: false,
    });
    expect(v[0]?.file).toBe('tests/specs/b.spec.ts');
  });

  it('only deleted specs left → anchors at the deleted path (nothing else to point at)', () => {
    const v = checkSpecSeparation({
      policy: 'tier2',
      changedSpecFiles: [p('tests/specs/a.spec.ts')],
      deletedSpecFiles: [p('tests/specs/a.spec.ts')],
      risk: evaluateRiskTier(['src/domain/price.ts', 'tests/specs/a.spec.ts'], TIERS),
      allowSpecChange: false,
    });
    expect(v[0]?.file).toBe('tests/specs/a.spec.ts');
  });

  it('a spec renamed out of specPaths is one spec change — the move target is not impl too', () => {
    const v = checkSpecSeparation({
      policy: 'tier2',
      changedSpecFiles: [p('src/specs/price.ts')],
      deletedSpecFiles: [p('src/specs/price.ts')],
      specRenameTargets: [p('tests/legacy/price.ts')],
      // The move target keeps the old path's tier2 rating, like the real risk pass.
      risk: evaluateRiskTier(['tests/legacy/price.ts'], { tier2: ['**'], tier1: [], tier0: [] }),
      allowSpecChange: false,
    });
    expect(v).toEqual([]);
  });

  it('a spec rename-out plus a real tier2 change still violates — anchored at the old spec path', () => {
    const v = checkSpecSeparation({
      policy: 'tier2',
      changedSpecFiles: [p('src/specs/price.ts')],
      deletedSpecFiles: [p('src/specs/price.ts')],
      specRenameTargets: [p('tests/legacy/price.ts')],
      risk: evaluateRiskTier(['tests/legacy/price.ts', 'src/domain/x.ts'], TIERS),
      allowSpecChange: false,
    });
    expect(v).toHaveLength(1);
    expect(v[0]?.file).toBe('src/specs/price.ts');
    expect(v[0]?.message).toContain('src/domain/x.ts');
    expect(v[0]?.message).not.toContain('tests/legacy/price.ts');
  });

  it('spec-change-approved acknowledges it (human reviewed the spec)', () => {
    expect(run(['src/domain/price.ts'], ['tests/specs/a.spec.ts'], { ack: true })[0]?.acknowledged).toBe(true);
  });

  it('is fully translated for Japanese output (message, Why, Fix)', () => {
    const v = run(['src/domain/price.ts'], ['tests/specs/a.spec.ts'])[0]!;
    const ja = localizeViolation(v, 'ja');
    expect(ja.message).toBe('仕様と tier2 の実装が同じ変更で書き換えられています: src/domain/price.ts');
    expect(ja.why).not.toBe(v.why);
    expect(ja.fix).toContain('spec-change-approved');
    expect(ja.fix).not.toBe(v.fix);
  });

  it('long impl lists are summarised, not dumped', () => {
    const impl = Array.from({ length: 8 }, (_, i) => `src/domain/f${i}.ts`);
    const v = run(impl, ['tests/specs/a.spec.ts']);
    expect(v[0]?.message).toContain('+5 more');
  });

  it('PBT: result is independent of input order', () => {
    const file = fc.constantFrom('src/domain/a.ts', 'src/domain/b.ts', 'src/cli/c.ts', 'docs/d.md');
    const spec = fc.constantFrom('tests/specs/a.spec.ts', 'tests/specs/b.spec.ts');
    fc.assert(
      fc.property(fc.uniqueArray(file), fc.uniqueArray(spec), (changed, specs) => {
        const a = run(changed, specs);
        const b = run([...changed].reverse(), [...specs].reverse());
        return JSON.stringify(a) === JSON.stringify(b);
      }),
    );
  });
});

describe('specChangeSets: both sides of a spec rename are classified once', () => {
  const file = (path: string, opts: Partial<ChangedFile> = {}): ChangedFile => ({
    path: p(path),
    status: 'modified',
    addedLines: [],
    removedLineCount: 0,
    isBinary: false,
    hunkCount: 0,
    ...opts,
  });
  const spec = (path: PosixPath) => path.startsWith('tests/specs/') || path.startsWith('src/specs/');
  const ownTier = (path: PosixPath) => fileTier(path, TIERS);

  it('a spec moved out unchanged: old path is the (deleted) spec change, the target is not impl', () => {
    const s = specChangeSets(
      [file('tests/legacy/price.ts', { status: 'renamed', oldPath: p('tests/specs/price.ts') })],
      spec,
      ownTier,
    );
    expect(s.changedSpecFiles).toEqual(['tests/specs/price.ts']);
    expect(s.deletedSpecFiles).toEqual(['tests/specs/price.ts']);
    expect(s.specRenameTargets).toEqual(['tests/legacy/price.ts']);
  });

  it('a spec moved INTO a tier2 path and edited keeps the target as an impl change', () => {
    const s = specChangeSets(
      [file('src/domain/price.ts', { status: 'renamed', oldPath: p('tests/specs/price.ts'), hunkCount: 1 })],
      spec,
      ownTier,
    );
    expect(s.changedSpecFiles).toEqual(['tests/specs/price.ts']);
    expect(s.specRenameTargets).toEqual([]);
  });

  it('a spec moved into a tier2 path WITHOUT edits stays excluded (a pure move adds no impl weight)', () => {
    const s = specChangeSets(
      [file('src/domain/price.ts', { status: 'renamed', oldPath: p('tests/specs/price.ts') })],
      spec,
      ownTier,
    );
    expect(s.specRenameTargets).toEqual(['src/domain/price.ts']);
  });

  it('an edited move whose target only INHERITS the old path\'s tier stays excluded', () => {
    // src/specs/** is tier2 under `src/**` below; docs/ is not — the merged
    // risk pass would still rate the target tier2 from the old path alone.
    const tiers = { tier2: ['src/**'], tier1: [], tier0: [] };
    const s = specChangeSets(
      [file('docs/price.ts', { status: 'renamed', oldPath: p('src/specs/price.ts'), hunkCount: 2 })],
      (path) => path.startsWith('src/specs/'),
      (path) => fileTier(path, tiers),
    );
    expect(s.changedSpecFiles).toEqual(['src/specs/price.ts']);
    expect(s.specRenameTargets).toEqual(['docs/price.ts']);
  });
});

describe('config: specSeparation is optional (Additive-Only)', () => {
  it('absent by default; accepts off and tier2; rejects anything else', () => {
    const base = 'version: 1\nspecPaths: ["tests/**"]\n';
    const none = parseConfig(base);
    expect(none.ok && none.value.specSeparation).toBeUndefined();
    for (const v of ['off', 'tier2']) {
      const r = parseConfig(`${base}specSeparation: ${v}\n`);
      expect(r.ok && r.value.specSeparation).toBe(v);
    }
    expect(parseConfig(`${base}specSeparation: always\n`).ok).toBe(false);
  });
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(extra: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'specode-sep-'));
  dirs.push(dir);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  mkdirSync(join(dir, 'src', 'domain'), { recursive: true });
  mkdirSync(join(dir, 'tests', 'specs'), { recursive: true });
  writeFileSync(
    join(dir, 'specode.yaml'),
    ['version: 1', 'specPaths: ["tests/specs/**"]', 'riskTiers:', '  tier2: ["src/domain/**"]', extra, ''].join('\n'),
  );
  writeFileSync(join(dir, 'src', 'domain', 'price.ts'), 'export const price = (n: number) => n;\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  // The PR: a brand-new spec (not locked, so no SPEC_LOCK_VIOLATION) plus the code it pins.
  writeFileSync(join(dir, 'src', 'domain', 'price.ts'), 'export const price = (n: number) => n * 2;\n');
  writeFileSync(join(dir, 'tests', 'specs', 'price.spec.ts'), 'it("doubles", () => {});\n');
  return dir;
}

describe('specode check: SPEC_IMPL_COUPLED end to end', () => {
  it('enforce → exit 1 with the violation', async () => {
    const res = await cmdCheck({ cwd: repo('mode: enforce\nspecSeparation: tier2') });
    const codes = res.result!.pipeline.violations.map((v) => v.code);
    expect(codes).toContain('SPEC_IMPL_COUPLED');
    expect(res.result!.exitCode).toBe(1);
  });

  it('observe → reported but exit 0 (not a governance violation)', async () => {
    const res = await cmdCheck({ cwd: repo('mode: observe\nspecSeparation: tier2') });
    expect(res.result!.pipeline.violations.map((v) => v.code)).toContain('SPEC_IMPL_COUPLED');
    expect(res.result!.exitCode).toBe(0);
  });

  it('--allow-spec-change acknowledges it → exit 0', async () => {
    const res = await cmdCheck({ cwd: repo('mode: enforce\nspecSeparation: tier2'), 'allow-spec-change': true });
    const v = res.result!.pipeline.violations.find((x) => x.code === 'SPEC_IMPL_COUPLED');
    expect(v?.acknowledged).toBe(true);
    expect(res.result!.exitCode).toBe(0);
  });

  it('check --json counts it in stats.specSeparationViolations', async () => {
    const res = await cmdCheck({ cwd: repo('mode: enforce\nspecSeparation: tier2') });
    const doc = JSON.parse(checkView.json(res.result!));
    expect(doc.stats.specSeparationViolations).toBe(1);
  });

  it('a spec renamed out of specPaths still couples the change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-sep-mv-'));
    dirs.push(dir);
    const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(dir, 'src', 'domain'), { recursive: true });
    mkdirSync(join(dir, 'tests', 'specs'), { recursive: true });
    writeFileSync(
      join(dir, 'specode.yaml'),
      'version: 1\nspecPaths: ["tests/specs/**"]\nriskTiers:\n  tier2: ["src/domain/**"]\nmode: enforce\nspecSeparation: tier2\n',
    );
    writeFileSync(join(dir, 'src', 'domain', 'price.ts'), 'export const price = (n: number) => n;\n');
    writeFileSync(join(dir, 'tests', 'specs', 'price.spec.ts'), 'it("one", () => {});\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    // The PR: the (unlocked) spec leaves specPaths while tier2 code changes.
    mkdirSync(join(dir, 'tests', 'integration'), { recursive: true });
    git(['mv', 'tests/specs/price.spec.ts', 'tests/integration/price.spec.ts']);
    writeFileSync(join(dir, 'src', 'domain', 'price.ts'), 'export const price = (n: number) => n * 2;\n');
    const res = await cmdCheck({ cwd: dir });
    const v = res.result!.pipeline.violations.find((x) => x.code === 'SPEC_IMPL_COUPLED');
    expect(v).toBeDefined();
    expect(v?.file).toBe('tests/specs/price.spec.ts');
    expect(res.result!.exitCode).toBe(1);
  });

  it('moving a spec out of specPaths alone does not couple the change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-sep-mvonly-'));
    dirs.push(dir);
    const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(dir, 'src', 'specs'), { recursive: true });
    mkdirSync(join(dir, 'tests', 'legacy'), { recursive: true });
    writeFileSync(
      join(dir, 'specode.yaml'),
      'version: 1\nspecPaths: ["src/specs/**"]\nriskTiers:\n  tier2: ["src/**"]\nmode: enforce\nspecSeparation: tier2\n',
    );
    writeFileSync(join(dir, 'src', 'specs', 'price.ts'), 'export const spec = 1;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    // The PR is ONLY the move: no tier2 implementation changes with it.
    git(['mv', 'src/specs/price.ts', 'tests/legacy/price.ts']);
    const res = await cmdCheck({ cwd: dir });
    expect(res.result!.pipeline.violations.map((x) => x.code)).not.toContain('SPEC_IMPL_COUPLED');
    expect(res.result!.exitCode).toBe(0);
  });

  it('a spec moved INTO a tier2 path and edited is impl too — still couples', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-sep-mvin-'));
    dirs.push(dir);
    const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(dir, 'src', 'domain'), { recursive: true });
    mkdirSync(join(dir, 'tests', 'specs'), { recursive: true });
    writeFileSync(
      join(dir, 'specode.yaml'),
      'version: 1\nspecPaths: ["tests/specs/**"]\nriskTiers:\n  tier2: ["src/domain/**"]\nmode: enforce\nspecSeparation: tier2\n',
    );
    writeFileSync(join(dir, 'tests', 'specs', 'price.ts'), 'export const price = (n: number) => n;\nexport const tax = 0.1;\nexport const keep = 1;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    // The PR: the spec becomes src/domain/price.ts WITH content edits, and
    // another spec is added — the moved-in file is a real impl change.
    git(['mv', 'tests/specs/price.ts', 'src/domain/price.ts']);
    writeFileSync(join(dir, 'src', 'domain', 'price.ts'), 'export const price = (n: number) => n * 1.1;\nexport const tax = 0.1;\nexport const keep = 1;\n');
    writeFileSync(join(dir, 'tests', 'specs', 'price.spec.ts'), 'it("pins price", () => {});\n');
    const res = await cmdCheck({ cwd: dir });
    const v = res.result!.pipeline.violations.find((x) => x.code === 'SPEC_IMPL_COUPLED');
    expect(v).toBeDefined();
    expect(v?.message).toContain('src/domain/price.ts');
    expect(res.result!.exitCode).toBe(1);
  });

  it('a spec moved INTO a tier2 path without edits stays excluded — no violation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-sep-mvin-pure-'));
    dirs.push(dir);
    const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(dir, 'src', 'domain'), { recursive: true });
    mkdirSync(join(dir, 'tests', 'specs'), { recursive: true });
    writeFileSync(
      join(dir, 'specode.yaml'),
      'version: 1\nspecPaths: ["tests/specs/**"]\nriskTiers:\n  tier2: ["src/domain/**"]\nmode: enforce\nspecSeparation: tier2\n',
    );
    writeFileSync(join(dir, 'tests', 'specs', 'price.ts'), 'export const price = (n: number) => n;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    // The PR is ONLY a content-preserving move into a tier2 path.
    git(['mv', 'tests/specs/price.ts', 'src/domain/price.ts']);
    const res = await cmdCheck({ cwd: dir });
    expect(res.result!.pipeline.violations.map((x) => x.code)).not.toContain('SPEC_IMPL_COUPLED');
    expect(res.result!.exitCode).toBe(0);
  });

  it('a spec moved out and edited, but to a path that only INHERITS tier2, stays excluded', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-sep-mvinh-'));
    dirs.push(dir);
    const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(dir, 'src', 'specs'), { recursive: true });
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(
      join(dir, 'specode.yaml'),
      'version: 1\nspecPaths: ["src/specs/**"]\nriskTiers:\n  tier2: ["src/**"]\nmode: enforce\nspecSeparation: tier2\n',
    );
    writeFileSync(join(dir, 'src', 'specs', 'price.ts'), 'export const spec = 1;\nexport const spec2 = 2;\nexport const keep = 3;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    // docs/price.ts is edited but not itself tier2 — its merged tier comes
    // only from the old spec path, so it adds no impl weight.
    git(['mv', 'src/specs/price.ts', 'docs/price.ts']);
    writeFileSync(join(dir, 'docs', 'price.ts'), 'export const spec = 1;\nexport const spec2 = 4;\nexport const keep = 3;\n');
    const res = await cmdCheck({ cwd: dir });
    expect(res.result!.pipeline.violations.map((x) => x.code)).not.toContain('SPEC_IMPL_COUPLED');
    expect(res.result!.exitCode).toBe(0);
  });

  it('check --json omits specSeparationViolations when the policy is not configured', async () => {
    const res = await cmdCheck({ cwd: repo('mode: enforce') });
    const doc = JSON.parse(checkView.json(res.result!));
    expect(doc.stats).not.toHaveProperty('specSeparationViolations');
  });

  it('not configured → the same PR passes (unchanged v0.x behaviour)', async () => {
    const res = await cmdCheck({ cwd: repo('mode: enforce') });
    expect(res.result!.pipeline.violations.map((v) => v.code)).not.toContain('SPEC_IMPL_COUPLED');
    expect(res.result!.exitCode).toBe(0);
  });
});

describe('Decision Card: spec/impl separation row', () => {
  const SHA = 'a'.repeat(40) as CommitSha;
  const input = (sep?: ReturnType<typeof run>) => ({
    headSha: SHA,
    certifiedSha: SHA,
    mode: 'enforce' as const,
    risk: { tier: 'tier1' as const, files: [] },
    specLock: { violations: [], addedSpecFiles: [], acknowledged: false },
    escapeHatchViolations: [],
    boundaryViolations: [],
    mutationReport: null,
    evidenceRecords: [],
    evidenceViolations: [],
    sha: { status: 'verified' as const, violations: [] },
    changedFiles: [],
    changedSpecFiles: [],
    addedTestNames: [],
    llmSpec: null,
    durationMs: 1,
    ...(sep !== undefined ? { specSeparationViolations: sep } : {}),
  });

  it('absent when not computed; clean / counted when computed', () => {
    expect(renderDecisionCard(input())).not.toContain('Spec/impl separation');
    expect(renderDecisionCard(input([]))).toContain('| Spec/impl separation | clean |');
    const coupled = run(['src/domain/price.ts'], ['tests/specs/a.spec.ts']);
    expect(renderDecisionCard(input(coupled))).toContain('| Spec/impl separation | 1 violation(s) |');
    expect(renderDecisionCard({ ...input(coupled), locale: 'ja' })).toContain('| 仕様と実装の分離 | 1 件の違反 |');
  });
});
