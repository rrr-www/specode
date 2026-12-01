/**
 * Spec: state-store — the single path commands use to read/write
 * `.specode/*.json` state.
 * - loadStateText returns file text, null when absent, and throws a coded
 *   STATE_FILE_UNSAFE PipelineError instead of following a symlink.
 * - saveStateJson writes pretty JSON + newline, maps adapter errors to the
 *   coded refusal (UNWRITABLE keeps its own Why/Fix).
 * - assertStateFileSafe refuses unsafe paths before any work happens.
 * - writtenPath renders the written report path as the caller's cwd sees it.
 */

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PipelineError } from '../../src/cli/pipeline.js';
import {
  assertStateFileSafe,
  loadStateText,
  printUnsafeState,
  saveStateJson,
  unsafeStateWarning,
  writtenPath,
} from '../../src/cli/commands/state-store.js';

const POSIX = process.platform !== 'win32';
const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'specode-state-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('loadStateText / saveStateJson', () => {
  it('round-trips pretty JSON with a trailing newline below .specode/', () => {
    const root = tmp();
    mkdirSync(join(root, '.specode'));
    saveStateJson(root, '.specode/mutation.json', { a: 1 });
    expect(readFileSync(join(root, '.specode/mutation.json'), 'utf8')).toBe('{\n  "a": 1\n}\n');
    expect(loadStateText(root, '.specode/mutation.json')).toBe('{\n  "a": 1\n}\n');
  });

  it('absent file → null, never a throw', () => {
    const root = tmp();
    mkdirSync(join(root, '.specode'));
    expect(loadStateText(root, '.specode/none.json')).toBeNull();
  });

  it('a symlinked state file → STATE_FILE_UNSAFE, never read', () => {
    if (!POSIX) return;
    const root = tmp();
    mkdirSync(join(root, '.specode'));
    writeFileSync(join(root, 'real.json'), '{}');
    symlinkSync(join(root, 'real.json'), join(root, '.specode', 'audit.json'));
    let thrown: unknown;
    try {
      loadStateText(root, '.specode/audit.json');
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(PipelineError);
    expect((thrown as PipelineError).code).toBe('STATE_FILE_UNSAFE');
  });

  it('an I/O failure keeps STATE_FILE_UNWRITABLE with its own Why/Fix', () => {
    if (!POSIX) return;
    const root = tmp();
    const dotdir = join(root, '.specode');
    mkdirSync(dotdir);
    chmodSync(dotdir, 0o555);
    let thrown: unknown;
    try {
      saveStateJson(root, '.specode/report.json', { a: 1 });
    } catch (e) {
      thrown = e;
    } finally {
      chmodSync(dotdir, 0o755);
    }
    expect(thrown).toBeInstanceOf(PipelineError);
    const p = thrown as PipelineError;
    expect(p.code).toBe('STATE_FILE_UNWRITABLE');
    expect(p.issues[0]?.fix).toContain('writable');
  });
});

describe('assertStateFileSafe', () => {
  it('a safe path does not throw', () => {
    const root = tmp();
    mkdirSync(join(root, '.specode'));
    expect(() => assertStateFileSafe(root, '.specode/x.json')).not.toThrow();
  });

  it('a symlinked .specode dir throws STATE_FILE_UNSAFE', () => {
    if (!POSIX) return;
    const root = tmp();
    mkdirSync(join(root, 'real-state'));
    symlinkSync(join(root, 'real-state'), join(root, '.specode'));
    expect(() => assertStateFileSafe(root, '.specode/x.json')).toThrowError(PipelineError);
  });
});

describe('unsafeStateWarning / printUnsafeState', () => {
  it('carries code + sanitized path + Why + Fix', () => {
    const w = unsafeStateWarning({ path: '.specode/audit.json', reason: '.specode is a symbolic link' });
    expect(w.code).toBe('STATE_FILE_UNSAFE');
    expect(w.message).toContain('.specode/audit.json');
    expect(w.message).toContain('symbolic link');
    expect(w.why.length).toBeGreaterThan(0);
    expect(w.fix).toContain('.specode');
  });

  it('prints one warning line per unsafe file to stderr', () => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    printUnsafeState([{ path: '.specode/a.json', reason: 'r1' }, { path: '.specode/b.json', reason: 'r2' }]);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(String(spy.mock.calls[0]?.[0])).toMatch(/^warning: STATE_FILE_UNSAFE: \.specode\/a\.json was not read \(r1\) — Fix: /);
    spy.mockRestore();
  });
});

describe('writtenPath', () => {
  it('is the repo-relative path when cwd is the specode root', () => {
    expect(writtenPath('/repo', '/repo', '.specode/mutation.json')).toBe('.specode/mutation.json');
  });

  it('walks up when the CLI cwd sits below the specode root', () => {
    expect(writtenPath('/repo/src', '/repo', '.specode/mutation.json')).toBe('../.specode/mutation.json');
  });
});
