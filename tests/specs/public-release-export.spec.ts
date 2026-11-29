import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'export-public-release.mjs');
const HOOK_INSTALLER = join(import.meta.dirname, '..', '..', 'scripts', 'install-git-hooks.mjs');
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

function makeSource(includeInternals = true): string {
  const repo = mkdtempSync(join(tmpdir(), 'specode-export-src-'));
  cleanups.push(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 't@t.dev']);
  git(repo, ['config', 'user.name', 't']);
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
  writeFileSync(join(repo, 'public.txt'), 'public\n');
  if (includeInternals) {
    mkdirSync(join(repo, 'private'));
    writeFileSync(join(repo, 'private', 'strategy.md'), 'internal strategy\n');
  }
  mkdirSync(join(repo, 'docs'));
  if (includeInternals) writeFileSync(join(repo, 'docs', 'plan.md'), 'internal plan\n');
  writeFileSync(join(repo, 'docs', 'public.md'), 'public docs\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'chore: source']);
  return repo;
}

function exportRelease(source: string, output: string, extra: readonly string[] = []): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, '--cwd', source, '--source', 'HEAD', '--output', output, ...extra, '--json'], {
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


describe('public release export remote mode', () => {
  it('parents the snapshot on the fetched release main and pushes without force', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);
    const parent = git(remote, ['rev-parse', 'refs/heads/main']).trim();

    const source = makeSource();
    writeFileSync(join(source, 'public.txt'), 'next public state\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: next']);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote, '--push']);
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as { commit: string; parent: string | null; pushed: boolean };
    expect(parsed.parent).toBe(parent);
    expect(parsed.pushed).toBe(true);
    expect(git(remote, ['rev-parse', 'refs/heads/main']).trim()).toBe(parsed.commit);
    expect(git(output, ['rev-parse', 'HEAD^']).trim()).toBe(parent);
  });
});

describe('git hook installer', () => {
  it('installs an executable pre-push hook without changing git config', () => {
    const source = makeSource();
    const result = execFileSync(process.execPath, [HOOK_INSTALLER, '--cwd', source, '--json'], { shell: false, encoding: 'utf8' });
    expect(JSON.parse(result)).toMatchObject({ ok: true, hook: '.git/hooks/pre-push' });
    const hook = join(source, '.git', 'hooks', 'pre-push');
    expect(existsSync(hook)).toBe(true);
    expect(() => execFileSync('test', ['-x', hook], { shell: false })).not.toThrow();
  });
});
