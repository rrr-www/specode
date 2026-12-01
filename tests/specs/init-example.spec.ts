/**
 * Spec: `specode init --example` — a guided, hands-on demo of the core loop.
 * - writes specode-demo/ with an annotated implementation, a spec written
 *   against the node:test runner (no framework dependency), and a README
 *   walking through the lock → violate → restore/relock exercises
 * - the generated config covers the demo's spec files in specPaths (the
 *   implementation and README stay ordinary, unlocked files), so the demo
 *   spec is locked by the lock init writes — the exercises work at once
 * - green baseline: right after init + commit, `check` passes
 * - editing the demo spec afterwards is a SPEC_LOCK_VIOLATION; adding an
 *   escape hatch to the demo implementation is an ESCAPE_HATCH violation
 * - default off (Additive-Only): without --example nothing demo-like is
 *   written; existing demo files are never overwritten without --force
 */

import { afterAll, describe, expect, it } from 'vitest';
import { gitIn as git, newGitRepo } from './git-repo.js';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cmdInit } from '../../src/cli/commands/init.js';
import { cmdCheck } from '../../src/cli/commands/check.js';

const tmpRoots: string[] = [];

async function newGitDir(): Promise<string> {
  const r = newGitRepo('specode-example-', tmpRoots);
  mkdirSync(join(r, 'src'), { recursive: true });
  writeFileSync(join(r, 'package.json'), '{"name":"demo","type":"module"}\n');
  writeFileSync(join(r, 'src/index.ts'), 'export {};\n');
  git(r, ['add', '-A']);
  git(r, ['commit', '-qm', 'init']);
  return r;
}

/** Init --example in a repo where one demo-path file already exists as the user's own. */
async function initWithPreexistingDemoFile(rel: string, content: string) {
  const cwd = await newGitDir();
  mkdirSync(join(cwd, 'specode-demo'), { recursive: true });
  writeFileSync(join(cwd, rel), content);
  const res = await cmdInit({ cwd, example: true });
  return { cwd, res };
}

/** A repo with the demo written and committed — the exercises start from a clean baseline. */
async function committedDemoRepo(): Promise<string> {
  const cwd = await newGitDir();
  await cmdInit({ cwd, example: true });
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-qm', 'specode init']);
  return cwd;
}

afterAll(() => {
  for (const r of tmpRoots) rmSync(r, { recursive: true, force: true });
});

describe('init --example writes the demo', () => {
  it('writes specode-demo files and covers them in specPaths', async () => {
    const cwd = await newGitDir();
    const res = await cmdInit({ cwd, example: true });
    expect(res.error).toBeUndefined();
    expect(res.result?.written).toContain('specode-demo/calculator.ts');
    expect(res.result?.written).toContain('specode-demo/calculator.spec.ts');
    expect(res.result?.written).toContain('specode-demo/README.md');
    expect(res.result?.specPaths).toContain('specode-demo/**/*.spec.ts');
    const config = readFileSync(join(cwd, 'specode.yaml'), 'utf8');
    expect(config).toContain('specode-demo/**/*.spec.ts');
  });

  it('the init lock pins the demo spec, so the exercises work immediately', async () => {
    const cwd = await newGitDir();
    await cmdInit({ cwd, example: true });
    const lock = JSON.parse(readFileSync(join(cwd, '.specode.lock.json'), 'utf8')) as { files: Record<string, unknown> };
    expect(Object.keys(lock.files)).toContain('specode-demo/calculator.spec.ts');
  });

  it('the demo spec uses the node:test runner — no framework dependency', async () => {
    const cwd = await newGitDir();
    await cmdInit({ cwd, example: true });
    const spec = readFileSync(join(cwd, 'specode-demo/calculator.spec.ts'), 'utf8');
    expect(spec).toContain('node:test');
    expect(spec).not.toMatch(/vitest|jest|mocha/);
  });

  it('the README walks through the lock violation exercise', async () => {
    const cwd = await newGitDir();
    await cmdInit({ cwd, example: true });
    const readme = readFileSync(join(cwd, 'specode-demo/README.md'), 'utf8');
    expect(readme).toMatch(/specode check/);
    expect(readme).toMatch(/specode lock --reason/);
  });

  it('default off: without --example nothing demo-like is written', async () => {
    const cwd = await newGitDir();
    const res = await cmdInit({ cwd });
    expect(res.result?.written.some((w) => w.startsWith('specode-demo/'))).toBe(false);
    expect(res.result?.specPaths ?? []).not.toContain('specode-demo/**/*.spec.ts');
  });

  it('never overwrites existing demo files without --force', async () => {
    const { cwd, res } = await initWithPreexistingDemoFile('specode-demo/README.md', 'mine\n');
    expect(res.result?.skipped).toContain('specode-demo/README.md');
    expect(readFileSync(join(cwd, 'specode-demo/README.md'), 'utf8')).toBe('mine\n');
  });

  it('a pre-existing demo spec the user never opted into is not locked: specPaths stays unextended', async () => {
    const { res } = await initWithPreexistingDemoFile('specode-demo/calculator.spec.ts', '// my own file\n');
    expect(res.result?.skipped).toContain('specode-demo/calculator.spec.ts');
    expect(res.result?.specPaths ?? []).not.toContain('specode-demo/**/*.spec.ts');
  });
});

describe('the demo exercises actually behave as the README promises', () => {
  it('baseline: check passes right after init + commit', async () => {
    const cwd = await committedDemoRepo();
    const res = await cmdCheck({ cwd });
    expect(res.error).toBeUndefined();
    expect(res.result?.exitCode).toBe(0);
  });

  it('editing the locked demo spec is a SPEC_LOCK_VIOLATION', async () => {
    const cwd = await committedDemoRepo();
    const specPath = join(cwd, 'specode-demo/calculator.spec.ts');
    writeFileSync(specPath, `${readFileSync(specPath, 'utf8')}\n// weakened\n`);
    const res = await cmdCheck({ cwd });
    const codes = (res.result?.pipeline.violations ?? []).map((v) => v.code);
    expect(codes).toContain('SPEC_LOCK_VIOLATION');
  });

  it('an escape hatch added to the demo implementation is an ESCAPE_HATCH violation', async () => {
    const cwd = await committedDemoRepo();
    writeFileSync(join(cwd, 'src/hatch.ts'), 'export const x = 1 as any;\n');
    const res = await cmdCheck({ cwd });
    const violations = res.result?.pipeline.violations ?? [];
    expect(violations.some((v) => v.code === 'ESCAPE_HATCH' && v.file === 'src/hatch.ts')).toBe(true);
  });
});

describe('init output guides the next step', () => {
  it('points at the demo tour when --example wrote it', async () => {
    const cwd = await newGitDir();
    const res = await cmdInit({ cwd, example: true });
    expect(res.result).toBeDefined();
    if (res.result === undefined) return;
    const { initView } = await import('../../src/cli/views-core.js');
    const out = initView.text(res.result, false, 'en').stdout ?? '';
    // The guidance names the tour as a next step — the file list alone
    // mentioning the path is not enough.
    expect(out).toContain('specode-demo/README.md');
    expect(out).toMatch(/learn the core loop|five-minute tour/);
  });

  it('does not mention the demo without --example', async () => {
    const cwd = await newGitDir();
    const res = await cmdInit({ cwd });
    expect(res.result).toBeDefined();
    if (res.result === undefined) return;
    const { initView } = await import('../../src/cli/views-core.js');
    const out = initView.text(res.result, false, 'en').stdout ?? '';
    expect(out).not.toContain('specode-demo');
  });
});
