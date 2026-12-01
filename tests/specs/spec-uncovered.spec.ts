/**
 * Spec-coverage hole warnings: a file that LOOKS like a spec/test
 * (`*.test.ts`, `*.spec.ts`, `test_*.py`, `conftest.py`, …) but is not covered
 * by specPaths is never spec-locked — silent edits to it are invisible.
 * `check` warns (advisory, never a violation) when such a file is added or
 * renamed in the diff, and `check --json` carries the paths; `gc` reports a
 * single `spec_uncovered` finding across the whole tree — advisory there
 * too, so it never fails enforce mode on its own.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectEntropy } from '../../src/domain/gc.js';
import type { GcState } from '../../src/domain/gc.js';
import { parseConfig } from '../../src/domain/config.js';
import type { SpecodeConfig } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdGc } from '../../src/cli/commands/gc.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { checkView } from '../../src/cli/views-core.js';
import { checkReportSchema } from '../../src/cli/json-schema-reports.js';

const SHA = 'a'.repeat(40) as CommitSha;
const EMPTY_STATE: GcState = { mutation: null, audit: null, evidence: null, remediation: null, learn: null };

function cfg(yaml: string): SpecodeConfig {
  const res = parseConfig(yaml);
  if (!res.ok) throw new Error(`config failed: ${res.error.message}`);
  return res.value;
}

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const git = (cwd: string, args: readonly string[]): string => execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });

function repo(specPaths: string): string {
  const d = mkdtempSync(join(tmpdir(), 'specode-uncovered-'));
  roots.push(d);
  git(d, ['init', '-q', '-b', 'main']);
  git(d, ['config', 'user.email', 't@t.dev']);
  git(d, ['config', 'user.name', 't']);
  writeFileSync(join(d, 'specode.yaml'), `version: 1\nmode: enforce\nspecPaths: [${specPaths}]\n`);
  git(d, ['add', '-A']);
  git(d, ['commit', '-qm', 'base']);
  return d;
}

describe('gc: spec_uncovered', () => {
  const c = cfg('version: 1\nspecPaths: ["tests/**"]\n');

  it('flags spec-looking files that specPaths does not cover', () => {
    const files = ['tests/a.spec.ts', 'src/x.ts', 'tools/helper.spec.ts', 'pkg/test_util.py', 'pkg/conftest.py'].map(toPosixPath);
    const f = collectEntropy({ config: c, files, manifest: null, state: EMPTY_STATE, headSha: SHA });
    const uncovered = f.filter((x) => x.kind === 'spec_uncovered');
    expect(uncovered).toHaveLength(1);
    expect(uncovered[0]?.code).toBe('GC_ENTROPY');
    expect(uncovered[0]?.message).toContain('tools/helper.spec.ts');
    expect(uncovered[0]?.message).toContain('pkg/test_util.py');
    expect(uncovered[0]?.fix).toContain('specPaths');
  });

  it('does not flag spec-looking files specPaths already covers', () => {
    const files = ['tests/a.spec.ts', 'tests/deep/conftest.py', 'src/x.ts'].map(toPosixPath);
    const f = collectEntropy({ config: c, files, manifest: null, state: EMPTY_STATE, headSha: SHA });
    expect(f.filter((x) => x.kind === 'spec_uncovered')).toEqual([]);
  });

  it('does not flag plain source or doc files', () => {
    const files = ['src/x.ts', 'docs/guide.md', 'scripts/build.mjs'].map(toPosixPath);
    const f = collectEntropy({ config: c, files, manifest: null, state: EMPTY_STATE, headSha: SHA });
    expect(f.filter((x) => x.kind === 'spec_uncovered')).toEqual([]);
  });

  it('aggregates many uncovered files into one finding naming a capped sample', () => {
    const files = ['tests/a.spec.ts', ...Array.from({ length: 9 }, (_, i) => `more/t${i}.spec.ts`)].map(toPosixPath);
    const f = collectEntropy({ config: c, files, manifest: null, state: EMPTY_STATE, headSha: SHA });
    const uncovered = f.filter((x) => x.kind === 'spec_uncovered');
    expect(uncovered).toHaveLength(1);
    expect(uncovered[0]?.message).toContain('9');
  });
});

describe('check: uncovered spec candidate warning', () => {
  it('an added spec-looking file outside specPaths is listed on the pipeline and warned', async () => {
    const d = repo('"tests/**"');
    mkdirSync(join(d, 'tools'));
    writeFileSync(join(d, 'tools', 'helper.spec.ts'), 'export const x = 1;\n');
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const out = await cmdCheck({ cwd: d });
    const warnings = spy.mock.calls.map((c) => String(c[0])).join('');
    spy.mockRestore();
    const r = out.result;
    if (r === undefined) throw new Error(out.error ?? 'check failed');
    // Advisory only: never a violation, never a failing exit code.
    expect(r.exitCode).toBe(0);
    expect(r.pipeline.violations).toEqual([]);
    expect(r.pipeline.uncoveredSpecFiles).toEqual(['tools/helper.spec.ts']);
    expect(warnings).toContain('tools/helper.spec.ts');
    expect(warnings).toContain('specPaths');
  });

  it('a spec-looking file specPaths covers is not uncovered', async () => {
    const d = repo('"tests/**"');
    mkdirSync(join(d, 'tests'));
    writeFileSync(join(d, 'tests', 'fee.spec.ts'), 'export const x = 1;\n');
    const out = await cmdCheck({ cwd: d });
    const r = out.result;
    if (r === undefined) throw new Error(out.error ?? 'check failed');
    expect(r.pipeline.uncoveredSpecFiles).toEqual([]);
  });

  it('a modified (not added) uncovered spec-looking file stays quiet — no repeat noise', async () => {
    const d = repo('"tests/**"');
    mkdirSync(join(d, 'tools'));
    writeFileSync(join(d, 'tools', 'helper.spec.ts'), 'export const x = 1;\n');
    git(d, ['add', '-A']);
    git(d, ['commit', '-qm', 'add helper']);
    writeFileSync(join(d, 'tools', 'helper.spec.ts'), 'export const x = 2;\n');
    const out = await cmdCheck({ cwd: d });
    const r = out.result;
    if (r === undefined) throw new Error(out.error ?? 'check failed');
    expect(r.pipeline.uncoveredSpecFiles).toEqual([]);
  });

  it('a renamed file whose new path looks like a spec is uncovered', async () => {
    const d = repo('"tests/**"');
    mkdirSync(join(d, 'src'));
    writeFileSync(join(d, 'src', 'oldname.ts'), 'export const x = 1;\n');
    git(d, ['add', '-A']);
    git(d, ['commit', '-qm', 'add file']);
    git(d, ['mv', 'src/oldname.ts', 'src/newname.spec.ts']);
    const out = await cmdCheck({ cwd: d });
    const r = out.result;
    if (r === undefined) throw new Error(out.error ?? 'check failed');
    expect(r.pipeline.uncoveredSpecFiles).toEqual(['src/newname.spec.ts']);
  });

  it('check --json carries the uncovered paths, only when detected', async () => {
    const d = repo('"tests/**"');
    mkdirSync(join(d, 'tools'));
    writeFileSync(join(d, 'tools', 'helper.spec.ts'), 'export const x = 1;\n');
    const out = await cmdCheck({ cwd: d });
    const r = out.result;
    if (r === undefined) throw new Error(out.error ?? 'check failed');
    const doc = checkReportSchema.parse(JSON.parse(checkView.json(r)));
    expect(doc.uncoveredSpecFiles).toEqual(['tools/helper.spec.ts']);

    const clean = repo('"tests/**"');
    const cleanOut = await cmdCheck({ cwd: clean });
    const cleanR = cleanOut.result;
    if (cleanR === undefined) throw new Error(cleanOut.error ?? 'check failed');
    expect(JSON.parse(checkView.json(cleanR))).not.toHaveProperty('uncoveredSpecFiles');
  });
});

// POSIX filenames may contain control bytes (Windows forbids them): the
// warning must sanitise before the name reaches a terminal.
if (process.platform !== 'win32')
  it('strips control bytes from the warned path', async () => {
    const d = repo('"tests/**"');
    mkdirSync(join(d, 'tools'));
    writeFileSync(join(d, 'tools', 'evil\x1b[2K.spec.ts'), 'export const x = 1;\n');
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const out = await cmdCheck({ cwd: d });
    const warnings = spy.mock.calls.map((c) => String(c[0])).join('');
    spy.mockRestore();
    const r = out.result;
    if (r === undefined) throw new Error(out.error ?? 'check failed');
    expect(r.pipeline.uncoveredSpecFiles).toEqual(['tools/evil\x1b[2K.spec.ts']);
    expect(warnings).toContain('evil[2K.spec.ts');
    expect(warnings).not.toContain('\x1b');
  });

describe('gc: spec_uncovered is advisory', () => {
  it('a spec_uncovered finding alone does not fail enforce mode', async () => {
    const d = repo('"tests/**"');
    mkdirSync(join(d, 'tests'));
    writeFileSync(join(d, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
    mkdirSync(join(d, 'tools'));
    writeFileSync(join(d, 'tools', 'helper.spec.ts'), 'export const x = 1;\n');
    git(d, ['add', '-A']);
    git(d, ['commit', '-qm', 'add spec and uncovered helper']);
    await cmdLock({ cwd: d });
    const { result, error } = await cmdGc({ cwd: d });
    expect(error).toBeUndefined();
    expect(result!.findings.map((f) => f.kind)).toEqual(['spec_uncovered']);
    expect(result!.exitCode).toBe(0);
  });

  it('a blocking finding still fails enforce mode alongside spec_uncovered', async () => {
    const d = repo('"tests/**", "legacy/**"');
    mkdirSync(join(d, 'tests'));
    writeFileSync(join(d, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
    mkdirSync(join(d, 'tools'));
    writeFileSync(join(d, 'tools', 'helper.spec.ts'), 'export const x = 1;\n');
    git(d, ['add', '-A']);
    git(d, ['commit', '-qm', 'add spec and uncovered helper']);
    await cmdLock({ cwd: d });
    const { result, error } = await cmdGc({ cwd: d });
    expect(error).toBeUndefined();
    const kinds = result!.findings.map((f) => f.kind);
    expect(kinds).toContain('spec_uncovered');
    expect(kinds).toContain('dead_glob');
    expect(result!.exitCode).toBe(1);
  });
});
