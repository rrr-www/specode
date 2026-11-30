/**
 * End-to-end: `specode init --with-hooks` and `specode hook stop` through
 * the bundled dist/cli.js, fed the Stop hook payload on stdin the way
 * Claude Code does (exit 0 = stop allowed, exit 2 = stderr goes to the agent).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STOP_HOOK_COMMAND } from '../../src/domain/agent-settings.js';

const CLI = join(import.meta.dirname, '..', '..', 'dist', 'cli.js');
const ANY = 'an' + 'y';
let repo: string;

function git(args: readonly string[]): void {
  execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
}

function run(args: readonly string[], input = ''): { code: number | null; stdout: string; stderr: string } {
  const base: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(SPECODE_|GITHUB_|LC_|LANG$|CI$)/.test(k)) base[k] = v;
  }
  const r = spawnSync('node', [CLI, ...args], {
    cwd: repo,
    shell: false,
    encoding: 'utf8',
    input,
    timeout: 60_000,
    env: { ...base, SPECODE_LANG: 'en' },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'specode-hook-e2e-'));
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'user.name', 't']);
  mkdirSync(join(repo, 'src'));
  mkdirSync(join(repo, 'tests'));
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'tests', 'a.spec.ts'), "import { test } from 'vitest';\ntest('a', () => {});\n");
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('init --with-hooks → hook stop', () => {
  it('init writes the Stop hook into .claude/settings.json', () => {
    const r = run(['init', '--greenfield', '--with-hooks']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('.claude/settings.json');
    const settings = JSON.parse(readFileSync(join(repo, '.claude', 'settings.json'), 'utf8'));
    expect(settings.hooks.Stop[0].hooks[0]).toEqual({ type: 'command', command: STOP_HOOK_COMMAND });
    git(['add', '-A']);
    git(['commit', '-qm', 'init']);
  });

  it('a clean tree lets the agent stop silently', () => {
    expect(run(['hook', 'stop'], JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false, cwd: repo }))).toEqual({
      code: 0,
      stdout: '',
      stderr: '',
    });
  });

  it('a violation blocks the stop (exit 2) with an actionable stderr report', () => {
    writeFileSync(join(repo, 'src', 'a.ts'), `export const a = 1;\nexport const b = (x: ${ANY}) => x;\n`);
    const r = run(['hook', 'stop'], JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false }));
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('ESCAPE_HATCH  src/a.ts:2');
    expect(r.stderr).toContain('Fix:');
    expect(r.stderr).toContain('Never edit spec files');
  });

  it('the retry after a block escalates instead of blocking again', () => {
    const r = run(['hook', 'stop'], JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: true }));
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('escalating to the human');
  });

  it('no stdin at all is an empty payload', () => {
    expect(run(['hook', 'stop']).code).toBe(2);
  });

  it('an unknown hook name is a coded usage error naming the valid one', () => {
    const r = run(['hook', 'pre']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('UNEXPECTED_ARGUMENT');
    expect(r.stderr).toContain('specode hook stop');
  });

  it('a missing hook name is HOOK_NAME_MISSING', () => {
    const r = run(['hook']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('HOOK_NAME_MISSING');
  });

  it('a second positional is rejected', () => {
    const r = run(['hook', 'stop', 'extra']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('UNEXPECTED_ARGUMENT');
  });
});
