/**
 * `specode evidence` persists the recorded argv in `.specode/evidence.json`,
 * a file that is typically committed. An argv element that looks like a
 * credential therefore gets a warning BEFORE the command runs — never a
 * refusal (recording is opt-in and local), and never the secret itself in
 * the warning text.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { secretLikeArgs } from '../../src/domain/secret-args.js';
import { cmdEvidence } from '../../src/cli/commands/evidence.js';
import type { RunResult, runCommand } from '../../src/adapters/runner.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(yaml: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'specode-evsec-')));
  dirs.push(dir);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'specode.yaml'), yaml);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return dir;
}

const CONFIG = 'version: 1\nspecPaths: ["tests/**"]\n';

function ok(): RunResult {
  return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null };
}

function runner(): typeof runCommand {
  return async () => ok();
}

describe('secretLikeArgs: credential shapes in a recorded argv', () => {
  it.each([
    [`ghp_${'a'.repeat(30)}`],
    [`github_pat_${'a'.repeat(30)}`],
    [`sk-${'a'.repeat(30)}`],
    [`sk-ant-${'a'.repeat(30)}`],
    [`npm_${'a'.repeat(35)}`],
    [`xoxb-${'a'.repeat(15)}`],
    [`AKIA${'A'.repeat(16)}`],
    [`AIza${'a'.repeat(35)}`],
    [`eyJ${'a'.repeat(15)}.eyJ${'b'.repeat(15)}.${'c'.repeat(15)}`],
    ['token=abcdef123456'],
    ['api_key:abcdef123456'],
    ['Authorization: Bearer abcdef123456'],
    ['https://user:' + 'hunter2pass@example.com/repo'],
  ])('flags %s', (arg) => {
    expect(secretLikeArgs(['node', 'script.js', arg])).toEqual([2]);
  });

  it.each([
    ['npm'], ['test'], ['--token'], ['--api-key'],
    ['token=short'],
    ['coverage=80'], ['timeout=300'],
    ['src/a.spec.ts'], ['specode.yaml'],
    ['api_key=your-key-here'], ['token=<redacted>'], ['password=example'],
  ])('ignores %s', (arg) => {
    expect(secretLikeArgs(['node', 'run.js', arg])).toEqual([]);
  });

  it('reports every flagged index, in order', () => {
    const argv = ['run', `ghp_${'a'.repeat(30)}`, 'clean', `sk-${'b'.repeat(30)}`];
    expect(secretLikeArgs(argv)).toEqual([1, 3]);
  });
});

describe('cmdEvidence: warns when the recorded argv carries a credential shape', () => {
  it('warns (coded, without echoing the secret) and still records', async () => {
    const dir = repo(CONFIG);
    const secret = `ghp_${'s'.repeat(30)}`;
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const r = await cmdEvidence({ cwd: dir, kind: 'smoke' }, ['node', '-e', '0', secret], { runCommandImpl: runner() });
      expect(r.error).toBeUndefined();
      expect(r.result?.exitCode).toBe(0);
      const out = spy.mock.calls.map((c) => String(c[0])).join('');
      expect(out).toContain('EVIDENCE_ARG_SECRET');
      expect(out).not.toContain(secret);
    } finally {
      spy.mockRestore();
    }
  });

  it('stays silent for a plain argv', async () => {
    const dir = repo(CONFIG);
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const r = await cmdEvidence({ cwd: dir, kind: 'smoke' }, ['node', '-e', '0'], { runCommandImpl: runner() });
      expect(r.error).toBeUndefined();
      const out = spy.mock.calls.map((c) => String(c[0])).join('');
      expect(out).not.toContain('EVIDENCE_ARG_SECRET');
    } finally {
      spy.mockRestore();
    }
  });
});
