import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'export-public-release.mjs');
const cleanups: string[] = [];

afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, args: readonly string[], env: Record<string, string> = {}): string {
  return execFileSync('git', [...args], {
    cwd,
    shell: false,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function makeSource(): string {
  const repo = mkdtempSync(join(tmpdir(), 'specode-export-src-'));
  cleanups.push(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 't@t.dev']);
  git(repo, ['config', 'user.name', 't']);
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
  writeFileSync(join(repo, 'public.txt'), 'public\n');
  mkdirSync(join(repo, 'private'));
  writeFileSync(join(repo, 'private', 'strategy.md'), 'internal strategy\n');
  mkdirSync(join(repo, 'docs'));
  writeFileSync(join(repo, 'docs', 'plan.md'), 'internal plan\n');
  writeFileSync(join(repo, 'docs', 'public.md'), 'public docs\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'chore: source']);
  return repo;
}

function exportRelease(source: string, output: string): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, '--cwd', source, '--source', 'HEAD', '--output', output, '--json'], {
      shell: false,
      encoding: 'utf8',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const e = error as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
    return { status: e.status ?? 1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') };
  }
}

describe('public release export', () => {
  it('creates a clean git snapshot with private development files removed', () => {
    const source = makeSource();
    const output = mkdtempSync(join(tmpdir(), 'specode-export-out-'));
    cleanups.push(output);
    rmSync(output, { recursive: true, force: true });
    const result = exportRelease(source, output);
    expect(result.status).toBe(0);
    expect(readFileSync(join(output, 'public.txt'), 'utf8')).toBe('public\n');
    expect(readFileSync(join(output, 'docs', 'public.md'), 'utf8')).toBe('public docs\n');
    expect(existsSync(join(output, 'private'))).toBe(false);
    expect(existsSync(join(output, 'docs', 'plan.md'))).toBe(false);
    expect(readFileSync(join(output, '.gitignore'), 'utf8')).toContain('private/');
    expect(git(output, ['rev-parse', '--verify', 'HEAD'])).toMatch(/^[0-9a-f]{40}\n$/);
  });

  it('refuses to export when the filtered tree still contains a secret', () => {
    const source = makeSource();
    writeFileSync(join(source, 'public.txt'), `token=ghp_${'d'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: leak']);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output);
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('PUBLIC_HYGIENE_SECRET');
    expect(existsSync(join(output, '.git'))).toBe(false);
  });
});
