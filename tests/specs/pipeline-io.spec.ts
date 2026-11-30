/**
 * Pipeline spec-entry construction: unchanged files may reuse metadata the
 * lock already certified for exactly the same bytes; changed bytes are
 * counted again.
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/adapters/fs.js';
import { buildSpecEntries } from '../../src/cli/pipeline-io.js';
import type { SpecLockManifest } from '../../src/domain/spec-lock.js';
import { toPosixPath } from '../../src/domain/types.js';

const dirs: string[] = [];
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'specode-pipeline-io-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'tests'), { recursive: true });
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function lockedFor(path: string, content: string, lines: number, testCount: number): SpecLockManifest {
  return {
    version: 1,
    lockedAt: '2026-01-01T00:00:00.000Z',
    reason: '',
    files: { [path]: { sha256: sha256Hex(content), lines, testCount } },
  };
}

describe('buildSpecEntries', () => {
  it('reuses locked metadata when the content hash is unchanged', async () => {
    const root = repo();
    const path = toPosixPath('tests/same.spec.ts');
    const content = 'it("x", () => {});\n';
    writeFileSync(join(root, path), content);
    const locked = lockedFor(path, content, 999, 77);

    const entries = await buildSpecEntries(root, [path], undefined, locked);

    expect(entries).toEqual([{ path, sha256: sha256Hex(content), lines: 999, testCount: 77 }]);
  });

  it('counts lines and tests again when the content hash differs', async () => {
    const root = repo();
    const path = toPosixPath('tests/changed.spec.ts');
    writeFileSync(join(root, path), 'it("x", () => {});\nit("y", () => {});\n');
    const locked = lockedFor(path, 'it("x", () => {});\n', 999, 77);

    const entries = await buildSpecEntries(root, [path], undefined, locked);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.lines).toBe(2);
    expect(entries[0]?.testCount).toBe(2);
  });
});
