/**
 * Boundary / import-extraction regressions from the review of the hardening
 * stack: the lexical scope of a `createRequire` binding, loader arguments that
 * are not one lone literal, the resolution base a loader names, JSX mode for
 * `.tsx` / `.jsx`, and reserved words as imported names.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { checkBoundaries, extractImports, resolveImport } from '../../src/domain/boundary.js';
import type { BoundaryRule } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';

const RULE: BoundaryRule = {
  name: 'domain-purity',
  from: ['src/domain/**', 'app/domain/**', 'lib/**'],
  forbidImports: ['src/infra/**', 'app/adapters/**', 'node:fs'],
};

function scan(content: string, path = 'src/domain/x.ts') {
  return checkBoundaries([{ path: toPosixPath(path), content }], [RULE]).map((v) => [v.line, v.imported]);
}
const refs = (src: string, jsx = false) =>
  extractImports(src, 'typescript', { jsx }).map((r) => [r.specifier, r.kind, r.line]);
const pyRefs = (src: string) => extractImports(src, 'python').map((r) => [r.specifier, r.line]);

describe('createRequire: calls must refer to the same binding', () => {
  it('a name re-declared in another function or shadowed by a parameter is not the loader', () => {
    const src = [
      'const load = createRequire(import.meta.url);',
      "function f() { const load = (x) => x; load('a'); }",
      "function g(load) { load('b'); }",
      "const h = (load) => load('c');",
      "const k = load => load('d');",
      "function m(x, { load }) { return load('e'); }",
      "try { run(); } catch (load) { load('f'); }",
      "load('node:fs');",
      "function n() { return load('node:os'); }",
    ].join('\n');
    expect(refs(src)).toEqual([
      ['node:fs', 'require', 8],
      ['node:os', 'require', 9],
    ]);
  });

  it('a binding declared inside a block is not visible outside it', () => {
    const src = ['function f() {', '  const load = createRequire(import.meta.url);', "  load('node:fs');", '}', "load('node:os');"];
    expect(refs(src.join('\n'))).toEqual([['node:fs', 'require', 3]]);
  });

  it('a later unrelated function with the same name in a sibling scope is not the loader', () => {
    const src = [
      'function a() { const load = createRequire(import.meta.url); return load; }',
      "function b() { const load = (s) => s; return load('node:fs'); }",
    ].join('\n');
    expect(refs(src)).toEqual([]);
  });

  it('var / plain assignment keep the file-wide reading (conservative)', () => {
    expect(refs("let load;\nload = createRequire(import.meta.url);\nfunction f() { load('node:fs'); }")).toEqual([
      ['node:fs', 'require', 3],
    ]);
    expect(refs("if (x) { var load = createRequire(u); }\nload('node:fs');")).toEqual([['node:fs', 'require', 2]]);
  });

  it('PBT: a shadowing parameter hides the loader, any other parameter name does not', () => {
    const name = fc.constantFrom('load', 'req', '$r', 'r2');
    const other = fc.constantFrom('x', 'y', 'opts');
    fc.assert(
      fc.property(name, other, fc.boolean(), (n, o, arrow) => {
        const fn = (p: string) => (arrow ? `const f = (${p}) => { ${n}('node:fs'); };` : `function f(${p}) { ${n}('node:fs'); }`);
        const head = `const ${n} = createRequire(import.meta.url);\n`;
        expect(refs(head + fn(n))).toEqual([]);
        expect(refs(head + fn(o))).toEqual([['node:fs', 'require', 2]]);
      }),
    );
  });
});

describe('loaders: only a lone literal first argument is a module name', () => {
  it('a concatenated / computed first argument is unresolvable', () => {
    expect(pyRefs("importlib.import_module('app.adapters' + '_v2')")).toEqual([]);
    expect(pyRefs("__import__('app.adapters' + suffix)")).toEqual([]);
    expect(refs("require('a' + b);")).toEqual([]);
    expect(refs("import('../x/' + y);")).toEqual([]);
    expect(refs("createRequire(import.meta.url)('a' + b);")).toEqual([]);
    expect(refs("process.getBuiltinModule('node:' + name);")).toEqual([]);
  });

  it('a literal followed by `,` or `)` still counts', () => {
    expect(refs("import('./x.js', { with: { type: 'json' } });")).toEqual([['./x.js', 'dynamic', 1]]);
    expect(refs("require( 'a' );")).toEqual([['a', 'require', 1]]);
    expect(pyRefs("__import__('os', globals())")).toEqual([['os', 1]]);
    expect(pyRefs("import_module(\n  'os.path',\n)")).toEqual([['os.path', 2]]);
  });
});

describe('loaders: the resolution base the loader names', () => {
  it('Python import_module(rel, package) resolves against the given package', () => {
    expect(pyRefs("m = importlib.import_module('.adapters', 'app')")).toEqual([['app.adapters', 1]]);
    expect(pyRefs("m = import_module('..adapters', package='app.domain')")).toEqual([['app.adapters', 1]]);
    expect(scan("m = importlib.import_module('.adapters', 'app')", 'lib/x.py')).toEqual([[1, 'app.adapters']]);
  });

  it('Python: __package__ is the caller package; an unknown or missing package is unresolvable', () => {
    expect(scan("m = import_module('..adapters', __package__)", 'app/domain/x.py')).toEqual([[1, '..adapters']]);
    expect(pyRefs("m = import_module('.adapters', pkg)")).toEqual([]);
    expect(pyRefs("m = import_module('.adapters')")).toEqual([]);
    expect(pyRefs("m = import_module('...adapters', 'app')")).toEqual([]);
    expect(pyRefs("m = __import__('.adapters')")).toEqual([]);
  });

  it('Node createRequire(new URL(rel, import.meta.url)) resolves against that URL', () => {
    const src = "const load = createRequire(new URL('../infra/loader.js', import.meta.url));\nload('./db');";
    expect(scan(src, 'src/domain/x.ts')).toEqual([[2, './db']]);
    expect(scan(src.replace('../infra/loader.js', './loader.js'), 'src/domain/x.ts')).toEqual([]);
    expect(scan("createRequire(new URL('../infra/', import.meta.url))('./db');", 'src/domain/x.ts')).toEqual([[1, './db']]);
    expect(scan("const r = createRequire(import.meta.url);\nr('../infra/db');", 'src/domain/x.ts')).toEqual([[2, '../infra/db']]);
  });

  it('Node: every spelling of the base that is statically known', () => {
    expect(scan("createRequire(new URL('..', import.meta.url))('./infra/db');")).toEqual([[1, './infra/db']]);
    expect(scan("createRequire(new URL('', import.meta.url))('../infra/db');")).toEqual([[1, '../infra/db']]);
    expect(scan("createRequire(__filename)('../infra/db');")).toEqual([[1, '../infra/db']]);
    expect(scan("createRequire(import.meta.filename)('../infra/db');")).toEqual([[1, '../infra/db']]);
    expect(scan("createRequire(new URL('/abs/x.js', import.meta.url))('../infra/db');")).toEqual([]);
    expect(scan("createRequire(new URL('file:///x/y.js', import.meta.url))('../infra/db');")).toEqual([]);
  });

  it('Node: unclosed calls and bodies running to the end of the text do not throw', () => {
    expect(refs("createRequire(import.meta.url('node:fs');")).toEqual([]);
    expect(refs("const load = createRequire(import.meta.url);\nconst h = (load) => load('node:fs')")).toEqual([]);
    expect(refs("const load = createRequire(import.meta.url);\nfunction f(load) { load('node:fs');")).toEqual([]);
  });

  it('Node: an unknown base makes relative loads unresolvable, packages stay checked', () => {
    expect(refs("const load = createRequire(somePath);\nload('./db');\nload('node:fs');")).toEqual([['node:fs', 'require', 3]]);
    expect(scan("const load = createRequire(somePath);\nload('../infra/db');")).toEqual([]);
  });

  it('resolveImport honours an explicit base directory', () => {
    const r = resolveImport(toPosixPath('src/domain/x.ts'), './db', 'typescript', '../infra');
    expect(r.repoPath).toBe('src/infra/db');
    expect(resolveImport(toPosixPath('src/domain/x.ts'), './db', 'typescript').repoPath).toBe('src/domain/db');
  });
});

describe('JSX files are extracted in JSX mode', () => {
  const src = "const a = <a href=\"x\">http://x {import('../infra/x.js')}</a>;";
  it('`//` and quotes in JSX text do not hide an expression container', () => {
    expect(refs(src, true)).toEqual([['../infra/x.js', 'dynamic', 1]]);
    expect(refs("const a = <p>don't {require('node:fs')}</p>;", true)).toEqual([['node:fs', 'require', 1]]);
    expect(scan(src, 'src/domain/x.tsx')).toEqual([[1, '../infra/x.js']]);
    expect(scan(src, 'src/domain/x.jsx')).toEqual([[1, '../infra/x.js']]);
  });

  it('import-like text between tags is not an import', () => {
    expect(refs("const a = <p>use require('node:fs') here</p>;", true)).toEqual([]);
    expect(scan("const a = <p>import x from 'node:fs'</p>;", 'src/domain/x.tsx')).toEqual([]);
  });
});

describe('reserved words as imported names', () => {
  it('`import { export as x }` is an import, `export { x as import }` an export', () => {
    expect(refs("import { export as x } from 'pkg';")).toEqual([['pkg', 'import', 1]]);
    expect(refs("import { default as d, export as e, import as i } from 'pkg';")).toEqual([['pkg', 'import', 1]]);
    expect(refs("export { x as import } from 'pkg';")).toEqual([['pkg', 'export', 1]]);
    expect(refs("export {\n  import as y,\n} from 'pkg';")).toEqual([['pkg', 'export', 3]]);
  });
});
