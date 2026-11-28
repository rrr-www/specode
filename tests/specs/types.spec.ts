import { describe, expect, it } from 'vitest';
import { at, dialectForPath, languageForPath, toPosixPath } from '../../src/domain/types.js';

describe('languageForPath / toPosixPath', () => {
  it('maps extensions to languages', () => {
    expect(languageForPath('a/b.ts')).toBe('typescript');
    expect(languageForPath('a/b.TSX')).toBe('typescript');
    expect(languageForPath('a/b.mts')).toBe('typescript');
    expect(languageForPath('a/b.cts')).toBe('typescript');
    expect(languageForPath('a/b.py')).toBe('python');
    expect(languageForPath('a/b.pyi')).toBe('python');
  });
  it('returns null for unknown or extensionless paths', () => {
    expect(languageForPath('Makefile')).toBeNull();
    expect(languageForPath('a/b.md')).toBeNull();
    expect(languageForPath('dir.with.dot/file')).toBeNull();
  });
  it('normalizes separators and ./ prefixes', () => {
    expect(toPosixPath('a\\b\\c.ts')).toBe('a/b/c.ts');
    expect(toPosixPath('./src/x.ts')).toBe('src/x.ts');
    expect(toPosixPath('././x.ts')).toBe('x.ts');
  });
});

describe('dialectForPath', () => {
  it('maps TS, JS-family and Python extensions to a scan dialect', () => {
    expect(dialectForPath('a/b.ts')).toBe('ts');
    expect(dialectForPath('a/b.TSX')).toBe('ts');
    for (const ext of ['js', 'jsx', 'mjs', 'cjs', 'JS']) expect(dialectForPath(`a/b.${ext}`)).toBe('js');
    expect(dialectForPath('a/b.py')).toBe('python');
    expect(dialectForPath('a/b.md')).toBeNull();
    expect(dialectForPath('Makefile')).toBeNull();
  });
  it('leaves languageForPath (spec-lock / mutate) unchanged for JS files', () => {
    expect(languageForPath('a/b.js')).toBeNull();
  });
});

describe('at', () => {
  it('returns the element when present', () => {
    expect(at(['a', 'b'], 0)).toBe('a');
    expect(at([1], 0)).toBe(1);
  });
  it('throws on out-of-bounds instead of silently degrading', () => {
    expect(() => at([], 0)).toThrow('index out of bounds');
    expect(() => at(['x'], 5)).toThrow('index out of bounds');
  });
});
