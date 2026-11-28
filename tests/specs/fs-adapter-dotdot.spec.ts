/**
 * `readRegularFile` containment: a name that merely STARTS with `..`
 * (`..evil.ts`, `..dir/a.ts`) is inside the root; only a path whose first
 * relative segment IS `..` (or that resolves to another absolute location)
 * is outside. Regression: `rel.startsWith('..')` hid such files from
 * `specode check` and dropped them from the lock.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { readRegularFile } from '../../src/adapters/fs.js';

let base: string;
let root: string;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'specode-fs-dotdot-'));
  root = join(base, 'root');
  mkdirSync(join(root, '..dir', 'nested'), { recursive: true });
  mkdirSync(join(root, 'sub'));
  mkdirSync(join(base, '..sibling'));
  writeFileSync(join(root, '..evil.ts'), 'const x: any = 1;\r\n');
  writeFileSync(join(root, '..x.spec.ts'), 'spec\n');
  writeFileSync(join(root, '...'), 'dots\n');
  writeFileSync(join(root, '..dir', 'a.ts'), 'a\n');
  writeFileSync(join(root, '..dir', 'nested', 'b.ts'), 'b\n');
  writeFileSync(join(root, 'sub', '..inner.ts'), 'inner\n');
  writeFileSync(join(base, 'secret.txt'), 'secret\n');
  writeFileSync(join(base, '..sibling', 'secret.txt'), 'secret\n');
  symlinkSync(join(root, '..evil.ts'), join(root, 'link-to-dotdot'));
  symlinkSync(join(base, 'secret.txt'), join(root, '..out-link'));
  symlinkSync(join(base, '..sibling'), join(root, '..out-dir-link'));
  symlinkSync(join(base, '..sibling', 'secret.txt'), join(root, 'sibling-link'));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('readRegularFile — names that start with `..` are inside the root', () => {
  it('reads a root-level `..name` file', async () => {
    expect(await readRegularFile(join(root, '..evil.ts'), root)).toEqual({ kind: 'file', content: 'const x: any = 1;\n' });
    expect(await readRegularFile(join(root, '..x.spec.ts'), root)).toEqual({ kind: 'file', content: 'spec\n' });
    expect(await readRegularFile(join(root, '...'), root)).toEqual({ kind: 'file', content: 'dots\n' });
  });

  it('reads files below a `..dir` directory and `..name` files below a normal one', async () => {
    expect(await readRegularFile(join(root, '..dir', 'a.ts'), root)).toEqual({ kind: 'file', content: 'a\n' });
    expect(await readRegularFile(join(root, '..dir', 'nested', 'b.ts'), root)).toEqual({ kind: 'file', content: 'b\n' });
    expect(await readRegularFile(join(root, 'sub', '..inner.ts'), root)).toEqual({ kind: 'file', content: 'inner\n' });
  });

  it('follows an in-root symlink whose target is a `..name` file', async () => {
    expect((await readRegularFile(join(root, 'link-to-dotdot'), root)).kind).toBe('file');
  });

  it('a `..dir` directory itself is still not regular', async () => {
    expect((await readRegularFile(join(root, '..dir'), root)).kind).toBe('not_regular');
  });

  it('any `..`-prefixed file name directly under the root is readable (property)', async () => {
    const suffix = fc.stringMatching(/^[A-Za-z0-9_.-]{1,12}$/);
    await fc.assert(
      fc.asyncProperty(suffix, async (s) => {
        const name = `..p${s}`; // never collides with the fixtures above
        writeFileSync(join(root, name), 'p\n');
        try {
          expect(await readRegularFile(join(root, name), root)).toEqual({ kind: 'file', content: 'p\n' });
        } finally {
          rmSync(join(root, name), { force: true });
        }
      }),
      { numRuns: 25 },
    );
  });
});

describe('readRegularFile — escapes are still refused', () => {
  it('a `..`-named symlink leaving the root is not followed', async () => {
    expect((await readRegularFile(join(root, '..out-link'), root)).kind).toBe('not_regular');
    expect((await readRegularFile(join(root, '..out-dir-link', 'secret.txt'), root)).kind).toBe('not_regular');
  });

  it('a symlink into a `..`-named sibling of the root is outside', async () => {
    expect((await readRegularFile(join(root, 'sibling-link'), root)).kind).toBe('not_regular');
  });

  it('a path climbing out with a real `..` segment is outside', async () => {
    expect((await readRegularFile(join(root, '..', 'secret.txt'), root)).kind).toBe('not_regular');
    expect((await readRegularFile(join(root, 'sub', '..', '..', 'secret.txt'), root)).kind).toBe('not_regular');
    expect((await readRegularFile(join(root, '..', '..sibling', 'secret.txt'), root)).kind).toBe('not_regular');
  });
});
