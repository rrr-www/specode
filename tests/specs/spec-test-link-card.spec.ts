/**
 * Spec: `specode card` resolves each Reverse-Spec item's `testRef` against
 * the repository — resolved spec files, test files in the diff, line counts
 * from the diff and the lock manifest, and the added test names — and the
 * card shows the result. With the LLM disabled nothing about tests changes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCard } from '../../src/cli/commands/card.js';
import { cmdLock } from '../../src/cli/commands/lock.js';

const ENV = {
  SPECODE_LLM_API_KEY: 'sk-test',
  SPECODE_LLM_MODEL: 'gpt-4o-mini',
  SPECODE_LLM_BASE_URL: 'https://llm.example.test/v1',
};

const cleanups: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function makeRepo(): Promise<string> {
  const repo = mkdtempSync(join(tmpdir(), 'specode-testlink-'));
  cleanups.push(repo);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**/*.spec.ts"]\n');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'tests'), { recursive: true });
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'tests', 'a.spec.ts'), "import { it } from 'vitest';\nit('x', () => {});\n");
  await cmdLock({ cwd: repo });
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  git(['checkout', '-q', '-b', 'pr']);
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = 2;\nexport const y = 3;\n');
  writeFileSync(join(repo, 'src', 'c.test.ts'), "it('c', () => {});\n");
  git(['add', '-A']);
  git(['commit', '-qm', 'feat: change']);
  return repo;
}

const ITEMS = [
  { summary: 'unchanged spec, line inside the locked file', file: 'src/a.ts', line: 1, testRef: 'tests/a.spec.ts:2' },
  { summary: 'unchanged spec, line past the locked file', file: 'src/a.ts', line: 1, testRef: 'tests/a.spec.ts:3' },
  { summary: 'colocated test added in the diff', file: 'src/a.ts', line: 2, testRef: './src/c.test.ts:1' },
  { summary: 'colocated test line past its end', file: 'src/a.ts', line: 2, testRef: 'src/c.test.ts:2' },
  { summary: 'invented spec file', file: 'src/a.ts', line: 2, testRef: 'tests/ghost.spec.ts' },
  { summary: 'no test named', file: 'src/a.ts', line: 2 },
];

function stubFetch(): void {
  const content = JSON.stringify({ specChanges: ITEMS, risks: [] });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'content-type': 'application/json' } })));
}

describe('specode card — Reverse-Spec ↔ test linkage', () => {
  it('badges every item from the repository, not from the LLM claim', async () => {
    const repo = await makeRepo();
    stubFetch();
    const { result } = await cmdCard({ cwd: repo, base: 'main' }, ENV);
    expect(result?.llm).toBe('llm');
    const md = result?.markdown ?? '';
    const line = (summary: string) => md.split('\n').find((l) => l.includes(summary)) ?? '';
    expect(line('inside the locked file')).toContain('`[✅ test found]`');
    expect(line('past the locked file')).toContain('`[⚠️ test not found]`');
    expect(line('colocated test added')).toContain('`[✅ test found]`');
    expect(line('colocated test line past')).toContain('`[⚠️ test not found]`');
    expect(line('invented spec file')).toContain('`[⚠️ test not found]`');
    expect(line('no test named')).toContain('`[🧪 no test]`');
    expect(md).toContain('**Spec changes not backed by a test: 4**');
  });

  it('adds nothing when the LLM is disabled', async () => {
    const repo = await makeRepo();
    stubFetch();
    const { result } = await cmdCard({ cwd: repo, base: 'main', 'no-llm': true }, ENV);
    expect(result?.llm).toBe('disabled');
    expect(result?.markdown).not.toMatch(/test found|test not found|no test\]|not backed by a test/);
  });
});

describe('specode card — deleted and commented tests are not linked', () => {
  const one = (items: readonly object[]) => JSON.stringify({ specChanges: items, risks: [] });
  const stub = (items: readonly object[]) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: one(items) } }] }), { status: 200, headers: { 'content-type': 'application/json' } })));
  const badge = (md: string, summary: string) => md.split('\n').find((l) => l.includes(summary)) ?? '';

  it('a tracked spec deleted unstaged is no longer "test found"', async () => {
    const repo = await makeRepo();
    stub([{ summary: 'deleted spec still referenced', file: 'src/a.ts', line: 1, testRef: 'tests/a.spec.ts' }]);
    const { rmSync } = await import('node:fs');
    rmSync(join(repo, 'tests', 'a.spec.ts'));
    const { result } = await cmdCard({ cwd: repo, base: 'main' }, ENV);
    expect(badge(result?.markdown ?? '', 'deleted spec still referenced')).toContain('`[⚠️ test not found]`');
  });

  it('a test name that only exists commented out is not "test found"', async () => {
    const repo = await makeRepo();
    stub([{ summary: 'commented test name', file: 'src/a.ts', line: 1, testRef: 'commented out' }]);
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(repo, 'tests', 'a.spec.ts'), "import { it } from 'vitest';\nit('x', () => {});\n// it('commented out', () => {});\n");
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const { result } = await cmdCard({ cwd: repo, base: 'main' }, ENV);
    expect(badge(result?.markdown ?? '', 'commented test name')).toContain('`[⚠️ test not found]`');
  });
});

describe('specode card — diff test files are existence-checked too', () => {
  it('a test file deleted unstaged is not "test found"', async () => {
    const repo = await makeRepo();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ specChanges: [{ summary: 'deleted test still referenced', file: 'src/a.ts', line: 1, testRef: 'src/c.test.ts' }], risks: [] }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const { rmSync } = await import('node:fs');
    rmSync(join(repo, 'src', 'c.test.ts'));
    const { result } = await cmdCard({ cwd: repo, base: 'main' }, ENV);
    const line = (result?.markdown ?? '').split('\n').find((l) => l.includes('deleted test still referenced')) ?? '';
    expect(line).toContain('`[⚠️ test not found]`');
  });
});
