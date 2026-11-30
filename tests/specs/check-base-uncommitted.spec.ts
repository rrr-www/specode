/**
 * `check --base` compares commits only: uncommitted worktree changes are
 * outside the diff. When the worktree differs from HEAD, check must name what
 * it is not checking — a text note and `uncommittedChanges` in --json —
 * instead of passing while silently skipping those files. A plain `check`
 * (no --base) diffs the worktree, so it never prints the notice. specode's
 * own `.specode/*.json` state files never count as unchecked changes.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCheck } from '../../src/cli/commands/check.js';
import type { CheckResult } from '../../src/cli/commands/check.js';
import { checkView } from '../../src/cli/views-core.js';
import { checkReportSchema } from '../../src/cli/json-schema.js';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const git = (cwd: string, args: readonly string[]): string =>
  execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), 'specode-uncommitted-'));
  roots.push(d);
  git(d, ['init', '-q', '-b', 'main']);
  git(d, ['config', 'user.email', 't@t.dev']);
  git(d, ['config', 'user.name', 't']);
  writeFileSync(join(d, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n');
  mkdirSync(join(d, 'tests'));
  writeFileSync(join(d, 'tests', 'fee.spec.ts'), 'it("fee", () => expect(1).toBe(1));\n');
  git(d, ['add', '-A']);
  git(d, ['commit', '-qm', 'base']);
  return d;
}

async function check(d: string, extra: Record<string, string | boolean | undefined> = {}): Promise<CheckResult> {
  const out = await cmdCheck({ cwd: d, ...extra });
  if (out.result === undefined) throw new Error(out.error ?? 'check failed');
  return out.result;
}

function dirty(d: string): void {
  mkdirSync(join(d, 'src'), { recursive: true });
  writeFileSync(join(d, 'src', 'a.ts'), 'export const a = 1;\n'); // untracked
  writeFileSync(join(d, 'specode.yaml'), 'version: 1\nmode: observe\nspecPaths: ["tests/**"]\n'); // tracked, modified
}

describe('check --base names the uncommitted changes it does not check', () => {
  it('dirty worktree → paths in the pipeline, the JSON doc and a text note', async () => {
    const d = repo();
    dirty(d);
    // specode's own state files are not content the check verifies — they
    // must not inflate the notice.
    mkdirSync(join(d, '.specode'));
    writeFileSync(join(d, '.specode', 'audit.json'), '{}\n');

    const r = await check(d, { base: 'HEAD' });
    expect(r.pipeline.uncommittedPaths).toEqual(['specode.yaml', 'src/a.ts']);
    // A notice never changes the verdict.
    expect(r.exitCode).toBe(0);

    const doc = checkReportSchema.parse(JSON.parse(checkView.json(r)));
    expect(doc.uncommittedChanges).toEqual({ files: 2, paths: ['specode.yaml', 'src/a.ts'] });

    const text = checkView.text(r, false, 'en').stdout;
    expect(text).toContain('2 uncommitted file(s) not checked');
    expect(text).toContain('--base compares commits only');
  });

  it('the notice is printed under violations too, not only on green', async () => {
    const d = repo();
    const base = git(d, ['rev-parse', 'HEAD']).trim();
    mkdirSync(join(d, 'src'));
    writeFileSync(join(d, 'src', 'bad.ts'), 'export const x: any = 1;\n');
    git(d, ['add', '-A']);
    git(d, ['commit', '-qm', 'add escape hatch']);
    writeFileSync(join(d, 'src', 'c.ts'), 'export const c = 1;\n'); // uncommitted

    const r = await check(d, { base });
    expect(r.exitCode).toBe(1);
    const text = checkView.text(r, false, 'en').stdout;
    expect(text).toContain('ESCAPE_HATCH');
    expect(text).toContain('1 uncommitted file(s) not checked');
  });

  it('clean worktree → no pipeline paths, no JSON field, no note', async () => {
    const d = repo();
    const r = await check(d, { base: 'HEAD' });
    expect(r.pipeline.uncommittedPaths).toEqual([]);
    expect(JSON.parse(checkView.json(r))).not.toHaveProperty('uncommittedChanges');
    expect(checkView.text(r, false, 'en').stdout).not.toContain('uncommitted');
  });

  it('no --base: the same files ARE checked, so there is nothing to name', async () => {
    const d = repo();
    dirty(d);
    const r = await check(d);
    expect(r.pipeline.uncommittedPaths).toEqual([]);
    expect(JSON.parse(checkView.json(r))).not.toHaveProperty('uncommittedChanges');
    expect(checkView.text(r, false, 'en').stdout).not.toContain('uncommitted');
  });

  it('the note is translated with the rest of the output', async () => {
    const d = repo();
    dirty(d);
    const r = await check(d, { base: 'HEAD' });
    expect(checkView.text(r, false, 'ja').stdout).toMatch(/コミット前の変更 2 件/);
  });
});
