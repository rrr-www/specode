/**
 * Spec: `specode init --with-hooks` never writes outside the repository.
 * A `.claude` symlink that points outside the repo — with or without a
 * settings.json at its target — is refused with a warning instead of being
 * followed (CWE-59). A `.claude` directory is created when absent.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installStopHook } from '../../src/cli/commands/init-hooks.js';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), 'specode-init-hooks-'));
  roots.push(d);
  return d;
}

describe('installStopHook: path safety', () => {
  it('refuses a .claude symlink pointing outside the repository', async () => {
    const d = repo();
    const outside = repo();
    symlinkSync(outside, join(d, '.claude'), 'dir');
    const r = await installStopHook(d);
    expect(r.kind).toBe('refused');
    expect(existsSync(join(outside, 'settings.json'))).toBe(false);
  });

  it('refuses a dangling .claude symlink', async () => {
    const d = repo();
    symlinkSync(join(d, 'no-such-dir'), join(d, '.claude'), 'dir');
    expect((await installStopHook(d)).kind).toBe('refused');
  });

  it('refuses a .claude that is a regular file', async () => {
    const d = repo();
    writeFileSync(join(d, '.claude'), 'not a dir\n');
    expect((await installStopHook(d)).kind).toBe('refused');
  });

  it('writes the hook when .claude is absent or a real directory', async () => {
    const d = repo();
    expect((await installStopHook(d)).kind).toBe('written');
    expect(readFileSync(join(d, '.claude', 'settings.json'), 'utf8')).toContain('specode hook stop');
    const d2 = repo();
    mkdirSync(join(d2, '.claude'));
    expect((await installStopHook(d2)).kind).toBe('written');
  });
});

describe('installStopHook: in-repo .claude links are refused too', () => {
  it('refuses a .claude symlink resolving inside the repository', async () => {
    const d = repo();
    mkdirSync(join(d, 'real-claude'));
    symlinkSync(join(d, 'real-claude'), join(d, '.claude'), 'dir');
    expect((await installStopHook(d)).kind).toBe('refused');
    expect(existsSync(join(d, 'real-claude', 'settings.json'))).toBe(false);
  });
});
