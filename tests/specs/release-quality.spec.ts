/**
 * Release quality gates: the fast-path budget and adversarial detection
 * benchmark are CI-enforced, the build is portable, and portability is
 * exercised outside Linux.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import vitestConfig from '../../vitest.config.js';

interface PackageFile {
  repository?: { url?: string };
  bugs?: string;
  homepage?: string;
  scripts: Record<string, string>;
}
interface Workflow {
  jobs: Record<string, { 'runs-on'?: unknown; strategy?: { matrix?: { os?: unknown } }; steps?: { run?: string }[] }>;
}
interface CoverageConfig {
  include?: unknown;
  exclude?: unknown;
  thresholds?: Record<string, unknown>;
}
interface SpecLock {
  reason?: unknown;
}
interface VitestProject {
  test?: {
    name?: unknown;
    include?: unknown;
    exclude?: unknown;
    globalSetup?: unknown;
  };
}
interface VitestTestConfig {
  coverage?: CoverageConfig;
  include?: unknown;
  exclude?: unknown;
  globalSetup?: unknown;
  projects?: VitestProject[];
  hookTimeout?: unknown;
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as PackageFile;
const specLock = JSON.parse(readFileSync('.specode.lock.json', 'utf8')) as SpecLock;
const ci = parseYaml(readFileSync('.github/workflows/ci.yml', 'utf8')) as Workflow;
const publish = parseYaml(readFileSync('.github/workflows/publish.yml', 'utf8')) as Workflow;
const allRuns = Object.values(ci.jobs).flatMap((j) => (j.steps ?? []).map((s) => s.run ?? ''));
const testConfig = (vitestConfig as { test?: VitestTestConfig }).test;
const coverage = testConfig?.coverage;
const benchScript = readFileSync('scripts/bench.mjs', 'utf8');

describe('release quality gates', () => {
  it('CI enforces the performance budget and the adversarial detection benchmark', () => {
    expect(allRuns).toContain('npm run bench');
    expect(allRuns).toContain('npm run benchmark');
  });

  it('the publish workflow re-runs both benchmarks before a release', () => {
    const runs = Object.values(publish.jobs).flatMap((j) => (j.steps ?? []).map((s) => s.run ?? ''));
    expect(runs).toContain('npm run bench');
    expect(runs).toContain('npm run benchmark');
  });

  it('the publish workflow installs the trusted-publishing npm client reproducibly', () => {
    const runs = Object.values(publish.jobs).flatMap((j) => (j.steps ?? []).map((s) => s.run ?? ''));
    expect(runs).toContain('npm install -g npm@11.5.1');
    expect(runs).not.toContain('npm install -g npm@latest');
  });

  it('the build and postbuild steps are portable Node rather than shell-quoted or POSIX-only commands', () => {
    expect(pkg.scripts['build']).toBe('node scripts/build.mjs');
    expect(pkg.scripts['build']).not.toContain('--banner');
    const build = readFileSync('scripts/build.mjs', 'utf8');
    expect(build).toContain("import { build } from 'esbuild'");
    expect(build).toContain('banner: {');
    expect(pkg.scripts['postbuild']).toBe('node scripts/postbuild.mjs');
    expect(pkg.scripts['postbuild']).not.toContain('chmod');
  });

  it('the performance benchmark writes its synthetic spec before init so the lock covers it', () => {
    const specAt = benchScript.indexOf('bench.spec.ts');
    const initAt = benchScript.indexOf("run(['init', '--greenfield'])");
    const lockAt = benchScript.indexOf("run(['lock'])");
    expect(specAt).toBeGreaterThanOrEqual(0);
    expect(initAt).toBeGreaterThan(specAt);
    expect(lockAt).toBeGreaterThan(initAt);
  });

  it('the spec lock records why it was updated', () => {
    expect(specLock.reason).toBeTypeOf('string');
    expect((specLock.reason as string).trim()).not.toBe('');
  });

  it('the CLI bundle is built only for e2e tests and rebuilt on watch reruns', () => {
    expect(testConfig?.globalSetup).toBeUndefined();
    expect(testConfig?.include).toContain('tests/!(e2e)/**/*.test.ts');
    expect(testConfig?.exclude ?? []).not.toContain('tests/e2e/**');
    expect(testConfig?.projects).toEqual([
      {
        extends: true,
        test: expect.objectContaining({ name: 'default' }),
      },
      {
        extends: false,
        test: expect.objectContaining({
          name: 'e2e',
          include: ['tests/e2e/**/*.test.ts'],
          globalSetup: './tests/e2e/global-setup.ts',
          testTimeout: 30_000,
          env: { SPECODE_LANG: 'en' },
        }),
      },
    ]);
    const setup = readFileSync('tests/e2e/global-setup.ts', 'utf8');
    expect(setup).toContain('project.onTestsRerun');
    expect(setup).toContain('buildCli');
    expect(setup).toContain('catch');
    expect(setup).toMatch(/writeFileSync\(CLI/);
  });

  it('cleanup hooks get enough time for serial Windows removal retries (~10s each)', () => {
    expect(testConfig?.hookTimeout).toBeGreaterThanOrEqual(30_000);
  });

  it('CI exercises the test suite and build on Windows and macOS', () => {
    const portable = ci.jobs['portability'];
    expect(portable?.strategy?.matrix?.os).toEqual(['windows-latest', 'macos-latest']);
    const runs = (portable?.steps ?? []).map((s) => s.run ?? '');
    expect(runs).toContain('npm test');
    expect(runs).toContain('npm run build');
  });

  it('the dogfood step withholds the LLM key from pull_request runs (it executes PR-built code)', () => {
    const verify = ci.jobs['verify'] as { steps?: { run?: string; env?: Record<string, unknown> }[] } | undefined;
    const dogfood = (verify?.steps ?? []).find((s) => (s.run ?? '').includes('cli.js ci'));
    expect(dogfood, 'specode ci dogfood step').toBeDefined();
    const key = String(dogfood?.env?.['SPECODE_LLM_API_KEY'] ?? '');
    expect(key).toContain('pull_request');
    expect(key).toContain('secrets.SPECODE_LLM_API_KEY');
  });

  it('dependency installs never run package scripts in CI (the lockfile is PR-controlled input)', () => {
    const ciRuns = Object.values(ci.jobs).flatMap((j) => (j.steps ?? []).map((s) => s.run ?? ''));
    const pubRuns = Object.values(publish.jobs).flatMap((j) => (j.steps ?? []).map((s) => s.run ?? ''));
    for (const runs of [ciRuns, pubRuns]) {
      expect(runs).toContain('npm ci --ignore-scripts');
      expect(runs).not.toContain('npm ci');
    }
  });

  it('coverage measures the implementation apart from the process bootstrap while keeping the pure domain at the strict bar', () => {
    expect(coverage?.include).toEqual(['src/**']);
    expect(coverage?.exclude).toEqual(['src/index.ts']);
    expect(coverage?.thresholds).toMatchObject({ lines: 95, statements: 95, functions: 90, branches: 90 });
    expect(coverage?.thresholds?.['src/domain/**']).toMatchObject({ lines: 95, statements: 95, functions: 95, branches: 95 });
  });

  it('the dependency directory is ignored and not tracked in the repository', () => {
    expect(readFileSync('.gitignore', 'utf8')).toMatch(/^node_modules$/m);
    expect(execFileSync('git', ['ls-files', 'node_modules'], { shell: false, encoding: 'utf8' }).trim()).toBe('');
  });

  it('package metadata and the changelog name the canonical repository and package history consistently', () => {
    for (const url of [pkg.repository?.url, pkg.bugs, pkg.homepage]) {
      expect(url).toContain('github.com/rrr-www/specode');
      expect(url).not.toContain('github.com/rrr-www/codespec');
    }
    const changelog = readFileSync('CHANGELOG.md', 'utf8').replace(/\s+/g, ' ');
    expect(changelog).toContain('First public release on npm as `specode`');
    expect(changelog).not.toContain('the `specode` name was already taken');
  });
});
