import { afterEach, describe, expect, it } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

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
    git(source, ['update-index', '--add', '--cacheinfo', `100644,${blob},dir\\..\\outside.txt`]);
    git(source, ['commit', '-qm', 'chore: add windows traversal path']);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output);
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('unsafe git path');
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

  it('parents a new target ref on the remote base branch so a release PR can be opened', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);
    const base = git(remote, ['rev-parse', 'refs/heads/main']).trim();

    const source = makeSource();
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote, '--push', '--target-ref', 'release-candidate']);
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as { commit: string; parent: string | null };
    expect(parsed.parent).toBe(base);
    expect(git(remote, ['merge-base', 'refs/heads/main', 'refs/heads/release-candidate']).trim()).toBe(base);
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

  it('parents a new release branch on the remote HEAD when it points at a commit directly', () => {
    const remote = mkdtempSync(join(tmpdir(), 'specode-export-remote-'));
    cleanups.push(remote);
    git(remote, ['init', '-q', '--bare', '-b', 'main']);
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);
    const parent = git(remote, ['rev-parse', 'refs/heads/main']).trim();
    git(remote, ['update-ref', '--no-deref', 'HEAD', parent]);
    const source = makeSource(false);
    const output = join(mkdtempSync(join(tmpdir(), 'specode-export-parent-')), 'out');
    const result = exportRelease(source, output, ['--remote', remote, '--push', '--target-ref', 'release-candidate']);
    expect(result.status).toBe(0);
    const parsed = JSON.parse(result.stdout) as { commit: string; parent: string | null };
    expect(parsed.parent).toBe(parent);
    expect(git(remote, ['merge-base', 'main', 'release-candidate']).trim()).toBe(parent);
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
  function runHook(cwd: string, input: string, remoteName = 'release', remoteUrl = 'https://example.invalid/specode.git', env: Record<string, string> = {}): { status: number; output: string } {
    try {
      const stdout = execFileSync(process.execPath, [PRE_PUSH, remoteName, remoteUrl], {
        cwd,
        shell: false,
        encoding: 'utf8',
        input,
        env: { ...process.env, ...env },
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

  it('does not trust a stale remote-tracking tip when the remote ref has moved', async () => {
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
      const result = await execFileAsync('git', ['push', 'release', 'HEAD:main'], { cwd: source, shell: false, encoding: 'utf8' });
      output = result.stdout;
    } catch (error) {
      const e = error as { code?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      status = typeof e.code === 'number' ? e.code : 1;
      output = String(e.stdout ?? '') + String(e.stderr ?? '');
    }
    expect(status).toBe(1);
    expect(output).toContain('PUBLIC_HYGIENE_SECRET');
    expect(git(remote, ['rev-parse', 'refs/heads/main']).trim()).not.toBe(head);
  });

  it('queries the literal push destination instead of an insteadOf-rewritten URL', () => {
    const remote = makeBareRemote();
    const decoy = makeBareRemote();
    const source = makeSource(false);
    git(source, ['remote', 'add', 'upstream', remote]);
    git(source, ['push', '-q', 'upstream', 'HEAD:main']);
    writeFileSync(join(source, 'leak.txt'), `token=ghp_${'m'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: leak']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    git(source, ['push', '-q', decoy, 'HEAD:main']);
    git(source, ['config', `url.${decoy}.insteadOf`, remote]);
    const input = `refs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n`;
    const result = runHook(source, input, 'release', remote);
    expect(result.status).toBe(1);
    expect(result.output).toContain('PUBLIC_HYGIENE_SECRET');
  });

  it('publishes a clean update only to destinations that pass their own scan', async () => {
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
    git(source, ['remote', 'set-url', '--push', '--add', 'upstream', privateRemote]);
    git(source, ['remote', 'set-url', '--push', '--add', 'upstream', publicRemote]);
    mkdirSync(join(source, 'scripts'), { recursive: true });
    copyFileSync(PRE_PUSH, join(source, 'scripts', 'pre-push-hygiene.mjs'));
    copyFileSync(HYGIENE_SCANNER, join(source, 'scripts', 'check-public-hygiene.mjs'));
    execFileSync(process.execPath, [HOOK_INSTALLER, '--cwd', source, '--json'], { shell: false, encoding: 'utf8' });
    const env = { ...process.env, PUBLIC_HYGIENE_PUBLIC_REMOTES: 'specode-public-remote' };
    let status = 0;
    let output = '';
    try {
      const result = await execFileAsync('git', ['push', 'upstream', 'HEAD:main'], { cwd: source, shell: false, encoding: 'utf8', env });
      output = result.stdout;
    } catch (error) {
      const e = error as { code?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      status = typeof e.code === 'number' ? e.code : 1;
      output = String(e.stdout ?? '') + String(e.stderr ?? '');
    }
    expect(status).toBe(1);
    expect(output).toContain('PUBLIC_HYGIENE_EMAIL');
    expect(git(privateRemote, ['rev-parse', 'refs/heads/main']).trim()).toBe(head);
    expect(git(publicRemote, ['for-each-ref', '--format=%(objectname)', 'refs/heads/main']).trim()).not.toBe(head);
  });

  // A static ssh stand-in: nothing is baked into the script, so no temp path
  // ever becomes shell syntax. SSH_SHIM_REPO selects the repo to serve;
  // SSH_SHIM_LOG (when set) records each ssh argument on its own line.
  function writeSshShim(source: string, body = 'exec git-upload-pack "$SSH_SHIM_REPO"\n'): string {
    const shim = join(source, 'ssh-shim.sh');
    writeFileSync(shim, `#!/bin/sh\n${body}`);
    chmodSync(shim, 0o755);
    return shim;
  }

  it('treats a numeric host:path destination as SSH, not a local path', () => {
    const source = makeSource(false);
    writeFileSync(join(source, 'leak.txt'), `token=ghp_${'n'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: leak']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const log = join(source, 'ssh-args.log');
    writeSshShim(source, 'for a in "$@"; do printf \'%s\\n\' "$a"; done >> "$SSH_SHIM_LOG"\nexit 1\n');
    git(source, ['config', 'core.sshCommand', join(source, 'ssh-shim.sh')]);
    const input = `refs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n`;
    const result = runHook(source, input, 'release', '127.0.0.1:/srv/repo.git', { SSH_SHIM_LOG: log });
    expect(result.status).toBe(1);
    expect(result.output).toContain('PUBLIC_HYGIENE_SECRET');
    expect(readFileSync(log, 'utf8').split('\n')).toContain('127.0.0.1');
  });

  it('classifies a single-letter host:path target the way git does on each platform', () => {
    const source = makeSource(false);
    writeFileSync(join(source, 'leak.txt'), `token=ghp_${'o'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: leak']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const decoy = join(source, 'a:', 'srv', 'repo.git');
    mkdirSync(decoy, { recursive: true });
    git(decoy, ['init', '-q', '--bare', '-b', 'main']);
    git(source, ['push', '-q', decoy, 'HEAD:main']);
    const log = join(source, 'ssh-args.log');
    writeSshShim(source, 'for a in "$@"; do printf \'%s\\n\' "$a"; done >> "$SSH_SHIM_LOG"\nexit 1\n');
    git(source, ['config', 'core.sshCommand', join(source, 'ssh-shim.sh')]);
    const input = `refs/heads/main ${head} refs/heads/main ${'0'.repeat(40)}\n`;
    const result = runHook(source, input, 'release', 'a:/srv/repo.git', { SSH_SHIM_LOG: log });
    if (process.platform === 'win32') {
      // On Windows git reads `a:/srv/repo.git` as drive A: — a local path,
      // so ssh is never invoked and the missing drive still leaves the
      // whole history to be scanned.
      expect(result.status).toBe(1);
      expect(result.output).toContain('PUBLIC_HYGIENE_SECRET');
      expect(existsSync(log)).toBe(false);
    } else {
      // Everywhere else git dials host `a` over SSH; the failing shim proves
      // the attempt, the query finds nothing, and the full history is scanned.
      expect(result.status).toBe(1);
      expect(result.output).toContain('PUBLIC_HYGIENE_SECRET');
      expect(readFileSync(log, 'utf8').split('\n')).toContain('a');
    }
  });

  it('reuses connection config so an authenticated remote still narrows the scan', () => {
    const remote = makeBareRemote();
    const seed = makeSource(false);
    writeFileSync(join(seed, 'old.txt'), 'lead=' + 'person@' + 'example.invalid\n');
    git(seed, ['add', '-A']);
    git(seed, ['commit', '-qm', 'chore: published history']);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);

    const source = mkdtempSync(join(tmpdir(), 'specode-hook-clone-'));
    cleanups.push(source);
    execFileSync('git', ['clone', '-q', remote, source], { shell: false });
    git(source, ['config', 'user.email', 't@t.dev']);
    git(source, ['config', 'user.name', 't']);
    writeSshShim(source);
    // Relative command path: the hook's remote query must resolve it against
    // the worktree just like the real push does.
    git(source, ['config', 'core.sshCommand', './ssh-shim.sh']);
    writeFileSync(join(source, 'clean.txt'), 'clean\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: clean work']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/feature ${head} refs/heads/feature ${'0'.repeat(40)}\n`;
    const result = runHook(source, input, 'release', 'ssh://unreachable.invalid/repo.git', { SSH_SHIM_REPO: remote });
    expect(result.status).toBe(0);
  });

  it('keeps multi-line config values intact so remote queries still parse', () => {
    const remote = makeBareRemote();
    const seed = makeSource(false);
    writeFileSync(join(seed, 'old.txt'), 'lead=' + 'person@' + 'example.invalid\n');
    git(seed, ['add', '-A']);
    git(seed, ['commit', '-qm', 'chore: published history']);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);

    const source = mkdtempSync(join(tmpdir(), 'specode-hook-clone-'));
    cleanups.push(source);
    execFileSync('git', ['clone', '-q', remote, source], { shell: false });
    git(source, ['config', 'user.email', 't@t.dev']);
    git(source, ['config', 'user.name', 't']);
    git(source, ['config', 'credential.helper', 'f() {\n  echo unused\n}\nf']);
    writeFileSync(join(source, 'clean.txt'), 'clean\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: clean work']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/feature ${head} refs/heads/feature ${'0'.repeat(40)}\n`;
    const result = runHook(source, input, 'release', remote);
    expect(result.status).toBe(0);
  });

  it('drops include.path directives but keeps the expanded values they contributed', () => {
    const remote = makeBareRemote();
    const seed = makeSource(false);
    writeFileSync(join(seed, 'old.txt'), 'lead=' + 'person@' + 'example.invalid\n');
    git(seed, ['add', '-A']);
    git(seed, ['commit', '-qm', 'chore: published history']);
    git(seed, ['remote', 'add', 'release', remote]);
    git(seed, ['push', '-q', 'release', 'HEAD:main']);

    const source = mkdtempSync(join(tmpdir(), 'specode-hook-clone-'));
    cleanups.push(source);
    execFileSync('git', ['clone', '-q', remote, source], { shell: false });
    git(source, ['config', 'user.email', 't@t.dev']);
    git(source, ['config', 'user.name', 't']);
    writeSshShim(source);
    // Relative include resolves next to .git/config; its expanded values
    // (the ssh shim) must still reach the remote query.
    writeFileSync(join(source, '.git', 'config.local'), `[core]\n\tsshcommand = ${join(source, 'ssh-shim.sh')}\n`);
    git(source, ['config', 'include.path', 'config.local']);
    writeFileSync(join(source, 'clean.txt'), 'clean\n');
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: clean work']);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/feature ${head} refs/heads/feature ${'0'.repeat(40)}\n`;
    const result = runHook(source, input, 'release', 'ssh://unreachable.invalid/repo.git', { SSH_SHIM_REPO: remote });
    expect(result.status).toBe(0);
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
    const result = runHook(source, input, 'release', remote);
    expect(result.status).toBe(0);
  });

  it('scans the full history of a new branch that shares no ancestor with the remote', () => {
    const remote = makeBareRemote();
    const seed = makeSource(false);
    git(seed, ['remote', 'add', 'tmp', remote]);
    git(seed, ['push', '-q', 'tmp', 'HEAD:main']);

    const source = makeSource(false);
    writeFileSync(join(source, 'leak.txt'), `token=ghp_${'k'.repeat(40)}\n`);
    git(source, ['add', '-A']);
    git(source, ['commit', '-qm', 'chore: leak']);
    git(source, ['remote', 'add', 'release', remote]);
    const head = git(source, ['rev-parse', 'HEAD']).trim();
    const input = `refs/heads/unrelated ${head} refs/heads/unrelated ${'0'.repeat(40)}\n`;
    const result = runHook(source, input, 'release', remote);
    expect(result.status).toBe(1);
    expect(result.output).toContain('PUBLIC_HYGIENE_SECRET');
  });
});
