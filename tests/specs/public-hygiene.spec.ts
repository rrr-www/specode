import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'check-public-hygiene.mjs');
const cleanups: string[] = [];

afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'specode-hygiene-'));
  cleanups.push(repo);
  const git = (args: readonly string[], env: Record<string, string> = {}) =>
    execFileSync('git', [...args], {
      cwd: repo,
      shell: false,
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'ok.txt'), 'ok\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'chore: base']);
  return repo;
}

function scan(args: readonly string[], cwd: string): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args, '--cwd', cwd, '--json'], {
      shell: false,
      encoding: 'utf8',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const e = error as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
    return {
      status: e.status ?? 1,
      stdout: String(e.stdout ?? ''),
      stderr: String(e.stderr ?? ''),
    };
  }
}

function violations(stdout: string): Array<{ code: string; file?: string; line?: number }> {
  return (JSON.parse(stdout) as { violations: Array<{ code: string; file?: string; line?: number }> }).violations;
}

describe('public hygiene tree scan', () => {
  it('passes a clean tracked tree', () => {
    const repo = makeRepo();
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(0);
    expect(violations(result.stdout)).toEqual([]);
  });

  it('fails on private-path filenames even when their contents are harmless', () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'private'));
    writeFileSync(join(repo, 'private', 'note.md'), 'internal notes\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_PATH' && v.file === 'private/note.md')).toBe(true);
  });

  it('detects credential-shaped strings without matching test construction syntax', () => {
    const repo = makeRepo();
    const token = `ghp_${'a'.repeat(40)}`;
    writeFileSync(join(repo, 'leak.txt'), `token=${token}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET' && v.file === 'leak.txt' && v.line === 1)).toBe(true);
  });

  it('detects non-allowlisted email addresses in tracked content', () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'mail.txt'), 'contact ' + 'person@' + 'example.invalid' + '\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_EMAIL')).toBe(true);
  });

  it('does not scan untracked files in tree mode', () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'untracked.txt'), `token=ghp_${'b'.repeat(40)}\n`);
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(0);
  });

  it('rejects tracked symlinks that leave the repository', () => {
    const repo = makeRepo();
    symlinkSync('/outside', join(repo, 'outside-link'));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SYMLINK' && v.file === 'outside-link')).toBe(true);
  });

  it('matches private paths case-insensitively', () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'PRIVATE'));
    writeFileSync(join(repo, 'PRIVATE', 'NOTE.MD'), 'internal notes\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_PATH' && v.file === 'PRIVATE/NOTE.MD')).toBe(true);
  });

  it('matches private and dependency directories at any depth', () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'docs', 'private'), { recursive: true });
    mkdirSync(join(repo, 'packages', 'node_modules'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'private', 'note.md'), 'internal notes\n');
    writeFileSync(join(repo, 'packages', 'node_modules', 'vendored.js'), 'vendored\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    const found = violations(result.stdout);
    expect(result.status).toBe(1);
    expect(found.some((v) => v.code === 'PUBLIC_HYGIENE_PATH' && v.file === 'docs/private/note.md')).toBe(true);
    expect(found.some((v) => v.code === 'PUBLIC_HYGIENE_PATH' && v.file === 'packages/node_modules/vendored.js')).toBe(true);
  });

  it('detects unquoted secret assignments', () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'aws.txt'), `AWS_SECRET_ACCESS_KEY=${'A'.repeat(40)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET' && v.file === 'aws.txt')).toBe(true);
  });

  it('dev mode permits internal-only paths but still rejects credentials', () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'private'));
    writeFileSync(join(repo, 'private', 'note.md'), 'internal notes\n');
    writeFileSync(join(repo, 'leak.txt'), `token=ghp_${'e'.repeat(40)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree', '--dev'], repo);
    const found = violations(result.stdout);
    expect(result.status).toBe(1);
    expect(found.some((v) => v.code === 'PUBLIC_HYGIENE_PATH' && v.file === 'private/note.md')).toBe(false);
    expect(found.some((v) => v.code === 'PUBLIC_HYGIENE_SECRET' && v.file === 'leak.txt')).toBe(true);
  });
});

describe('public hygiene range scan', () => {
  it('detects secrets present only in an intermediate commit', () => {
    const repo = makeRepo();
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'leak.txt'), `token=ghp_${'c'.repeat(40)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: add leak'], { cwd: repo, shell: false });
    execFileSync('git', ['rm', '-q', 'leak.txt'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: remove leak'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET')).toBe(true);
  });

  it('detects non-allowlisted author and trailer emails in commit metadata', () => {
    const repo = makeRepo();
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'change.txt'), 'change\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: change\n\nCo-authored-by: Person <' + 'person@' + 'example.invalid' + '>'], {
      cwd: repo,
      shell: false,
      env: { ...process.env, GIT_AUTHOR_EMAIL: 'person@' + 'example.invalid' },
    });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(1);
    const codes = violations(result.stdout).map((v) => v.code);
    expect(codes).toContain('PUBLIC_HYGIENE_COMMIT_EMAIL');
  });
});
