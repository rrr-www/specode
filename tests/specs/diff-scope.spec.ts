import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { relativeToRoot, scopeDiffToRoot } from '../../src/domain/diff-scope.js';
import { gitPath } from '../../src/domain/diff-parser.js';
import type { ChangedFile } from '../../src/domain/diff-parser.js';

function file(path: string, extra: Partial<ChangedFile> = {}): ChangedFile {
  return {
    path: gitPath(path),
    status: 'modified',
    addedLines: [{ lineNumber: 1, content: 'x' }],
    removedLineCount: 0,
    isBinary: false,
    hunkCount: 1,
    ...extra,
  };
}

describe('relativeToRoot', () => {
  it('is the identity at the repo root', () => {
    expect(relativeToRoot('src/a.ts', '')).toBe('src/a.ts');
  });
  it('strips the specode-root prefix for files inside it', () => {
    expect(relativeToRoot('packages/p/tests/a.spec.ts', 'packages/p/')).toBe('tests/a.spec.ts');
  });
  it('walks up with ../ for files outside the root', () => {
    expect(relativeToRoot('.github/workflows/ci.yml', 'packages/p/')).toBe('../../.github/workflows/ci.yml');
    expect(relativeToRoot('packages/q/x.ts', 'packages/p/')).toBe('../q/x.ts');
    expect(relativeToRoot('packages/.gitattributes', 'packages/p/')).toBe('../.gitattributes');
  });
  it('accepts a prefix without the trailing slash', () => {
    expect(relativeToRoot('pkg/a.ts', 'pkg')).toBe('a.ts');
  });
  it('PBT: inside paths round-trip through the prefix', () => {
    const seg = fc.stringMatching(/^[a-z]{1,6}$/);
    fc.assert(
      fc.property(fc.array(seg, { maxLength: 3 }), fc.array(seg, { minLength: 1, maxLength: 3 }), (pre, rest) => {
        const prefix = pre.length === 0 ? '' : `${pre.join('/')}/`;
        return relativeToRoot(`${prefix}${rest.join('/')}`, prefix) === rest.join('/');
      }),
    );
  });
});

describe('scopeDiffToRoot', () => {
  it('keeps everything and lists every touched path at the repo root', () => {
    const r = scopeDiffToRoot(
      { files: [file('src/a.ts'), file('b.ts', { status: 'renamed', oldPath: gitPath('a.ts') })] },
      '',
    );
    expect(r.diff.files.map((f) => f.path)).toEqual(['src/a.ts', 'b.ts']);
    expect(r.touchedPaths).toEqual(['src/a.ts', 'b.ts', 'a.ts']);
  });

  it('re-roots inside files and leaves outside files out of the scanned diff', () => {
    const r = scopeDiffToRoot(
      {
        files: [
          file('packages/p/tests/a.spec.ts'),
          file('packages/q/src/x.ts'),
          file('.github/workflows/ci.yml'),
        ],
      },
      'packages/p/',
    );
    expect(r.diff.files.map((f) => f.path)).toEqual(['tests/a.spec.ts']);
    expect(r.touchedPaths).toEqual(['tests/a.spec.ts', '../q/src/x.ts', '../../.github/workflows/ci.yml']);
  });

  it('keeps a rename into the root with its outside old path', () => {
    const r = scopeDiffToRoot(
      { files: [file('pkg/a.ts', { status: 'renamed', oldPath: gitPath('other/a.ts') })] },
      'pkg/',
    );
    expect(r.diff.files[0]?.path).toBe('a.ts');
    expect(r.diff.files[0]?.oldPath).toBe('../other/a.ts');
  });

  it('turns a rename out of the root into a deletion of the inside path', () => {
    const r = scopeDiffToRoot(
      { files: [file('other/lock.json', { status: 'renamed', oldPath: gitPath('pkg/.specode.lock.json') })] },
      'pkg/',
    );
    expect(r.diff.files).toHaveLength(1);
    expect(r.diff.files[0]?.path).toBe('.specode.lock.json');
    expect(r.diff.files[0]?.status).toBe('deleted');
    expect(r.diff.files[0]?.addedLines).toEqual([]);
    expect(r.touchedPaths).toEqual(['../other/lock.json', '.specode.lock.json']);
  });
});
