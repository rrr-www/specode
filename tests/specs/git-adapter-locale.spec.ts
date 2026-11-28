import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { getRepoRoot, getRepoState, getUnifiedDiff, runGit, GitError } from '../../src/adapters/git.js';
import { getCommitParents } from '../../src/adapters/git-parents.js';
import { parseCommitSha } from '../../src/domain/sha-discipline.js';

const POSIX = process.platform !== 'win32';
const SAVED = { ...process.env };
let repo: string;
let empty: string;
let shimDir: string;

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });
}

/** Put a fake `git` (a /bin/sh script) first on PATH. */
function shim(script: string): void {
  writeFileSync(join(shimDir, 'git'), `#!/bin/sh\n${script}\n`);
  chmodSync(join(shimDir, 'git'), 0o755);
  process.env['PATH'] = `${shimDir}${delimiter}${SAVED['PATH'] ?? ''}`;
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'specode-git-loc-'));
  empty = mkdtempSync(join(tmpdir(), 'specode-git-loc-empty-'));
  shimDir = mkdtempSync(join(tmpdir(), 'specode-git-shim-'));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 't@t.dev']);
  git(repo, ['config', 'user.name', 't']);
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'init']);
  git(empty, ['init', '-q', '-b', 'main']);
});

afterEach(() => {
  for (const k of ['PATH', 'LC_ALL', 'LANG', 'LANGUAGE']) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
});

afterAll(() => {
  for (const d of [repo, empty, shimDir]) rmSync(d, { recursive: true, force: true });
});

function german(): void {
  delete process.env['LC_ALL'];
  process.env['LANG'] = 'en_US.UTF-8';
  process.env['LANGUAGE'] = 'de';
}

describe('git adapter — error classification does not depend on the user locale', () => {
  it('LANGUAGE=de: a bogus base is still REF_NOT_FOUND', async () => {
    german();
    await expect(getUnifiedDiff(repo, 'deadbeef'.repeat(5))).rejects.toMatchObject({ code: 'REF_NOT_FOUND' });
  });

  it('LANGUAGE=de: a repository without commits still reports a null HEAD', async () => {
    german();
    expect(await getRepoState(empty)).toEqual({ prefix: '', headSha: null });
  });

  it('git always runs with LC_ALL=C, LANG=C and an empty LANGUAGE', async () => {
    if (!POSIX) return; // needs sh / setsid
    german();
    shim('printf "%s|%s|%s\\n" "$LC_ALL" "$LANG" "$LANGUAGE"');
    expect(await getRepoRoot(repo)).toBe('C|C|');
  });

  it('getCommitParents pins the locale too', async () => {
    if (!POSIX) return; // needs sh / setsid
    german();
    const parent = 'b'.repeat(40);
    shim(`[ "$LC_ALL" = C ] && [ -z "$LANGUAGE" ] && echo ${parent}`);
    const sha = parseCommitSha('a'.repeat(40));
    if (sha === null) throw new Error('fixture sha');
    expect(await getCommitParents(repo, sha)).toEqual([parent]);
  });
});

describe('git adapter — failure messages and timeouts', () => {
  it('names the subcommand, not the leading `-c` option', async () => {
    const e: unknown = await getUnifiedDiff(repo, 'deadbeef'.repeat(5)).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GitError);
    const message = e instanceof Error ? e.message : '';
    expect(message).toMatch(/^git diff failed: /);
    expect(message).not.toContain('git -c failed');
  });

  it('a hung git is killed at the timeout and reported as GIT_FAILED', async () => {
    if (!POSIX) return; // needs sh / setsid
    shim('exec sleep 5');
    const t0 = Date.now();
    const e: unknown = await runGit(repo, ['status'], { timeoutMs: 200 }).catch((x: unknown) => x);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(e).toBeInstanceOf(GitError);
    expect(e).toMatchObject({ code: 'GIT_FAILED' });
    expect(e instanceof Error ? e.message : '').toMatch(/^git status timed out after 0\.2s/);
  });
});
