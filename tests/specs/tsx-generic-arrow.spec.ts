/**
 * A generic arrow function in `.tsx` / `.jsx` (`<T = string>(v: T) => v`,
 * `<T,>`, `<const T>`) is code, not a JSX opening tag: the lines after it stay
 * visible to the boundary and mutation scans.
 */
import { describe, expect, it } from 'vitest';
import { checkBoundaries } from '../../src/domain/boundary.js';
import type { BoundaryRule } from '../../src/domain/config.js';
import { generateMutants } from '../../src/domain/mutation.js';
import { toPosixPath } from '../../src/domain/types.js';

const RULE: BoundaryRule = { name: 'purity', from: ['src/domain/**'], forbidImports: ['src/infra/**', 'node:fs'] };
const boundary = (content: string, path = 'src/domain/x.ts') =>
  checkBoundaries([{ path: toPosixPath(path), content }], [RULE]).map((v) => [v.line, v.imported]);
const mutants = (src: string, path: string) =>
  generateMutants(toPosixPath(path), src, new Set(src.split('\n').map((_, i) => i + 1)), 'typescript').map(
    (m) => `${m.original}→${m.replacement}`,
  );

describe('P20-1: a generic arrow function in .tsx is code, not a JSX tag', () => {
  const heads = [
    'const f = <T = string>(v: T) => v;',
    'const f = <T,>(v: T) => v;',
    'const f = <T extends object = {}>(v: T) => v;',
    'const f = <const T>(v: T) => v;',
    'const f = <const T extends readonly unknown[]>(v: T) => v;',
    'const f = <K, V = K>(k: K, v: V) => v;',
    'const f = async <T = unknown>(v: T) => v;',
  ];

  it.each(heads)('an import after `%s` is still seen by the boundary check', (head) => {
    for (const path of ['src/domain/x.tsx', 'src/domain/x.jsx']) {
      expect(boundary(`${head}\nconst fs = require('node:fs');`, path), path).toEqual([[2, 'node:fs']]);
    }
  });

  it.each(heads)('an operator after `%s` is still mutated', (head) => {
    expect(mutants(`${head}\nconst ok = a && b;`, 'src/view.tsx')).toContain('&&→||');
  });

  it('real elements, including attributes spaced around `=`, stay JSX', () => {
    expect(boundary("const a = <p title = \"t\">require('node:fs')</p>;", 'src/domain/x.tsx')).toEqual([]);
    expect(boundary("const a = <Item key={1}>require('node:fs')</Item>;", 'src/domain/x.tsx')).toEqual([]);
    expect(boundary("const a = <T>require('node:fs')</T>;", 'src/domain/x.tsx')).toEqual([]);
    expect(mutants('const el = <p>Tom && Jerry</p>;', 'src/view.tsx')).toEqual([]);
  });
});
