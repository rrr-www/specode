import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getHeadSha,
  getRepoRoot,
  getUnifiedDiff,
  hasHeadCommit,
  getRepoState,
  listTrackedFiles,
  listUntrackedFiles,
  listWorkingFiles,
  GitError,
  EMPTY_TREE_SHA,
} from '../../src/adapters/git.js';
import { EMPTY_TREE_SHA256, emptyTreeFor } from '../../src/adapters/git-diff.js';
import { parseUnifiedDiff } from '../../src/domain/diff-parser.js';

let repo: string;
let outside: string;

function git(cwd: string, args: readonly string[], input?: string): string {
  return execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8', ...(input !== undefined ? { input } : {}) });
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'specode-git-'));
  outside = mkdtempSync(join(tmpdir(), 'specode-norepo-'));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 't@t.dev']);
  git(repo, ['config', 'user.name', 't']);
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'README.md'), '# t\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'init']);
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('git adapter (real temp repo)', () => {
  it('resolves repo root and HEAD sha', async () => {
    const root = await getRepoRoot(repo);
    expect(root).not.toBeNull();
    const sha = await getHeadSha(repo);
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(await hasHeadCommit(repo)).toBe(true);
  });

  it('lists tracked files as posix paths', async () => {
    const files = await listTrackedFiles(repo);
    expect(files).toContain('src/a.ts');
    expect(files).toContain('README.md');
    for (const f of files) expect(f).not.toContain('\\');
  });

  it('separates tracked and untracked files in one tagged working-tree listing', async () => {
    writeFileSync(join(repo, 'H new-file.ts'), 'export const fresh = 1;\n');
    const files = await listWorkingFiles(repo);
    expect(files.tracked).toContain('src/a.ts');
    expect(files.tracked).not.toContain('H new-file.ts');
    expect(files.untracked).toContain('H new-file.ts');
    rmSync(join(repo, 'H new-file.ts'));
  });

  it('returns empty diff for clean worktree vs HEAD', async () => {
    expect((await getUnifiedDiff(repo)).trim()).toBe('');
  });

  it('captures uncommitted modifications vs HEAD', async () => {
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\nexport const a2 = 2;\n');
    const diff = await getUnifiedDiff(repo);
    const parsed = parseUnifiedDiff(diff);
    const f = parsed.files.find((x) => x.path === 'src/a.ts');
    expect(f?.addedLines.some((l) => l.content.includes('a2'))).toBe(true);
    git(repo, ['checkout', '--', 'src/a.ts']);
  });

  it('diffs base...HEAD for committed changes', async () => {
    const base = git(repo, ['rev-parse', 'HEAD']).trim();
    writeFileSync(join(repo, 'src', 'b.ts'), 'export const b = 1;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'add b']);
    const diff = await getUnifiedDiff(repo, base);
    const parsed = parseUnifiedDiff(diff);
    expect(parsed.files.some((f) => f.path === 'src/b.ts' && f.status === 'added')).toBe(true);
  });

  it('throws REF_NOT_FOUND for a bogus base', async () => {
    await expect(getUnifiedDiff(repo, 'deadbeef'.repeat(5))).rejects.toMatchObject({
      code: 'REF_NOT_FOUND',
    });
  });

  it('rejects option-like base refs — no argument injection into git diff', async () => {
    const target = join(outside, 'inject');
    await expect(getUnifiedDiff(repo, `--output=${target}`)).rejects.toBeInstanceOf(GitError);
    // --output=<f> would have written the diff to <f>...HEAD; it must not exist.
    expect(existsSync(`${target}...HEAD`)).toBe(false);
    await expect(getUnifiedDiff(repo, '--help')).rejects.toBeInstanceOf(GitError);
  });

  it('throws NOT_A_GIT_REPO outside a repository', async () => {
    await expect(getRepoRoot(outside)).resolves.toBeNull();
    await expect(getHeadSha(outside)).rejects.toBeInstanceOf(GitError);
    await expect(getHeadSha(outside)).rejects.toMatchObject({ code: 'NOT_A_GIT_REPO' });
  });

  it('handles repo with no commits (empty-tree diff)', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'specode-empty-'));
    try {
      git(fresh, ['init', '-q']);
      writeFileSync(join(fresh, 'x.txt'), 'hi\n');
      git(fresh, ['add', 'x.txt']);
      expect(await hasHeadCommit(fresh)).toBe(false);
      const diff = await getUnifiedDiff(fresh);
      const parsed = parseUnifiedDiff(diff);
      expect(parsed.files.some((f) => f.path === 'x.txt' && f.status === 'added')).toBe(true);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});

describe('git adapter — hostile config, attributes and file names', () => {
  let r: string;
  beforeAll(() => {
    r = mkdtempSync(join(tmpdir(), 'specode-git-hostile-'));
    git(r, ['init', '-q', '-b', 'main']);
    git(r, ['config', 'user.email', 't@t.dev']);
    git(r, ['config', 'user.name', 't']);
    mkdirSync(join(r, 'src'), { recursive: true });
    writeFileSync(join(r, 'src', 'a.ts'), 'export const a = 1;\n');
    git(r, ['add', '-A']);
    git(r, ['commit', '-qm', 'init']);
    // Everything a user's (or a PR's) config can do to the diff output.
    for (const [k, v] of [
      ['color.ui', 'always'],
      ['color.diff', 'always'],
      ['diff.external', '/bin/false'],
      ['diff.noprefix', 'true'],
      ['diff.mnemonicPrefix', 'true'],
      ['diff.relative', 'true'],
      ['core.quotepath', 'true'],
      ['diff.hide.textconv', 'sh -c "echo hidden"'],
    ] as const) {
      git(r, ['config', k, v]);
    }
  });
  afterAll(() => rmSync(r, { recursive: true, force: true }));

  it('a `diff=<driver>` textconv attribute cannot rewrite source in the diff', async () => {
    writeFileSync(join(r, '.gitattributes'), '*.ts diff=hide\n');
    writeFileSync(join(r, 'src', 'b.ts'), 'const x = y as any;\n');
    git(r, ['add', '-A']);
    const parsed = parseUnifiedDiff(await getUnifiedDiff(r));
    const b = parsed.files.find((f) => f.path === 'src/b.ts');
    expect(b?.isBinary).toBe(false);
    expect(b?.addedLines.map((l) => l.content)).toEqual(['const x = y as any;']);
    git(r, ['reset', '-q']);
    rmSync(join(r, '.gitattributes'));
    rmSync(join(r, 'src', 'b.ts'));
  });

  it('a `-diff` attribute alone: a binary summary in the plain diff, full text via textPaths', async () => {
    // Only `-diff` here: a later `diff=<driver>` line would override it and the case would not be exercised.
    writeFileSync(join(r, '.gitattributes'), 'src/** -diff\n');
    writeFileSync(join(r, 'src', 'b.ts'), 'const x = y as any;\n');
    git(r, ['add', '-A']);
    const plain = parseUnifiedDiff(await getUnifiedDiff(r)).files.find((f) => f.path === 'src/b.ts');
    expect(plain?.isBinary).toBe(true);
    const forced = parseUnifiedDiff(await getUnifiedDiff(r, undefined, { textPaths: ['src/b.ts'] }));
    const b = forced.files.find((f) => f.path === 'src/b.ts');
    expect(b?.isBinary).toBe(false);
    expect(b?.addedLines.map((l) => l.content)).toEqual(['const x = y as any;']);
    git(r, ['reset', '-q']);
    rmSync(join(r, '.gitattributes'));
    rmSync(join(r, 'src', 'b.ts'));
  });

  it('color, external diff, prefixes, quotepath and diff.relative are pinned', async () => {
    mkdirSync(join(r, 'src', 'sub'), { recursive: true });
    writeFileSync(join(r, 'src', 'a.ts'), 'export const a = 1;\nexport const c = 2;\n');
    writeFileSync(join(r, 'src', 'ログ.ts'), 'x\n');
    git(r, ['add', '-A']);
    const parsed = parseUnifiedDiff(await getUnifiedDiff(join(r, 'src', 'sub')));
    expect(parsed.files.map((f) => f.path).sort()).toEqual(['src/a.ts', 'src/ログ.ts']);
    expect(parsed.files.find((f) => f.path === 'src/a.ts')?.addedLines[0]?.content).toBe('export const c = 2;');
    git(r, ['reset', '-q', '--hard']);
  });

  it('ls-files keeps non-ASCII, quote, backslash and whitespace-edged names intact', async () => {
    // `"` and `\\` are not valid in Windows file names: POSIX only.
    const posixOnly = process.platform === 'win32' ? [] : ['q"t.ts', 'b\\s.ts'];
    const names = ['日本語.spec.ts', ...posixOnly, 'trail .ts', ' lead.ts'];
    mkdirSync(join(r, 'n'), { recursive: true });
    for (const n of names) writeFileSync(join(r, 'n', n), 'x\n');
    const untracked = await listUntrackedFiles(r);
    for (const n of names) expect(untracked).toContain(`n/${n}`);
    git(r, ['add', '-A']);
    const tracked = await listTrackedFiles(r);
    for (const n of names) expect(tracked).toContain(`n/${n}`);
    const parsed = parseUnifiedDiff(await getUnifiedDiff(r));
    for (const n of names) expect(parsed.files.map((f) => f.path)).toContain(`n/${n}`);
    git(r, ['reset', '-q', '--hard']);
    rmSync(join(r, 'n'), { recursive: true, force: true });
  });

  it('getRepoState reports the specode-root prefix and HEAD in one call', async () => {
    mkdirSync(join(r, 'pkg', 'p'), { recursive: true });
    const top = await getRepoState(r);
    expect(top.prefix).toBe('');
    expect(top.headSha).toMatch(/^[0-9a-f]{40}$/);
    const sub = await getRepoState(join(r, 'pkg', 'p'));
    expect(sub.prefix).toBe('pkg/p/');
    expect(sub.headSha).toBe(top.headSha);
  });

  it('getRepoState: null HEAD in a repo without commits; NOT_A_GIT_REPO outside', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'specode-empty2-'));
    try {
      git(fresh, ['init', '-q']);
      await expect(getRepoState(fresh)).resolves.toEqual({ prefix: '', headSha: null });
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
    await expect(getRepoState(outside)).rejects.toMatchObject({ code: 'NOT_A_GIT_REPO' });
  });

  it('getUnifiedDiff with hasHead=false diffs against the empty tree', async () => {
    const diff = parseUnifiedDiff(await getUnifiedDiff(r, undefined, { hasHead: false }));
    expect(diff.files.some((f) => f.path === 'src/a.ts' && f.status === 'added')).toBe(true);
  });
});

describe('git adapter — empty tree in the repository object format', () => {
  it('SHA-1: the well-known empty tree', async () => {
    expect(await emptyTreeFor(repo)).toBe(EMPTY_TREE_SHA);
    expect(git(repo, ['hash-object', '-t', 'tree', '--stdin'], '').trim()).toBe(EMPTY_TREE_SHA);
  });

  it('SHA-256: a repository without commits still diffs staged files as added', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'specode-sha256-'));
    try {
      try {
        git(fresh, ['init', '-q', '--object-format=sha256']);
      } catch {
        return; // this git cannot create SHA-256 repositories: nothing to check
      }
      expect(git(fresh, ['hash-object', '-t', 'tree', '--stdin'], '').trim()).toBe(EMPTY_TREE_SHA256);
      expect(await emptyTreeFor(fresh)).toBe(EMPTY_TREE_SHA256);
      writeFileSync(join(fresh, 'x.ts'), 'export const x = 1;\n');
      git(fresh, ['add', 'x.ts']);
      const parsed = parseUnifiedDiff(await getUnifiedDiff(fresh));
      expect(parsed.files.map((f) => [f.path, f.status])).toEqual([['x.ts', 'added']]);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  it('outside a repository it falls back to SHA-1 instead of throwing', async () => {
    expect(await emptyTreeFor(outside)).toBe(EMPTY_TREE_SHA);
  });
});

describe('git adapter — error reporting', () => {
  it('an empty --base is an error, not a silent working-tree diff', async () => {
    await expect(getUnifiedDiff(repo, '')).rejects.toMatchObject({ code: 'REF_NOT_FOUND' });
  });

  it('a nonexistent cwd is not reported as a missing git executable', async () => {
    const gone = join(outside, 'does-not-exist');
    const e: unknown = await getUnifiedDiff(gone).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GitError);
    expect(e instanceof Error ? e.message : '').toMatch(/working directory/);
    expect(e instanceof Error ? e.message : '').not.toMatch(/executable/);
  });
});
