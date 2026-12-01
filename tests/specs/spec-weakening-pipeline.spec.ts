/**
 * Spec weakening end to end against a real temp git repo: a weakened
 * assertion that is relocked (same test count) passes `check` with exit 0,
 * while the pipeline, `check --json` and the text output carry the advisory
 * signal. With no spec change there is no report and the JSON is unchanged.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { checkView } from '../../src/cli/views-core.js';
import { checkReportSchema } from '../../src/cli/json-schema-reports.js';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const git = (cwd: string, args: readonly string[]): string => execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });

function repo(spec: string): string {
  const d = mkdtempSync(join(tmpdir(), 'specode-weak-'));
  roots.push(d);
  git(d, ['init', '-q', '-b', 'main']);
  git(d, ['config', 'user.email', 't@t.dev']);
  git(d, ['config', 'user.name', 't']);
  writeFileSync(join(d, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n');
  mkdirSync(join(d, 'tests'));
  writeFileSync(join(d, 'tests', 'fee.spec.ts'), spec);
  git(d, ['add', '-A']);
  git(d, ['commit', '-qm', 'base']);
  return d;
}

const STRONG = 'it("fee", () => {\n  expect(fee(100)).toBe(500);\n  expect(fee(9000)).toBe(0);\n});\n';
const WEAK = 'it("fee", () => {\n  expect(fee(100)).toBeDefined();\n});\n';

describe('spec weakening through check', () => {
  it('a relocked weakened spec passes, with the signal in the pipeline, JSON and text', async () => {
    const d = repo(STRONG);
    writeFileSync(join(d, 'tests', 'fee.spec.ts'), WEAK);
    expect((await cmdLock({ cwd: d, reason: 'relock' })).result).toBeDefined();
    const out = await cmdCheck({ cwd: d });
    const r = out.result;
    if (r === undefined) throw new Error(out.error ?? 'check failed');
    expect(r.exitCode).toBe(0);
    expect(r.pipeline.violations.filter((v) => v.acknowledged !== true)).toEqual([]);
    expect(r.pipeline.specWeakening?.findings.map((f) => [f.line, f.kind, f.detail])).toEqual([
      [2, 'matcher_weakened', 'toBe → toBeDefined'],
      [3, 'assertions_removed', '-2 / +1'],
    ]);
    const doc = checkReportSchema.parse(JSON.parse(checkView.json(r)));
    expect(doc.specWeakening?.files).toEqual([{ file: 'tests/fee.spec.ts', assertionsRemoved: 2, assertionsAdded: 1 }]);
    expect(checkView.exitCode(r)).toBe(0);
    const text = checkView.text(r, false, 'en').stdout;
    expect(text).toContain('specode check passed');
    expect(text).toContain('tests/fee.spec.ts:2  Weaker matcher: toBe → toBeDefined');
    expect(checkView.text(r, false, 'ja').stdout).toContain('マッチャーの弱体化');
  });

  it('no spec change: no report internally, but the JSON field stays present and empty', async () => {
    const d = repo(STRONG);
    writeFileSync(join(d, 'readme.md'), 'x\n');
    const r = (await cmdCheck({ cwd: d })).result;
    expect(r?.pipeline.specWeakening).toBeNull();
    if (r === undefined) return;
    // The key is stable — consumers never branch on its presence.
    expect(JSON.parse(checkView.json(r)).specWeakening).toEqual({ findings: [], files: [] });
    expect(checkView.text(r, false, 'en').stdout).not.toContain('spec weakening');
  });

  it('--base analyzes the committed post-image, not the dirty worktree', async () => {
    const d = repo(STRONG);
    const base = git(d, ['rev-parse', 'HEAD']).trim();
    writeFileSync(join(d, 'tests', 'fee.spec.ts'), STRONG.replace('toBe(500)', 'toBe(501)'));
    git(d, ['commit', '-qam', 'test: retarget expectation']);
    // An uncommitted blank line shifts every worktree line number by one; the
    // committed diff's post-image (HEAD) still has the assertion on line 2.
    writeFileSync(join(d, 'tests', 'fee.spec.ts'), `\n${STRONG.replace('toBe(500)', 'toBe(501)')}`);
    const r = (await cmdCheck({ cwd: d, base })).result;
    expect(r?.pipeline.specWeakening?.findings.map((f) => [f.line, f.kind, f.detail])).toEqual([
      [2, 'expected_value_changed', '500 → 501'],
    ]);
    expect(r?.pipeline.specWeakening?.files[0]?.partial).toBeUndefined();
  });

  it('--base: weakening is judged on the commit while the lock still checks the worktree', async () => {
    const d = repo(STRONG);
    const base = git(d, ['rev-parse', 'HEAD']).trim();
    writeFileSync(join(d, 'tests', 'fee.spec.ts'), STRONG.replace('toBe(500)', 'toBe(501)'));
    expect((await cmdLock({ cwd: d, reason: 'relock after retarget' })).result).toBeDefined();
    git(d, ['commit', '-qam', 'test: retarget expectation and relock']);
    // Uncommitted drift past the locked sha: a lock violation even though the
    // base...HEAD diff sees none of it.
    writeFileSync(join(d, 'tests', 'fee.spec.ts'), STRONG.replace('toBe(500)', 'toBe(502)'));
    const r = (await cmdCheck({ cwd: d, base })).result;
    expect(r?.pipeline.specWeakening?.findings.map((f) => f.detail)).toEqual(['500 → 501']);
    expect(r?.pipeline.violations).toContainEqual(
      expect.objectContaining({ code: 'SPEC_LOCK_VIOLATION', file: 'tests/fee.spec.ts' }),
    );
  });
});
