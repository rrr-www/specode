/**
 * Boundary specs for imports that name a repo file without a relative prefix
 * (`baseUrl`-style `src/adapters/git`) and for runtime module loaders that are
 * not `import` / `require(` (`process.getBuiltinModule`, `module.require`,
 * `createRequire(…)(…)`).
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { checkBoundaries, extractImports, resolveImport } from '../../src/domain/boundary.js';
import type { BoundaryRule } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';

const RULE: BoundaryRule = {
  name: 'domain-purity',
  from: ['src/domain/**'],
  forbidImports: ['src/adapters/**', 'node:fs', 'zod', '@scope/pkg'],
};

function scan(content: string, path = 'src/domain/x.ts', rules: readonly BoundaryRule[] = [RULE]) {
  return checkBoundaries([{ path: toPosixPath(path), content }], rules);
}

describe('TS: root-relative (baseUrl-style) specifiers', () => {
  it('flags a bare specifier that names a forbidden repo path', () => {
    const v = scan("import x from 'src/adapters/git';");
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ code: 'BOUNDARY_VIOLATION', file: 'src/domain/x.ts', line: 1, imported: 'src/adapters/git' });
  });

  it('covers every import form', () => {
    expect(scan("export * from 'src/adapters/git';")).toHaveLength(1);
    expect(scan("const g = require('src/adapters/git');")).toHaveLength(1);
    expect(scan("const g = await import('src/adapters/git');")).toHaveLength(1);
    expect(scan("import type { G } from 'src/adapters/git';")).toHaveLength(1);
  });

  it('applies the relative-import candidate rules (extension, .js → .ts, /index)', () => {
    const r: BoundaryRule = { name: 'r', from: ['src/domain/**'], forbidImports: ['src/adapters/*.ts'] };
    expect(scan("import x from 'src/adapters/git';", 'src/domain/x.ts', [r])).toHaveLength(1);
    expect(scan("import x from 'src/adapters/git.js';", 'src/domain/x.ts', [r])).toHaveLength(1);
    const idx: BoundaryRule = { name: 'r', from: ['src/domain/**'], forbidImports: ['src/adapters/index.ts'] };
    expect(scan("import x from 'src/adapters';", 'src/domain/x.ts', [idx])).toHaveLength(1);
    const dir: BoundaryRule = { name: 'r', from: ['src/domain/**'], forbidImports: ['src/adapters/**'] };
    expect(scan("import x from 'src/adapters';", 'src/domain/x.ts', [dir])).toHaveLength(1);
  });

  it('normalizes dot segments in a bare path', () => {
    expect(scan("import x from 'src/domain/../adapters/git';")).toHaveLength(1);
    expect(scan("import x from 'src//adapters/git';")).toHaveLength(1);
  });

  it('bare specifiers outside the forbidden globs are not violations', () => {
    expect(scan("import x from 'src/domain/types';")).toEqual([]);
    expect(scan("import x from 'src/util/text';")).toEqual([]);
    expect(scan("import x from 'lodash/fp';")).toEqual([]);
    expect(scan("import x from 'srcx/adapters/git';")).toEqual([]);
    expect(scan("import x from 'pkg/src/adapters/git';")).toEqual([]);
  });

  it('does not guess a target for alias, subpath-import, URL or absolute specifiers', () => {
    for (const spec of ['@/adapters/git', '~/adapters/git', '#src/adapters/git', '/src/adapters/git', 'npm:src/adapters/git', 'https://x.test/src/adapters/git']) {
      expect(scan(`import x from '${spec}';`), spec).toEqual([]);
    }
  });

  it('package-name selectors keep working as before', () => {
    expect(scan("import { z } from 'zod';")).toHaveLength(1);
    expect(scan("import { z } from 'zod/v4';")).toHaveLength(1);
    expect(scan("import p from '@scope/pkg/sub';")).toHaveLength(1);
    expect(scan("import f from 'fs';")).toHaveLength(1);
    expect(scan("import f from 'node:fs/promises';")).toHaveLength(1);
    expect(scan("import z from 'zod-extra';")).toEqual([]);
    expect(scan("import p from '@scope/other';")).toEqual([]);
  });

  it('a package-name selector never matches a repo directory of the same name', () => {
    const r: BoundaryRule = { name: 'r', from: ['src/**'], forbidImports: ['adapters'] };
    expect(scan("import x from 'src/adapters/git';", 'src/a.ts', [r])).toEqual([]);
    expect(scan("import x from 'adapters/git';", 'src/a.ts', [r])).toHaveLength(1);
  });

  it('keeps resolveImport output for bare specifiers (package, no repoPath)', () => {
    const r = resolveImport(toPosixPath('src/domain/x.ts'), 'src/adapters/git', 'typescript');
    expect(r).toEqual({ specifier: 'src/adapters/git', repoPath: null, packageName: 'src' });
  });

  it('PBT: a bare specifier is flagged exactly when its relative spelling is', () => {
    const dirArb = fc.constantFrom('src/adapters', 'src/domain', 'src/cli', 'lib', 'src/adapters/deep');
    const fileArb = fc.constantFrom('git', 'git.js', 'git.ts', 'index', 'x.json');
    const forbidArb = fc.constantFrom('src/adapters/**', 'src/adapters/*.ts', 'src/cli/**', 'lib/*.ts', '**/deep/**');
    fc.assert(
      fc.property(dirArb, fileArb, forbidArb, (dir, file, forbid) => {
        const rule: BoundaryRule = { name: 'r', from: ['**'], forbidImports: [forbid] };
        const bare = scan(`import x from '${dir}/${file}';`, 'main.ts', [rule]).length;
        const relative = scan(`import x from './${dir}/${file}';`, 'main.ts', [rule]).length;
        expect(bare).toBe(relative);
      }),
    );
  });
});

describe('TS: runtime module loaders', () => {
  const refs = (src: string) => extractImports(src, 'typescript').map((r) => [r.specifier, r.kind, r.line]);

  it('extracts process.getBuiltinModule', () => {
    expect(refs("const fs = process.getBuiltinModule('node:fs');")).toEqual([['node:fs', 'require', 1]]);
    expect(refs('const fs = globalThis.process.getBuiltinModule("fs");')).toEqual([['fs', 'require', 1]]);
    expect(refs("const fs = process?.getBuiltinModule?.(\n  'node:fs');")).toEqual([['node:fs', 'require', 2]]);
    expect(refs('const { getBuiltinModule } = process;\nconst fs = getBuiltinModule(`node:fs`);')).toEqual([
      ['node:fs', 'require', 2],
    ]);
  });

  it('extracts module.require and require.main.require', () => {
    expect(refs("const fs = module.require('node:fs');")).toEqual([['node:fs', 'require', 1]]);
    expect(refs("const fs = module\n  .require('node:fs');")).toEqual([['node:fs', 'require', 2]]);
    expect(refs("const fs = module?.require('node:fs');")).toEqual([['node:fs', 'require', 1]]);
    expect(refs("const fs = require.main.require('node:fs');")).toEqual([['node:fs', 'require', 1]]);
  });

  it('extracts createRequire(…)(…) called directly', () => {
    expect(refs("const fs = createRequire(import.meta.url)('node:fs');")).toEqual([['node:fs', 'require', 1]]);
    expect(refs("const fs = createRequire(new URL('.', import.meta.url))(\n  'node:fs');")).toEqual([
      ['node:fs', 'require', 2],
    ]);
    expect(refs("const fs = module.createRequire(f(a, g(b)))('node:fs');")).toEqual([['node:fs', 'require', 1]]);
  });

  it('extracts calls through a name bound to createRequire(…)', () => {
    const src = [
      "import { createRequire } from 'node:module';",
      'const load = createRequire(import.meta.url);',
      "const fs = load('node:fs');",
      "const other = unrelated('node:os');",
    ].join('\n');
    expect(refs(src)).toEqual([
      ['node:module', 'import', 1],
      ['node:fs', 'require', 3],
    ]);
    expect(refs("let $req = createRequire(import.meta.url);\n$req('node:fs');")).toEqual([['node:fs', 'require', 2]]);
  });

  it('only string-literal arguments count', () => {
    expect(refs('process.getBuiltinModule(name);')).toEqual([]);
    expect(refs('process.getBuiltinModule(`node:${name}`);')).toEqual([]);
    expect(refs("module.require(prefix + 'fs');")).toEqual([]);
    expect(refs('createRequire(import.meta.url)(name);')).toEqual([]);
    expect(refs("process.getBuiltinModule('');")).toEqual([]);
  });

  it('ignores the same text in comments, strings, templates and regex literals', () => {
    const src = [
      "// process.getBuiltinModule('node:fs')",
      "/* module.require('node:fs') */",
      "const s = \"process.getBuiltinModule('node:fs')\";",
      "const t = `createRequire(import.meta.url)('node:fs')`;",
      "const r = /module.require('node:fs')/;",
    ].join('\n');
    expect(refs(src)).toEqual([]);
  });

  it('does not treat look-alike identifiers as loaders', () => {
    expect(refs("const a = myGetBuiltinModule('node:fs');")).toEqual([]);
    expect(refs("const a = getBuiltinModules('node:fs');")).toEqual([]);
    expect(refs("const a = xcreateRequire(u)('node:fs');")).toEqual([]);
    expect(refs("const a = createRequire(u); b('node:fs');")).toEqual([]);
  });

  it('boundary rules see the loaded module', () => {
    for (const src of [
      "const fs = process.getBuiltinModule('node:fs');",
      "const fs = process.getBuiltinModule('fs');",
      "const fs = module.require('node:fs');",
      "const fs = createRequire(import.meta.url)('fs/promises');",
      "const load = createRequire(import.meta.url);\nconst g = load('src/adapters/git');",
    ]) {
      expect(scan(src), src).toHaveLength(1);
    }
    expect(scan("const os = process.getBuiltinModule('node:os');")).toEqual([]);
  });

  it('reports each load once, in source order', () => {
    const src = "const a = require('a');\nconst b = module.require('b');\nconst c = process.getBuiltinModule('c');";
    expect(refs(src)).toEqual([
      ['a', 'require', 1],
      ['b', 'require', 2],
      ['c', 'require', 3],
    ]);
  });
});
