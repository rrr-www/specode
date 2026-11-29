import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { promises as fsp, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRegularFile } from '../../src/adapters/fs.js';

let root: string;
let outside: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'specode-fs-'));
  outside = mkdtempSync(join(tmpdir(), 'specode-fs-out-'));
  mkdirSync(join(root, 'dir'));
  writeFileSync(join(root, 'a.txt'), 'a\r\nb\n');
  writeFileSync(join(outside, 'secret.txt'), 'secret\n');
  symlinkSync(join(root, 'a.txt'), join(root, 'in-link'));
  symlinkSync(join(root, 'dir'), join(root, 'dir-link'));
  symlinkSync(join(outside, 'secret.txt'), join(root, 'out-link'));
  symlinkSync(join(root, 'nope'), join(root, 'dangling'));
  symlinkSync(outside, join(root, 'out-dir-link'));
  writeFileSync(join(root, 'dir', 'inner.txt'), 'inner\n');
  writeFileSync(join(root, 'locked.txt'), 'x\n');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('readRegularFile', () => {
  it('reads a regular file LF-normalized', async () => {
    expect(await readRegularFile(join(root, 'a.txt'), root)).toEqual({ kind: 'file', content: 'a\nb\n' });
  });

  it('reports missing paths (incl. below a file) as missing', async () => {
    expect((await readRegularFile(join(root, 'nope'), root)).kind).toBe('missing');
    expect((await readRegularFile(join(root, 'a.txt', 'x'), root)).kind).toBe('missing');
  });

  it('directories and directory symlinks are not regular', async () => {
    expect((await readRegularFile(join(root, 'dir'), root)).kind).toBe('not_regular');
    expect((await readRegularFile(join(root, 'dir-link'), root)).kind).toBe('not_regular');
  });

  it('follows a symlink only while it stays inside the root', async () => {
    expect((await readRegularFile(join(root, 'in-link'), root)).kind).toBe('file');
    expect((await readRegularFile(join(root, 'out-link'), root)).kind).toBe('not_regular');
    expect((await readRegularFile(join(root, 'dangling'), root)).kind).toBe('not_regular');
  });

  it('a parent-directory symlink leaving the root is not followed', async () => {
    expect((await readRegularFile(join(root, 'out-dir-link', 'secret.txt'), root)).kind).toBe('not_regular');
    // a directory symlink that stays inside the root is still fine
    expect(await readRegularFile(join(root, 'dir-link', 'inner.txt'), root)).toEqual({ kind: 'file', content: 'inner\n' });
    expect((await readRegularFile(join(root, 'out-dir-link', 'nope.txt'), root)).kind).toBe('missing');
  });

  it('an unreadable file is reported, not thrown', async () => {
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const spy = vi.spyOn(fsp, 'readFile').mockRejectedValue(denied);
    try {
      const r = await readRegularFile(join(root, 'locked.txt'), root);
      expect(r).toEqual({ kind: 'unreadable', reason: 'EACCES' });
    } finally {
      spy.mockRestore();
    }
  });

  it('an lstat failure other than ENOENT is unreadable', async () => {
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const spy = vi.spyOn(fsp, 'lstat').mockRejectedValue(denied);
    try {
      const r = await readRegularFile(join(root, 'dir', 'x'), root);
      expect(r).toEqual({ kind: 'unreadable', reason: 'EACCES' });
    } finally {
      spy.mockRestore();
    }
  });
});
