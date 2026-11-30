import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'export-public-release.mjs');
const HOOK_INSTALLER = join(import.meta.dirname, '..', '..', 'scripts', 'install-git-hooks.mjs');
const PRE_PUSH = join(import.meta.dirname, '..', '..', 'scripts', 'pre-push-hygiene.mjs');
const HYGIENE_SCANNER = join(import.meta.dirname, '..', '..', 'scripts', 'check-public-hygiene.mjs');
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

  it('keeps tracked source files in the public commit even when gitignore matches them', () => {
    const source = makeSource(false);
    writeFileSync(join(source, '.gitignore'), '*.log\n');
    mkdirSync(join(source, 'fixtures'));
    writeFileSync(join(source, 'fixtures', 'sample.log'), 'public fixture\n');
    git(source, ['add', '-f', '.gitignore', 'fixtures/sample.log']);
    git(source, ['commit', '-qm', 'chore: add ignored fixture']);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output);
    expect(result.status).toBe(0);
    expect(git(output, ['ls-tree', '-r', '--name-only', 'HEAD'])).toContain('fixtures/sample.log');
  });

  it('rejects repository paths that are traversal separators on Windows', () => {
    const source = makeSource(false);
    writeFileSync(join(source, 'blob.txt'), 'evil\n');
    const blob = git(source, ['hash-object', '-w', 'blob.txt']).trim();
    // `update-index --cacheinfo` refuses `\` traversal paths on Windows git, so
    // the evil tree is written raw — a tree can still arrive from elsewhere.
    const entry = Buffer.concat([Buffer.from('100644 dir\\..\\outside.txt\0'), Buffer.from(blob, 'hex')]);
    const tree = execFileSync('git', ['hash-object', '-w', '-t', 'tree', '--stdin'], {
      cwd: source,
      shell: false,
      input: entry,
    })
      .toString('utf8')
      .trim();
    const commit = git(source, ['commit-tree', tree, '-m', 'chore: add windows traversal path']).trim();
    git(source, ['update-ref', 'HEAD', commit]);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output);
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('unsafe git path');
    // --json output escapes the backslash — the cited path must be the evil one
    expect(result.stderr + result.stdout).toContain('dir\\\\..\\\\outside.txt');
  });

  it('resolves a relative release remote from the source repository', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);
    const parent = git(remote, ['rev-parse', 'refs/heads/main']).trim();
    const source = makeSource();
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', relative(source, remote)]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ parent });
  });

  it('can push the snapshot to a release pull-request branch', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    const source = makeSource();
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote, '--push', '--target-ref', 'release-candidate']);
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as { commit: string };
    expect(git(remote, ['rev-parse', 'refs/heads/release-candidate']).trim()).toBe(parsed.commit);
  });

  it('excludes nested and differently cased private development directories', () => {
    const source = makeSource(false);
    mkdirSync(join(source, 'docs', 'private'), { recursive: true });
    mkdirSync(join(source, 'PRIVATE'));
    writeFileSync(join(source, 'docs', 'private', 'notes.md'), 'internal notes\n');
    writeFileSync(join(source, 'PRIVATE', 'NOTE.MD'), 'internal notes\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: add nested private docs']);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output);
    expect(result.status).toBe(0);
    expect(existsSync(join(output, 'docs', 'private'))).toBe(false);
    expect(existsSync(join(output, 'PRIVATE'))).toBe(false);
  });


  it('preserves binary files byte-for-byte in the public snapshot', () => {
    const source = makeSource(false);
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00, 0xfe]);
    writeFileSync(join(source, 'logo.png'), bytes);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: add binary asset']);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output);
    expect(result.status).toBe(0);
    expect(readFileSync(join(output, 'logo.png'))).toEqual(bytes);
  });

  it('parents a local export on the remote default branch when target ref is omitted', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'trunk']);
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:trunk']);
    const parent = git(remote, ['rev-parse', 'refs/heads/trunk']).trim();
    const source = makeSource(false);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ parent });
  });


  it('falls back to an existing main when the remote HEAD is unresolved', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'master']);
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);
    const parent = git(remote, ['rev-parse', 'refs/heads/main']).trim();
    const source = makeSource(false);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote]);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ parent });
  });

  it('parents a new release branch on a detached remote HEAD', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);
    const parent = git(remote, ['rev-parse', 'refs/heads/main']).trim();
    git(remote, ['symbolic-ref', 'HEAD', `refs/tags/detached`]);
    writeFileSync(join(remote, 'refs', 'tags', 'detached'), `${parent}
`);
    const source = makeSource(false);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote, '--push', '--target-ref', 'release-candidate']);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ parent });
  });

  it('requires a target ref option in push mode', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    const source = makeSource(false);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote, '--push']);
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('--target-ref');
  });

  it('parents a new release branch on the public base ref', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);
    const parent = git(remote, ['rev-parse', 'refs/heads/main']).trim();
    const source = makeSource();
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote, '--push', '--target-ref', 'release-candidate']);
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as { commit: string; parent: string | null };
    expect(parsed.parent).toBe(parent);
    expect(git(remote, ['merge-base', 'main', 'release-candidate']).trim()).toBe(parent);
  });

  it('requires an explicit target ref for push mode', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    const source = makeSource();
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote, '--push', '--target-ref', 'main']);
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('--target-ref');
  });

  it('reports a fix when the output path already exists', () => {
    const source = makeSource();
    const output = mkdtempSync(join(tmpdir(), 'specode-export-existing-'));
    cleanups.push(output);
    const result = exportRelease(source, output);
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('Fix: choose an unused --output path');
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
    const result = exportRelease(source, output, ['--remote', remote, '--push', '--target-ref', 'main']);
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


describe('pre-push hygiene hook', () => {
  const shQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

  function runHook(cwd: string, input: string, remoteName = 'release'): { status: number; output: string } {
    try {
      const stdout = execFileSync(process.execPath, [PRE_PUSH, remoteName, 'https://example.invalid/specode.git'], {
        cwd,
        shell: false,
        encoding: 'utf8',
        input,
      });
      return { status: 0, output: stdout };
    } catch (error) {
      const e = error as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      return { status: e.status ?? 1, output: String(e.stdout ?? '') + String(e.stderr ?? '') };
    }
  }

  function makeBareRemote(): string {
    const remote = mkdtempSync(join(tmpdir(), 'specode-hook-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    return remote;
  }

  it('scans the full history of a new release branch instead of trusting stale remote-tracking refs', () => {
    const source = makeSource(false);
    writeFileSync(join(source, 'leak.txt'), `token=ghp_${'h'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: leak']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    git(source, ['update-ref', 'refs/remotes/release/main', head]);
    const input = `refs/heads/new-branch ${head} refs/heads/new-branch ${'0'.repeat(40)}\n`;
    const result = runHook(source, input);
    expect(result.status).toBe(1);
    expect(result.output).toContain('PUBLIC_HYGIENE_SECRET');
  });

  it('does not trust a stale remote-tracking tip when the remote ref has moved', () => {
    const remote = makeBareRemote();
    const source = makeSource(false);
    git(source, ['remote', 'add', 'release', remote]);
    git(source, ['push', '-q', 'release', 'HEAD:main']);
    writeFileSync(join(source, 'leak.txt'), `token=ghp_${'i'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: leak']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    git(source, ['update-ref', 'refs/remotes/release/main', head]);
    mkdirSync(join(source, 'scripts'), { recursive: true });
    copyFileSync(PRE_PUSH, join(source, 'scripts', 'pre-push-hygiene.mjs'));
    copyFileSync(HYGIENE_SCANNER, join(source, 'scripts', 'check-public-hygiene.mjs'));
    execFileSync(process.execPath, [HOOK_INSTALLER, '--cwd', source, '--json'], { shell: false, encoding: 'utf8' });
    let status = 0;
    let output = '';
    try {
      output = execFileSync('git', ['push', 'release', 'HEAD:main'], { cwd: source, shell: false, encoding: 'utf8' });
    } catch (error) {
      const e = error as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      status = e.status ?? 1;
      output = String(e.stdout ?? '') + String(e.stderr ?? '');
    }
    expect(status).toBe(1);
    expect(output).toContain('PUBLIC_HYGIENE_SECRET');
    expect(git(remote, ['rev-parse', 'refs/heads/main'])).not.toBe(head);
  });

  it('scans only the post-fork history of a new branch when it shares an ancestor with the remote', () => {
    const remote = makeBareRemote();
    const seed = makeSource(false);
    writeFileSync(join(seed, 'old.txt'), `token=ghp_${'j'.repeat(40)}\n`);
    git(seed, ['add', '-A']);
    git(seed, ['commit', '-qm', 'chore: already published']);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);

    const source = mkdtempSync(join(tmpdir(), 'specode-hook-clone-'));
    cleanups.push(source);
    execFileSync('git', ['clone', '-q', remote, source], { shell: false });
    git(source, ['config', 'user.email', 't@t.dev']);
    git(source, ['config', 'user.name', 't']);
    git(source, ['remote', 'rename', 'origin', 'release']);
    git(source, ['checkout', '-qb', 'feature']);
    writeFileSync(join(source, 'clean.txt'), 'clean\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: clean work']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/feature ${head} refs/heads/feature ${'0'.repeat(40)}\n`;
    const result = runHook(source, input);
    expect(result.status).toBe(0);
  });

  it('does not rescan history that already sits on the remote default branch when main is merged into a pushed branch', () => {
    const remote = makeBareRemote();
    const seed = makeSource(false);
    // A trailer that would fail the scan — but the commit is already public on main.
    git(seed, ['commit', '-qm', 'chore: published trailer', '--allow-empty', '-m', 'Co-authored-by: legacy <' + 'a@' + 'example.invalid' + '>']);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);

    const source = mkdtempSync(join(tmpdir(), 'specode-hook-clone-'));
    cleanups.push(source);
    execFileSync('git', ['clone', '-q', remote, source], { shell: false });
    git(source, ['config', 'user.email', 't@t.dev']);
    git(source, ['config', 'user.name', 't']);
    git(source, ['remote', 'rename', 'origin', 'release']);
    // feature branched before the flagged commit, published once, then merges main.
    git(source, ['checkout', '-qb', 'feature', 'HEAD~1']);
    writeFileSync(join(source, 'feature.txt'), 'feature work\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: feature work']);
    const first = git(source, ['rev-parse', 'HEAD']).trim();
    git(source, ['push', '-q', 'release', 'feature']);
    git(source, ['merge', '-qm', 'merge release/main into feature', 'release/main']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/feature ${head} refs/heads/feature ${first}\n`;
    const result = runHook(source, input);
    expect(result.status).toBe(0);
  });

  it('still rejects a new offending commit pushed on top of a merge of remote history', () => {
    const remote = makeBareRemote();
    const seed = makeSource(false);
    git(seed, ['commit', '-qm', 'chore: published trailer', '--allow-empty', '-m', 'Co-authored-by: legacy <' + 'a@' + 'example.invalid' + '>']);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);

    const source = mkdtempSync(join(tmpdir(), 'specode-hook-clone-'));
    cleanups.push(source);
    execFileSync('git', ['clone', '-q', remote, source], { shell: false });
    git(source, ['config', 'user.email', 't@t.dev']);
    git(source, ['config', 'user.name', 't']);
    git(source, ['remote', 'rename', 'origin', 'release']);
    git(source, ['checkout', '-qb', 'feature', 'HEAD~1']);
    writeFileSync(join(source, 'feature.txt'), 'feature work\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: feature work']);
    const first = git(source, ['rev-parse', 'HEAD']).trim();
    git(source, ['push', '-q', 'release', 'feature']);
    git(source, ['merge', '-qm', 'merge release/main into feature', 'release/main']);
    // A bad commit on top of the merge must still fail — the baseline skips
    // only what the remote already has, never what the push newly adds.
    git(source, ['commit', '-qm', 'chore: leak on top', '--allow-empty', '-m', 'Co-authored-by: leak <' + 'b@' + 'example.invalid' + '>']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/feature ${head} refs/heads/feature ${first}\n`;
    const result = runHook(source, input);
    expect(result.status).toBe(1);
    expect(result.output).toContain('PUBLIC_HYGIENE_EMAIL');
  });

  it('does not rescan public history when the advertised default tip is not a local object', () => {
    const remote = makeBareRemote();
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);

    const source = mkdtempSync(join(tmpdir(), 'specode-hook-clone-'));
    cleanups.push(source);
    execFileSync('git', ['clone', '-q', remote, source], { shell: false });
    git(source, ['config', 'user.email', 't@t.dev']);
    git(source, ['config', 'user.name', 't']);
    git(source, ['remote', 'rename', 'origin', 'release']);

    // Public history that would fail the metadata scan gets merged into the
    // pushed feature; the remote then advances one more commit, so its
    // advertised default tip is not a local object until the hook fetches it.
    git(seed, ['commit', '-qm', 'chore: published trailer', '--allow-empty', '-m', 'Co-authored-by: legacy <' + 'a@' + 'example.invalid' + '>']);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);

    git(source, ['fetch', '-q', 'release']);
    git(source, ['checkout', '-qb', 'feature']);
    writeFileSync(join(source, 'feature.txt'), 'feature work\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: feature work']);
    git(source, ['merge', '-qm', 'merge release/main into feature', 'release/main']);

    git(seed, ['commit', '-qm', 'chore: remote advances', '--allow-empty']);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);

    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/feature ${head} refs/heads/feature ${'0'.repeat(40)}\n`;
    const result = runHook(source, input);
    expect(result.status).toBe(0);
  });

  it('treats the push as public when any configured push target is a public remote', () => {
    const privateRemote = makeBareRemote();
    const publicRemote = mkdtempSync(join(tmpdir(), 'specode-public-remote-'));
    cleanups.push(publicRemote);
    git(publicRemote, ['init', '-q', '--bare', '-b', 'main']);
    const source = makeSource(false);
    git(source, ['remote', 'add', 'upstream', privateRemote]);
    git(source, ['push', '-q', 'upstream', 'HEAD:main']);
    writeFileSync(join(source, 'contact.txt'), 'lead=' + 'person@' + 'example.invalid\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: contact']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n`;
    const env = { ...process.env, PUBLIC_HYGIENE_PUBLIC_REMOTES: 'specode-public-remote' };
    const run = (url: string) => {
      try {
        execFileSync(process.execPath, [PRE_PUSH, 'upstream', url], { cwd: source, shell: false, encoding: 'utf8', input, env });
        return { status: 0, output: '' };
      } catch (error) {
        const e = error as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
        return { status: e.status ?? 1, output: String(e.stdout ?? '') + String(e.stderr ?? '') };
      }
    };
    git(source, ['remote', 'set-url', '--push', '--add', 'upstream', privateRemote]);
    expect(run(privateRemote).status).toBe(0);
    git(source, ['remote', 'set-url', '--push', '--add', 'upstream', publicRemote]);
    const result = run(privateRemote);
    expect(result.status).toBe(1);
    expect(result.output).toContain('PUBLIC_HYGIENE_EMAIL');
  });

  it('scans the full history of a new branch that shares no ancestor with the remote', () => {
    const remote = makeBareRemote();
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'tmp', remote]);
    git(seed, ['push', '-q', 'tmp', 'HEAD:main']);

    const source = mkdtempSync(join(tmpdir(), 'specode-hook-source-'));
    cleanups.push(source);
    git(source, ['init', '-q', '-b', 'main']);
    git(source, ['config', 'user.email', 't@t.dev']);
    git(source, ['config', 'user.name', 't']);
    writeFileSync(join(source, 'leak.txt'), `token=ghp_${'k'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: unrelated leak']);
    git(source, ['remote', 'add', 'release', remote]);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/unrelated ${head} refs/heads/unrelated ${'0'.repeat(40)}\n`;
    const result = runHook(source, input);
    expect(result.status).toBe(1);
    expect(result.output).toContain('PUBLIC_HYGIENE_SECRET');
  });


  it('refuses to install into a shared absolute hooks path', () => {
    const source = makeSource(false);
    const shared = mkdtempSync(join(tmpdir(), 'specode-shared-hooks-'));
    cleanups.push(shared);
    git(source, ['config', 'core.hooksPath', shared]);
    let status = 0;
    let output = '';
    try {
      output = execFileSync(process.execPath, [HOOK_INSTALLER, '--cwd', source, '--json'], { shell: false, encoding: 'utf8' });
    } catch (error) {
      const e = error as { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      status = e.status ?? 1;
      output = String(e.stdout ?? '') + String(e.stderr ?? '');
    }
    expect(status).toBe(1);
    expect(output).toContain('shared');
    expect(existsSync(join(shared, 'pre-push'))).toBe(false);
  });


  it('bases the scan on the configured push URL rather than the fetch URL', () => {
    const fetchRemote = makeBareRemote();
    const pushRemote = makeBareRemote();
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'tmp', pushRemote]);
    git(seed, ['push', '-q', 'tmp', 'HEAD:main']);
    const pushTip = git(pushRemote, ['rev-parse', 'refs/heads/main']).trim();

    const source = makeSource(false);
    git(source, ['remote', 'add', 'release', fetchRemote]);
    git(source, ['remote', 'set-url', '--push', 'release', pushRemote]);
    writeFileSync(join(source, 'leak.txt'), `token=ghp_${'l'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: leak']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/main ${head} refs/heads/main ${pushTip}\n`;
    const result = runHook(source, input, 'release');
    expect(result.status).toBe(1);
    expect(result.output).toContain('PUBLIC_HYGIENE_SECRET');
  });


  it('checks every configured push URL before narrowing the scan', () => {
    const firstRemote = makeBareRemote();
    const secondRemote = makeBareRemote();
    const secondSeed = makeSource(false);
    git(secondSeed, ['remote', 'add', 'tmp', secondRemote]);
    git(secondSeed, ['push', '-q', 'tmp', 'HEAD:main']);

    const source = makeSource(false);
    writeFileSync(join(source, 'leak.txt'), `token=ghp_${'n'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: leak']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    git(source, ['remote', 'add', 'release', firstRemote]);
    git(source, ['push', '-q', 'release', 'HEAD:main']);
    git(source, ['remote', 'set-url', '--push', '--add', 'release', firstRemote]);
    git(source, ['remote', 'set-url', '--push', '--add', 'release', secondRemote]);
    const input = `refs/heads/main ${head} refs/heads/main ${head}\n`;
    const result = runHook(source, input, 'release');
    expect(result.status).toBe(1);
    expect(result.output).toContain('PUBLIC_HYGIENE_SECRET');
  });

  it('keeps every destination ref unchanged when a real multi-URL push hits a public target', () => {
    const devRemote = makeBareRemote();
    const publicRemote = mkdtempSync(join(tmpdir(), 'specode-public-'));
    cleanups.push(publicRemote);
    git(publicRemote, ['init', '-q', '--bare', '-b', 'main']);

    const source = makeSource(false);
    mkdirSync(join(source, 'private'));
    writeFileSync(join(source, 'private', 'note.md'), 'internal notes\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: internal note']);
    git(source, ['remote', 'add', 'origin', devRemote]);
    git(source, ['remote', 'set-url', '--push', '--add', 'origin', devRemote]);
    git(source, ['remote', 'set-url', '--push', '--add', 'origin', publicRemote]);

    const hook = join(source, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(PRE_PUSH)} "$@"\n`);
    execFileSync('chmod', ['+x', hook], { shell: false });

    let pushOutput = '';
    try {
      git(source, ['push', 'origin', 'HEAD:main'], { PUBLIC_HYGIENE_PUBLIC_REMOTES: 'specode-public-' });
    } catch (error) {
      const e = error as { stdout?: string | Buffer; stderr?: string | Buffer };
      pushOutput = String(e.stdout ?? '') + String(e.stderr ?? '');
    }
    expect(pushOutput).toContain('PUBLIC_HYGIENE_PATH');
    expect(() => git(devRemote, ['rev-parse', '--verify', 'refs/heads/main'])).toThrow();
    expect(() => git(publicRemote, ['rev-parse', '--verify', 'refs/heads/main'])).toThrow();
  });

  it('installs into core.hooksPath and additional git worktrees', () => {
    const source = makeSource();
    git(source, ['config', 'core.hooksPath', '.githooks']);
    const custom = execFileSync(process.execPath, [HOOK_INSTALLER, '--cwd', source, '--json'], { shell: false, encoding: 'utf8' });
    expect(JSON.parse(custom)).toMatchObject({ ok: true });
    expect(existsSync(join(source, '.githooks', 'pre-push'))).toBe(true);

    const worktree = join(mkdtempSync(join(tmpdir(), 'specode-worktree-parent-')), 'wt');
    cleanups.push(worktree);
    git(source, ['worktree', 'add', '-q', '--detach', worktree]);
    git(source, ['config', '--unset', 'core.hooksPath']);
    const installed = execFileSync(process.execPath, [HOOK_INSTALLER, '--cwd', worktree, '--json'], { shell: false, encoding: 'utf8' });
    expect(JSON.parse(installed)).toMatchObject({ ok: true });
    expect(existsSync(join(source, '.git', 'hooks', 'pre-push'))).toBe(true);
  });

});
