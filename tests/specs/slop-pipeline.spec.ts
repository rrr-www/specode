/**
 * Slop checks inside the shared pipeline: SLOP violations aggregate with the
 * other families, reach `check --json` stats, and move the exit code.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPipeline } from '../../src/cli/pipeline.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { checkView } from '../../src/cli/views-core.js';

const CONFIG = `version: 1
mode: enforce
specPaths:
  - "tests/**"
slop:
  rules: [debug_leftover, commented_out_code, swallowed_error, duplicate_added_block]
`;

const NO_SLOP_CONFIG = `version: 1
mode: enforce
specPaths:
  - "tests/**"
`;

const tmpRoots: string[] = [];

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });
}

function write(root: string, rel: string, text: string): void {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
}

async function newRepo(config: string): Promise<string> {
  const r = mkdtempSync(join(tmpdir(), 'specode-slop-'));
  tmpRoots.push(r);
  git(r, ['init', '-q', '-b', 'main']);
  git(r, ['config', 'user.email', 't@t.dev']);
  git(r, ['config', 'user.name', 't']);
  git(r, ['config', 'commit.gpgsign', 'false']);
  write(r, 'specode.yaml', config);
  write(r, 'tests/a.spec.ts', 'it("a", () => {});\n');
  write(r, 'src/a.ts', 'export const a = 1;\n');
  const res = await cmdLock({ cwd: r });
  expect(res.error).toBeUndefined();
  git(r, ['add', '-A']);
  git(r, ['commit', '-qm', 'init']);
  return r;
}

afterAll(() => {
  for (const r of tmpRoots) rmSync(r, { recursive: true, force: true });
});

describe('slop in the check pipeline', () => {
  it('aggregates SLOP violations and fails in enforce mode', async () => {
    const r = await newRepo(CONFIG);
    write(r, 'src/b.ts', 'export const b = 1;\ndebugger;\n');
    const p = await runPipeline({ cwd: r, includeCardData: false });
    expect(p.slopViolations).toHaveLength(1);
    expect(p.slopViolations[0]?.code).toBe('SLOP');
    expect(p.violations.some((v) => v.code === 'SLOP')).toBe(true);
    const res = await cmdCheck({ cwd: r });
    expect(res.result?.exitCode).toBe(1);
  });

  it('emits stats.slopViolations in check --json only when rules are configured', async () => {
    const r = await newRepo(CONFIG);
    write(r, 'src/b.ts', 'export const b = 1;\ndebugger;\n');
    const res = await cmdCheck({ cwd: r });
    const doc = JSON.parse(checkView.json(res.result!)) as { stats: Record<string, unknown> };
    expect(doc.stats['slopViolations']).toBe(1);
  });

  it('omits stats.slopViolations and reports nothing without configured rules', async () => {
    const r = await newRepo(NO_SLOP_CONFIG);
    write(r, 'src/b.ts', 'export const b = 1;\ndebugger;\n');
    const p = await runPipeline({ cwd: r, includeCardData: false });
    expect(p.slopViolations).toHaveLength(0);
    const res = await cmdCheck({ cwd: r });
    expect(res.result?.exitCode).toBe(0);
    const doc = JSON.parse(checkView.json(res.result!)) as { stats: Record<string, unknown> };
    expect(doc.stats['slopViolations']).toBeUndefined();
  });
});
