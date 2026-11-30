/**
 * Untracked files and the fast path. A local `check` (`includeCardData`
 * off) reads an untracked file's bytes only when a check can consume them:
 * the escape-hatch scanner (a scannable dialect in an enabled language) or
 * the spec side (lock, weakening, added test names). Everything else — a
 * stray fixture, a generated blob, a data file — is still listed as changed
 * but never opened: before this gate every untracked file was fully read and
 * line-split, so one large artifact could eat the whole fast-path budget and
 * one unreadable file failed the run although no check verifies it.
 * The card path (`includeCardData` on) still reads everything: the card's
 * diff rendering and insights see every added line of every file.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { promises as fsp, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPipeline } from '../../src/cli/pipeline.js';
import { rmDirRetry } from './rm-retry.js';

const tmpRoots: string[] = [];

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });
}

function write(root: string, rel: string, text: string): void {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function newRepo(prefix: string, config: string): string {
  const r = mkdtempSync(join(tmpdir(), `specode-unt-${prefix}-`));
  tmpRoots.push(r);
  git(r, ['init', '-q', '-b', 'main']);
  git(r, ['config', 'user.email', 't@t.dev']);
  git(r, ['config', 'user.name', 't']);
  write(r, 'specode.yaml', config);
  write(r, 'src/ok.ts', 'export const ok = 1;\n');
  write(r, 'tests/base.spec.ts', "import { it } from 'vitest';\nit('base', () => {});\n");
  git(r, ['add', '-A']);
  git(r, ['commit', '-qm', 'init']);
  return r;
}

const BASE_CONFIG = `version: 1
mode: enforce
specPaths: ["tests/**"]
escapeHatches:
  languages: auto
  rules: [type_bypass, lint_bypass, test_skip]
`;

const PY_ONLY_CONFIG = `version: 1
mode: enforce
specPaths: ["tests/**"]
escapeHatches:
  languages: [python]
  rules: [type_bypass, lint_bypass, test_skip]
`;

afterAll(() => {
  for (const d of tmpRoots) void rmDirRetry(d);
});

describe('untracked files on the fast path (includeCardData off)', () => {
  let repo: string;
  beforeAll(() => {
    repo = newRepo('fast', BASE_CONFIG);
    write(repo, 'data/blob.json', `{"blob": "${'x'.repeat(4096)}"}\n`);
    write(repo, 'data/raw.bin', 'PK\x03\x04\x00binary-payload\n');
    write(repo, 'src/evil.ts', 'export const e = (x: number) => x as any;\n');
    write(repo, 'tests/new.spec.ts', "import { it } from 'vitest';\nit('added-here', () => {});\n");
    mkdirSync(join(repo, 'vendor/x'), { recursive: true });
    git(join(repo, 'vendor/x'), ['init', '-q']);
  });

  it('a non-source, non-spec file is listed as added but never opened', async () => {
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const original = fsp.readFile;
    const spy = vi.spyOn(fsp, 'readFile').mockImplementation((path, options) => {
      if (String(path).endsWith('blob.json')) return Promise.reject(denied);
      return original(path, options);
    });
    try {
      const p = await runPipeline({ cwd: repo, includeCardData: false });
      const f = p.diff.files.find((x) => x.path === 'data/blob.json');
      expect(f).toMatchObject({ status: 'added', addedLines: [] });
    } finally {
      spy.mockRestore();
    }
  });

  it('a scannable untracked file is still read — the escape hatch fires', async () => {
    const p = await runPipeline({ cwd: repo, includeCardData: false });
    const f = p.diff.files.find((x) => x.path === 'src/evil.ts');
    expect(f?.addedLines.length).toBeGreaterThan(0);
    expect(p.violations.some((v) => v.code === 'ESCAPE_HATCH' && v.file === 'src/evil.ts')).toBe(true);
  });

  it('an untracked spec file is still read — spec scans see it', async () => {
    const p = await runPipeline({ cwd: repo, includeCardData: false });
    expect(p.addedTestNames).toContain('added-here');
    const stats = p.specWeakening?.files.find((f) => f.file === 'tests/new.spec.ts');
    expect(stats).toBeDefined();
  });

  it('a NUL-bearing skipped file keeps the binary flag the guarded read set', async () => {
    // The skipped path reads no content, but `isBinary` used to come from
    // neutralizeBinaryContent's NUL check; a prefix sniff keeps the flag
    // honest without reading the whole file.
    const p = await runPipeline({ cwd: repo, includeCardData: false });
    expect(p.diff.files.find((x) => x.path === 'data/raw.bin')).toMatchObject({
      status: 'added',
      isBinary: true,
      addedLines: [],
    });
  });

  it('an untracked embedded repository is still not a file entry', async () => {
    const p = await runPipeline({ cwd: repo, includeCardData: false });
    expect(p.diff.files.some((f) => f.path === 'vendor/x' || f.path === 'vendor/x/')).toBe(false);
  });

  it('the card path still reads every untracked file', async () => {
    const p = await runPipeline({ cwd: repo });
    const f = p.diff.files.find((x) => x.path === 'data/blob.json');
    expect(f?.addedLines.length).toBeGreaterThan(0);
  });
});

describe('escape-hatch language restriction narrows the read set', () => {
  let repo: string;
  beforeAll(() => {
    repo = newRepo('lang', PY_ONLY_CONFIG);
    write(repo, 'src/a.ts', 'export const a = 1;\n');
    write(repo, 'src/b.py', 'b = 1\n');
  });

  it('a disabled-language dialect is listed without content; an enabled one is read', async () => {
    const p = await runPipeline({ cwd: repo, includeCardData: false });
    expect(p.diff.files.find((f) => f.path === 'src/a.ts')).toMatchObject({ status: 'added', addedLines: [] });
    expect(p.diff.files.find((f) => f.path === 'src/b.py')?.addedLines.length).toBeGreaterThan(0);
  });
});
