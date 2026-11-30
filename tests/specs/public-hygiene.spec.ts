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




  it('does not treat the next diff header as added file content', () => {
    const repo = makeRepo();
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'aaa.txt'), 'first\n');
    mkdirSync(join(repo, 'fixtures', 'home', 'alice'), { recursive: true });
    writeFileSync(join(repo, 'fixtures', 'home', 'alice', 'config.json'), '{\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: add several files'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(0);
  });


  it('scans the original blob when Git emits UTF-16 content in a patch', () => {
    const repo = makeRepo();
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, '.gitattributes'), 'utf16.txt diff\n');
    const text = `token=ghp_${'m'.repeat(40)}\n`;
    writeFileSync(join(repo, 'utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: add utf16 text'], { cwd: repo, shell: false });
    const patch = execFileSync('git', ['show', '--format=', '--no-ext-diff', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' });
    expect(patch).toContain('+++ b/utf16.txt');
    expect(patch).not.toContain('Binary files');
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET' && v.file === 'utf16.txt')).toBe(true);
  });

  it('checks every secret-shaped match on a line instead of stopping at a placeholder', () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'two.txt'), `password=EXAMPLEEXAMPLEEXAMPLE password=${'z'.repeat(32)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET')).toBe(true);
  });

  it('detects UTF-16 encoded secrets in tracked files', () => {
    const repo = makeRepo();
    const text = `token=ghp_${'f'.repeat(40)}\n`;
    writeFileSync(join(repo, 'utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET')).toBe(true);
  });

  it('detects BOM-less UTF-16 secrets in both byte orders', () => {
    const repo = makeRepo();
    const text = `token=ghp_${'u'.repeat(40)}\n`;
    const le = Buffer.from(text, 'utf16le');
    const be = Buffer.from(text, 'utf16le').swap16();
    writeFileSync(join(repo, 'le.txt'), le);
    writeFileSync(join(repo, 'be.txt'), be);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    const files = violations(result.stdout).filter((v) => v.code === 'PUBLIC_HYGIENE_SECRET').map((v) => v.file);
    expect(files).toContain('le.txt');
    expect(files).toContain('be.txt');
  });

  it('rejects a personal github.com address but allows the web-flow noreply address', () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'mail.txt'), 'a ' + 'alice@' + 'github.com' + '\nb ' + 'noreply@' + 'github.com' + '\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    const found = violations(result.stdout).filter((v) => v.code === 'PUBLIC_HYGIENE_EMAIL');
    expect(found.map((v) => v.line)).toEqual([1]);
  });

  it('rejects another machine home path in strict mode but permits it in dev mode', () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'path.txt'), 'worktree=' + '/' + 'home' + '/alice/project\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const strict = scan(['--tree'], repo);
    const dev = scan(['--tree', '--dev'], repo);
    expect(strict.status).toBe(1);
    expect(violations(strict.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_LOCAL_PATH')).toBe(true);
    expect(dev.status).toBe(0);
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


  it('accepts GitHub web-flow noreply commit metadata', () => {
    const repo = makeRepo();
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'change.txt'), 'change\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: change'], {
      cwd: repo,
      shell: false,
      env: { ...process.env, GIT_COMMITTER_EMAIL: 'noreply@github.com' },
    });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(0);
  });


  it('detects a secret on an added line that begins like a patch header', () => {
    const repo = makeRepo();
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'header.txt'), `++ token=ghp_${'i'.repeat(40)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: add header-like line'], { cwd: repo, shell: false });
    execFileSync('git', ['rm', '-q', 'header.txt'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: remove header-like line'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET')).toBe(true);
  });

  it('does not treat a real credential as placeholder merely because it contains example text', () => {
    const repo = makeRepo();
    const secret = `${'a'.repeat(20)}example${'b'.repeat(20)}`;
    writeFileSync(join(repo, 'real.txt'), `password=${secret}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET')).toBe(true);
  });

  it('detects UTF-16 secrets in files larger than two MiB', () => {
    const repo = makeRepo();
    const text = `${'a'.repeat(3 * 1024 * 1024)}\ntoken=ghp_${'j'.repeat(40)}\n`;
    writeFileSync(join(repo, 'large-utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    const result = scan(['--tree'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET')).toBe(true);
  });

  it('allows a pushed range that only deletes a forbidden file', () => {
    const repo = makeRepo();
    writeFileSync(join(repo, '.env'), 'OLD=value\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: add env'], { cwd: repo, shell: false });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    execFileSync('git', ['rm', '-q', '.env'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: remove env'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(0);
  });

  it('permits a private-development annotated tag email in dev mode', () => {
    const repo = makeRepo();
    execFileSync('git', ['tag', '-a', 'v-dev', '-m', 'dev tag'], {
      cwd: repo,
      shell: false,
      env: { ...process.env, GIT_COMMITTER_EMAIL: 'person@' + 'example.invalid' },
    });
    const result = scan(['--tag', 'v-dev', '--dev'], repo);
    expect(result.status).toBe(0);
  });

  it('detects a binary forbidden-path file added in the pushed range', () => {
    const repo = makeRepo();
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    mkdirSync(join(repo, 'keys'));
    writeFileSync(join(repo, 'keys', 'cert.p12'), Buffer.from([0x30, 0x82, 0, 1]));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: add binary key'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_PATH' && v.file === 'keys/cert.p12')).toBe(true);
  });

  it('does not reject a push that edits then removes a pre-existing credential', () => {
    const repo = makeRepo();
    const token = `ghp_${'p'.repeat(40)}`;
    writeFileSync(join(repo, 'config.txt'), `token=${token}\nkeep=1\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: publish config'], { cwd: repo, shell: false });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'config.txt'), `token=${token}\nkeep=1\nmigrated=1\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: add migration setting'], { cwd: repo, shell: false });
    writeFileSync(join(repo, 'config.txt'), 'keep=1\nmigrated=1\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: remove dead token'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(0);
    expect(violations(result.stdout)).toEqual([]);
  });

  it('flags only lines added by pushed commits in files git diffs as binary', () => {
    const repo = makeRepo();
    const published = `token=ghp_${'q'.repeat(40)}\nkeep=1\n`;
    writeFileSync(join(repo, 'conf.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(published, 'utf16le')]));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: publish utf16 config'], { cwd: repo, shell: false });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    const updated = `${published}added=1\ntoken=ghp_${'r'.repeat(40)}\n`;
    writeFileSync(join(repo, 'conf.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(updated, 'utf16le')]));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: extend utf16 config'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(1);
    const secrets = violations(result.stdout).filter((v) => v.code === 'PUBLIC_HYGIENE_SECRET' && v.file === 'conf.txt');
    expect(new Set(secrets.map((v) => v.line))).toEqual(new Set([4]));
  });

  it('reports the inserted position when a pushed commit duplicates a secret line', () => {
    const repo = makeRepo();
    const token = `ghp_${'d'.repeat(40)}`;
    const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    writeFileSync(join(repo, 'dup.txt'), utf16(`token=${token}\nx=1\ntoken=${token}\n`));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: publish utf16 config'], { cwd: repo, shell: false });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'dup.txt'), utf16(`token=${token}\ntoken=${token}\nx=1\ntoken=${token}\n`));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: duplicate token line'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(1);
    const secrets = violations(result.stdout).filter((v) => v.code === 'PUBLIC_HYGIENE_SECRET' && v.file === 'dup.txt');
    expect(new Set(secrets.map((v) => v.line))).toEqual(new Set([2]));
  });

  it('flags a secret added after a line containing a newline-like byte', () => {
    const repo = makeRepo();
    const token = `ghp_${'e'.repeat(40)}`;
    const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    writeFileSync(join(repo, 'wide.txt'), utf16('name=\u0a42value\nend=1\n'));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: publish wide-char config'], { cwd: repo, shell: false });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'wide.txt'), utf16(`name=\u0a42value\ntoken=${token}\nend=1\n`));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: add token'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(1);
    const secrets = violations(result.stdout).filter((v) => v.code === 'PUBLIC_HYGIENE_SECRET' && v.file === 'wide.txt');
    expect(new Set(secrets.map((v) => v.line))).toEqual(new Set([2]));
  });

  it('does not flag an unchanged secret line after removing the first line', () => {
    const repo = makeRepo();
    const token = `ghp_${'f'.repeat(40)}`;
    const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    writeFileSync(join(repo, 'shifted.txt'), utf16(`# heading\ntoken=${token}\nendpoint=x\n`));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: publish utf16 config'], { cwd: repo, shell: false });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    writeFileSync(join(repo, 'shifted.txt'), utf16(`token=${token}\nendpoint=x\n`));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: drop heading'], { cwd: repo, shell: false });
    writeFileSync(join(repo, 'shifted.txt'), utf16('endpoint=x\n'));
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: drop token'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(0);
  });

  it('detects secrets added while resolving a merge commit', () => {
    const repo = makeRepo();
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    execFileSync('git', ['checkout', '-qb', 'feature'], { cwd: repo, shell: false });
    writeFileSync(join(repo, 'ok.txt'), 'feature\n');
    execFileSync('git', ['commit', '-qam', 'chore: feature'], { cwd: repo, shell: false });
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: repo, shell: false });
    writeFileSync(join(repo, 'ok.txt'), 'main\n');
    execFileSync('git', ['commit', '-qam', 'chore: main'], { cwd: repo, shell: false });
    try {
      execFileSync('git', ['merge', '--no-ff', 'feature'], { cwd: repo, shell: false, stdio: 'pipe' });
    } catch {
    }
    writeFileSync(join(repo, 'ok.txt'), `resolved token=ghp_${'g'.repeat(40)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: merge feature'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET')).toBe(true);
  });

  it('does not flag a commit that only deletes forbidden paths', () => {
    const repo = makeRepo();
    mkdirSync(join(repo, 'node_modules'));
    writeFileSync(join(repo, 'node_modules', 'dep.js'), 'vendored\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: add vendored dep'], { cwd: repo, shell: false });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    execFileSync('git', ['rm', '-rq', 'node_modules'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: drop vendored dep'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..HEAD`], repo);
    expect(result.status).toBe(0);
    expect(violations(result.stdout)).toEqual([]);
  });

  it('scopes a fallback base scan to commits after the common ancestor', () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'old.txt'), `token=ghp_${'v'.repeat(40)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: already published secret'], { cwd: repo, shell: false });
    execFileSync('git', ['checkout', '-qb', 'feature'], { cwd: repo, shell: false });
    writeFileSync(join(repo, 'clean.txt'), 'clean\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: clean work'], { cwd: repo, shell: false });
    const narrowed = scan(['--range', `${'1'.repeat(40)}..feature`, '--fallback-base', 'main'], repo);
    expect(narrowed.status).toBe(0);
    const full = scan(['--range', `${'1'.repeat(40)}..feature`], repo);
    expect(full.status).toBe(1);
    expect(violations(full.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET')).toBe(true);
  });

  it('skips commits reachable from an excluded ref inside a merged push, but still scans new ones on top', () => {
    const repo = makeRepo();
    // main's tip would fail metadata scan — but it is already public.
    execFileSync('git', ['commit', '-qm', 'chore: published\n\nCo-authored-by: Person <' + 'person@' + 'example.invalid' + '>', '--allow-empty'], { cwd: repo, shell: false });
    // feature branched before it and was already pushed once.
    execFileSync('git', ['checkout', '-qb', 'feature', 'main~1'], { cwd: repo, shell: false });
    writeFileSync(join(repo, 'feature.txt'), 'feature work\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: feature work'], { cwd: repo, shell: false });
    const pushedTip = execFileSync('git', ['rev-parse', 'feature'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    execFileSync('git', ['merge', '-qm', 'merge main into feature', 'main'], { cwd: repo, shell: false });
    const merged = scan(['--range', `${pushedTip}..feature`, '--exclude', 'main'], repo);
    expect(merged.status).toBe(0);
    execFileSync('git', ['commit', '-qm', 'chore: new trailer\n\nCo-authored-by: Fresh <' + 'fresh@' + 'example.invalid' + '>', '--allow-empty'], { cwd: repo, shell: false });
    const onTop = scan(['--range', `${pushedTip}..feature`, '--exclude', 'main'], repo);
    expect(onTop.status).toBe(1);
    expect(violations(onTop.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_COMMIT_EMAIL')).toBe(true);
  });

  it('the fallback base never excludes — a post-push ref must not hide the commits under scan', () => {
    const repo = makeRepo();
    execFileSync('git', ['commit', '-qm', 'chore: published\n\nCo-authored-by: Person <' + 'person@' + 'example.invalid' + '>', '--allow-empty'], { cwd: repo, shell: false });
    execFileSync('git', ['checkout', '-qb', 'feature', 'main~1'], { cwd: repo, shell: false });
    writeFileSync(join(repo, 'feature.txt'), 'feature work\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: feature work'], { cwd: repo, shell: false });
    const pushedTip = execFileSync('git', ['rev-parse', 'feature'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    execFileSync('git', ['merge', '-qm', 'merge main into feature', 'main'], { cwd: repo, shell: false });
    // --fallback-base only anchors the baseline; the merged commit stays in
    // the range and is scanned like the new work.
    const merged = scan(['--range', `${pushedTip}..feature`, '--fallback-base', 'main'], repo);
    expect(merged.status).toBe(1);
    expect(violations(merged.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_COMMIT_EMAIL')).toBe(true);
  });

  it('an excluded ref that is not a local object is ignored rather than failing the scan', () => {
    const repo = makeRepo();
    const base = execFileSync('git', ['rev-parse', 'HEAD~0'], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    execFileSync('git', ['checkout', '-qb', 'feature'], { cwd: repo, shell: false });
    writeFileSync(join(repo, 'feature.txt'), 'feature work\n');
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: feature work'], { cwd: repo, shell: false });
    const result = scan(['--range', `${base}..feature`, '--exclude', '9'.repeat(40)], repo);
    expect(result.status).toBe(0);
  });

  it('falls back to a full-history scan when a triple-dot range has no common ancestor', () => {
    const repo = makeRepo();
    execFileSync('git', ['checkout', '--orphan', 'orphan'], { cwd: repo, shell: false });
    writeFileSync(join(repo, 'leak.txt'), `token=ghp_${'o'.repeat(40)}\n`);
    execFileSync('git', ['add', '-A'], { cwd: repo, shell: false });
    execFileSync('git', ['commit', '-qm', 'chore: unrelated root leak'], { cwd: repo, shell: false });
    const result = scan(['--range', 'main...orphan'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_SECRET')).toBe(true);
  });

  it('detects a non-allowlisted annotated tagger email', () => {
    const repo = makeRepo();
    execFileSync('git', ['tag', '-a', 'v1', '-m', 'release v1'], {
      cwd: repo,
      shell: false,
      env: { ...process.env, GIT_COMMITTER_EMAIL: 'person@' + 'example.invalid' },
    });
    const result = scan(['--tag', 'v1'], repo);
    expect(result.status).toBe(1);
    expect(violations(result.stdout).some((v) => v.code === 'PUBLIC_HYGIENE_COMMIT_EMAIL')).toBe(true);
  });

  it('permits a personal tagger email on annotated tags in dev mode only', () => {
    const repo = makeRepo();
    execFileSync('git', ['tag', '-a', 'v1', '-m', 'release v1'], {
      cwd: repo,
      shell: false,
      env: { ...process.env, GIT_COMMITTER_EMAIL: 'person@' + 'example.invalid' },
    });
    const dev = scan(['--tag', 'v1', '--dev'], repo);
    expect(dev.status).toBe(0);
    const strict = scan(['--tag', 'v1'], repo);
    expect(strict.status).toBe(1);
  });

});
