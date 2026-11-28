/**
 * Loader bindings and import keywords: `require` re-bound to a require
 * factory, names that only appear in parameter defaults or annotations, and
 * a default import named `as`.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { checkBoundaries, extractImports } from '../../src/domain/boundary.js';
import type { BoundaryRule } from '../../src/domain/config.js';
import { paramBindings } from '../../src/domain/param-bindings.js';
import { toPosixPath } from '../../src/domain/types.js';

const RULE: BoundaryRule = { name: 'purity', from: ['src/domain/**'], forbidImports: ['src/infra/**', 'node:fs'] };
const boundary = (content: string, path = 'src/domain/x.ts') =>
  checkBoundaries([{ path: toPosixPath(path), content }], [RULE]).map((v) => [v.line, v.imported]);
const refs = (src: string) => extractImports(src, 'typescript').map((r) => [r.specifier, r.kind, r.line]);

describe('P20-3: `require` re-bound to a require factory', () => {
  const head = "const require = createRequire(new URL('../infra/loader.js', import.meta.url));";

  it('relative loads resolve against the factory base, not the caller', () => {
    expect(boundary(`${head}\nrequire('./db');`)).toEqual([[2, './db']]);
    expect(refs(`${head}\nrequire('./db');`)).toEqual([['./db', 'require', 2]]);
  });

  it('an unknown base makes a relative load unresolvable; packages stay checked', () => {
    const unknown = 'const require = createRequire(somePath);';
    expect(refs(`${unknown}\nrequire('../infra/db');\nrequire('node:fs');`)).toEqual([['node:fs', 'require', 3]]);
    expect(boundary(`${unknown}\nrequire('../infra/db');`)).toEqual([]);
  });

  it('outside the factory binding scope `require` is the plain CommonJS loader', () => {
    const src = ["function f() { const require = createRequire(somePath); require('./a'); }", "require('../infra/db');"];
    expect(boundary(src.join('\n'))).toEqual([[2, '../infra/db']]);
  });
});

describe('P20-4: only names a parameter list binds shadow a loader', () => {
  const head = 'const load = createRequire(import.meta.url);\n';
  const seen = (params: string) => refs(`${head}function f(${params}) { load('node:fs'); }`).length === 1;

  it.each([
    'fallback = load',
    'x: typeof load',
    'x: Map<string, typeof load> = new Map()',
    '{ load: other }',
    '{ a = load }',
    '[a = load]',
    'cb = (load) => load',
    'opts = { load }',
  ])('`%s` does not re-bind load', (params) => expect(seen(params)).toBe(true));

  it.each([
    'load',
    'load = x',
    'load?: T',
    '...load',
    'a, load',
    '{ load }',
    '{ load = 1 }',
    '{ a: load }',
    '{ a: { b: [load] } }',
    '{ ...load }',
    '[, load]',
    '[a, ...load]',
    'private readonly load: T',
    'x: Map<K, V>, load',
  ])('`%s` re-binds load', (params) => expect(seen(params)).toBe(false));

  it('paramBindings lists bound names only', () => {
    expect([...paramBindings('a, { b: c, d = e, ...f }, [g, , h = i], j: K<L, M> = n, ...o')]).toEqual([
      'a', 'c', 'd', 'f', 'g', 'h', 'j', 'o',
    ]);
    expect([...paramBindings('')]).toEqual([]);
    expect([...paramBindings('{ [k]: v, "q": w, 1: z }')]).toEqual(['v', 'w', 'z']);
  });

  it('PBT: a default value or annotation never binds, the parameter name always does', () => {
    const id = fc.constantFrom('a', 'b', '$c', 'd_1');
    fc.assert(
      fc.property(id, id, fc.constantFrom('=', ':'), (bound, other, sep) => {
        const names = paramBindings(`${bound} ${sep} ${other}`);
        expect(names.has(bound)).toBe(true);
        expect(names.has(other)).toBe(bound === other);
      }),
    );
  });
});

describe('P20-5: a default import named `as`', () => {
  it('after an export statement is still an import', () => {
    expect(refs("export const x = 1;\nimport as from 'pkg';")).toEqual([['pkg', 'import', 2]]);
    expect(refs("export { y } from 'a';\nimport as, { z } from 'b';")).toEqual([
      ['a', 'export', 1],
      ['b', 'import', 2],
    ]);
  });

  it('`as` used as an alias inside a list keeps its meaning', () => {
    expect(refs("import { export as x } from 'pkg';")).toEqual([['pkg', 'import', 1]]);
    expect(refs("export { a, import as from } from 'pkg';")).toEqual([['pkg', 'export', 1]]);
    expect(refs("export const a = 1;\nexport { x as import } from 'pkg';")).toEqual([['pkg', 'export', 2]]);
  });
});
