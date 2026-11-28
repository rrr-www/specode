/**
 * Spec: the `specode hook stop` command wiring (Claude Code Stop hook
 * contract: exit 0 lets the agent stop, exit 2 feeds stderr back to it).
 * - stdout is always empty; the report goes to stderr;
 * - violations in enforce mode → exit 2 with code, path:line, Why and Fix,
 *   plus the instruction never to edit spec / lock / config files;
 * - `stop_hook_active` → exit 0 with a one-line escalation notice;
 * - setup errors (no specode.yaml, not a git repo) → exit 0, one line;
 * - a missing (or, called directly, unknown) hook name is a coded error (exit 2);
 *   on the command line an unknown name is UNEXPECTED_ARGUMENT (parseCli).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHook } from '../../src/cli/commands/hook.js';
import type { Rendered } from '../../src/cli/dispatch.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'specode-hook-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ANY = 'an' + 'y';
const config = (mode: 'enforce' | 'observe'): string => `version: 1\nmode: ${mode}\nspecPaths: ["tests/**"]\n`;

function repo(mode: 'enforce' | 'observe' = 'enforce', violate = true): string {
  const dir = tmp();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, shell: false, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'specode.yaml'), config(mode));
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  if (violate) writeFileSync(join(dir, 'src', 'a.ts'), `export const a = 1;\nexport const b = (x: ${ANY}) => x;\n`);
  return dir;
}

const EN = { SPECODE_LANG: 'en' };
const run = (
  positionals: readonly string[],
  options: Record<string, string | boolean | undefined>,
  stdin = '',
  env: Record<string, string | undefined> = EN,
): Promise<Rendered> => runHook(positionals, options, { json: false, color: false }, { readStdin: async () => stdin, env });

describe('hook name', () => {
  it('an unknown hook name is a coded error with Why and Fix (exit 2)', async () => {
    const r = await run(['start'], {});
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('UNKNOWN_HOOK');
    expect(r.stderr).toContain('"start"');
    expect(r.stderr).toMatch(/Why: .+/);
    expect(r.stderr).toContain('specode hook stop');
  });

  it('a missing hook name is HOOK_NAME_MISSING', async () => {
    const r = await run([], {});
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('HOOK_NAME_MISSING');
    expect(r.stderr).toContain('specode hook stop');
  });

  it('the hook-name error is Japanese when the locale is ja', async () => {
    const r = await run([], {}, '', { SPECODE_LANG: 'ja' });
    expect(r.stderr).toContain('HOOK_NAME_MISSING');
    expect(r.stderr).toContain('直し方');
  });

  it('under --json the error is the JSON error document', async () => {
    const r = await runHook(['nope'], {}, { json: true, color: false }, { readStdin: async () => '', env: EN });
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, code: 'UNKNOWN_HOOK', command: 'hook' });
  });
});

describe('hook stop', () => {
  it('a clean tree → exit 0 and no output at all', async () => {
    const r = await run(['stop'], { cwd: repo('enforce', false) });
    expect(r).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('violations in enforce mode → exit 2 with code, path:line, Why, Fix and the spec-lock rule', async () => {
    const r = await run(['stop'], { cwd: repo() }, '{"stop_hook_active": false}');
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('ESCAPE_HATCH');
    expect(r.stderr).toContain('src/a.ts:2');
    expect(r.stderr).toMatch(/Why: .+/);
    expect(r.stderr).toMatch(/Fix: .+/);
    expect(r.stderr).toContain('.specode.lock.json');
    expect(r.stderr).toContain('specode.yaml');
    expect(r.stderr).toMatch(/never edit/i);
    expect(r.stderr).not.toContain('\x1b[');
  });

  it('Japanese report when the locale is ja', async () => {
    const r = await run(['stop'], { cwd: repo() }, '', { SPECODE_LANG: 'ja' });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('ESCAPE_HATCH');
    expect(r.stderr).toContain('直し方');
    expect(r.stderr).toContain('.specode.lock.json');
    expect(r.stderr).toMatch(/仕様ファイル/);
  });

  it('the payload cwd is used when --cwd is not given', async () => {
    const dir = repo();
    const r = await run(['stop'], {}, JSON.stringify({ cwd: dir, hook_event_name: 'Stop' }));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('src/a.ts:2');
  });

  it('--cwd wins over the payload cwd', async () => {
    const r = await run(['stop'], { cwd: repo('enforce', false) }, JSON.stringify({ cwd: repo() }));
    expect(r.code).toBe(0);
  });

  it('invalid stdin is treated as an empty payload', async () => {
    const r = await run(['stop'], { cwd: repo() }, '{not json');
    expect(r.code).toBe(2);
  });

  it('circuit breaker: stop_hook_active → exit 0 with a one-line escalation notice', async () => {
    const r = await run(['stop'], { cwd: repo() }, '{"stop_hook_active": true}');
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/1 violation\(s\)/);
    expect(r.stderr).toMatch(/human/);
  });

  it('circuit breaker notice in Japanese', async () => {
    const r = await run(['stop'], { cwd: repo() }, '{"stop_hook_active": true}', { SPECODE_LANG: 'ja' });
    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/人/);
  });

  it('observe mode reports to stderr but never blocks', async () => {
    const r = await run(['stop'], { cwd: repo('observe') });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('ESCAPE_HATCH');
    expect(r.stderr).toContain('mode=observe');
  });

  it('observe mode still blocks a governance violation (specode.yaml edited)', async () => {
    const dir = repo('observe', false);
    writeFileSync(join(dir, 'specode.yaml'), `${config('observe')}# loosened\n`);
    const r = await run(['stop'], { cwd: dir });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('specode.yaml');
  });

  it('no specode.yaml → exit 0 with one stderr line naming the code', async () => {
    const dir = tmp();
    execFileSync('git', ['init', '-q'], { cwd: dir, shell: false });
    const r = await run(['stop'], { cwd: dir });
    expect(r.code).toBe(0);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toContain('CONFIG_NOT_FOUND');
  });

  it('not a git repository → exit 0 with one stderr line naming the code', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'specode.yaml'), config('enforce'));
    const r = await run(['stop'], { cwd: dir });
    expect(r.code).toBe(0);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/NOT_A_GIT_REPO|GIT_FAILED/);
  });

  it('setup error line in Japanese', async () => {
    const dir = tmp();
    execFileSync('git', ['init', '-q'], { cwd: dir, shell: false });
    const r = await run(['stop'], { cwd: dir }, '', { SPECODE_LANG: 'ja' });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('CONFIG_NOT_FOUND');
    expect(r.stderr).toMatch(/止めません/);
  });
});
