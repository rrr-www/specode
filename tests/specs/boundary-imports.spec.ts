/**
 * Boundary evasion specs: import spellings and resolutions that used to slip
 * past `checkBoundaries` (multi-line statements, template specifiers,
 * `node:` aliasing, TS-style `.js`/extensionless specifiers, Python forms).
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { checkBoundaries, extractImports, resolveImport } from '../../src/domain/boundary.js';
import type { BoundaryRule } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';

const RULE: BoundaryRule = {
  name: 'domain-purity',
  from: ['src/domain/**'],
  forbidImports: ['src/adapters/*.ts', 'node:fs', 'x'],
};

function scan(content: string, path = 'src/domain/x.ts', rules: readonly BoundaryRule[] = [RULE]) {
  return checkBoundaries([{ path: toPosixPath(path), content }], rules);
}

describe('TS: multi-line and re-export statements', () => {
  it('specifier on the line after `from`', () => {
    const v = scan("import a from\n  'node:fs';");
    expect(v).toHaveLength(1);
    expect(v[0]!.line).toBe(2);
  });
  it('multi-line named imports and re-exports', () => {
    expect(scan("import {\n  a,\n  b\n} from 'x';")).toHaveLength(1);
    expect(scan("export * from\n  'x';")).toHaveLength(1);
    expect(scan("export {\n  x\n} from 'x';")).toHaveLength(1);
  });
  it('classifies multi-line re-exports as export', () => {
    const refs = extractImports("export {\n  a,\n} from './y';\nimport {\n  b,\n} from './z';", 'typescript');
    expect(refs.map((r) => [r.specifier, r.kind, r.line])).toEqual([
      ['./y', 'export', 3],
      ['./z', 'import', 6],
    ]);
  });
  it('require and dynamic import with the specifier on the next line', () => {
    expect(scan("const f = require(\n  'node:fs');")).toHaveLength(1);
    expect(scan("const f = await import(\n  'node:fs');")).toHaveLength(1);
  });
  it('no-substitution template literals in import() and require()', () => {
    expect(scan('const f = await import(`node:fs`);')).toHaveLength(1);
    expect(scan('const f = require(`node:fs`);')).toHaveLength(1);
    expect(scan('const f = await import(`node:${m}`);')).toHaveLength(0);
  });
  it('a regex literal containing quotes does not hide a following import', () => {
    expect(scan("const r = /'/; import fs from 'node:fs';")).toHaveLength(1);
    expect(scan("const r = /[/*]/;\nimport fs from 'node:fs';")).toHaveLength(1);
  });
  it('still ignores imports in comments, strings and regex literals', () => {
    const src = [
      "// import fs from 'node:fs';",
      "const s = \"import fs from 'node:fs'\";",
      "const r = /import fs from 'node:fs'/;",
      "const t = `require('node:fs')`;",
    ].join('\n');
    expect(scan(src)).toEqual([]);
  });
});

describe('TS: node builtin aliasing', () => {
  it('forbidding node:fs also catches fs, fs/promises and node:fs/promises', () => {
    for (const spec of ['fs', 'fs/promises', 'node:fs/promises', 'node:fs']) {
      expect(scan(`import f from '${spec}';`), spec).toHaveLength(1);
    }
  });
  it('forbidding fs also catches node:fs', () => {
    const r: BoundaryRule = { name: 'r', from: ['src/**'], forbidImports: ['fs'] };
    expect(scan("import f from 'node:fs';", 'src/a.ts', [r])).toHaveLength(1);
  });
  it('forbidding fs/promises catches node:fs/promises but not fs', () => {
    const r: BoundaryRule = { name: 'r', from: ['src/**'], forbidImports: ['fs/promises'] };
    expect(scan("import f from 'node:fs/promises';", 'src/a.ts', [r])).toHaveLength(1);
    expect(scan("import f from 'fs';", 'src/a.ts', [r])).toHaveLength(0);
  });
  it('the node: prefix selector covers unprefixed builtins only', () => {
    const r: BoundaryRule = { name: 'r', from: ['src/**'], forbidImports: ['node:'] };
    expect(scan("import f from 'path';", 'src/a.ts', [r])).toHaveLength(1);
    expect(scan("import f from 'pathe';", 'src/a.ts', [r])).toHaveLength(0);
  });
  it('does not alias prefix-only builtins or unrelated packages', () => {
    const r: BoundaryRule = { name: 'r', from: ['src/**'], forbidImports: ['node:test'] };
    expect(scan("import t from 'test';", 'src/a.ts', [r])).toHaveLength(0);
    expect(scan("import t from 'node:test';", 'src/a.ts', [r])).toHaveLength(1);
  });
  it('builtin-rooted path entries still match local paths', () => {
    const r: BoundaryRule = { name: 'r', from: ['src/**'], forbidImports: ['util/helpers'] };
    expect(scan("import h from '../util/helpers';", 'src/a/b.ts', [r])).toHaveLength(0);
    expect(scan("import h from 'util/helpers';", 'src/a.ts', [r])).toHaveLength(1);
  });
});

describe('TS: specifier resolution against extension globs', () => {
  it('.js, extensionless and /index specifiers match a *.ts glob', () => {
    expect(scan("import { g } from '../adapters/git.js';")).toHaveLength(1);
    expect(scan("import { g } from '../adapters/git';")).toHaveLength(1);
    expect(scan("import { g } from '../adapters/git.ts';")).toHaveLength(1);
    expect(scan("import { g } from '../adapters';", 'src/domain/x.ts', [
      { name: 'r', from: ['src/domain/**'], forbidImports: ['src/adapters/index.ts'] },
    ])).toHaveLength(1);
  });
  it('maps .jsx/.mjs/.cjs onto their TS counterparts', () => {
    const r: BoundaryRule = { name: 'r', from: ['src/**'], forbidImports: ['src/infra/*.{tsx,mts,cts}'] };
    for (const ext of ['jsx', 'mjs', 'cjs']) {
      expect(scan(`import a from '../infra/a.${ext}';`, 'src/d/x.ts', [r]), ext).toHaveLength(1);
    }
  });
  it('does not over-match deeper paths or other files', () => {
    expect(scan("import { g } from '../adapters/deep/git.js';")).toHaveLength(0);
    expect(scan("import { g } from './git.js';")).toHaveLength(0);
    expect(scan("import { g } from '../adapters/data.json';")).toHaveLength(0);
  });
  it('keeps resolveImport.repoPath unresolved (raw relative path)', () => {
    expect(resolveImport(toPosixPath('src/domain/x.ts'), '../adapters/git.js', 'typescript').repoPath).toBe(
      'src/adapters/git.js',
    );
  });
  it('scans JS-family files too', () => {
    const r: BoundaryRule = { name: 'r', from: ['src/**'], forbidImports: ['node:fs'] };
    for (const ext of ['js', 'mjs', 'cjs', 'jsx']) {
      expect(scan("const fs = require('fs');", `src/a.${ext}`, [r]), ext).toHaveLength(1);
    }
  });
});

describe('Python: relative, inline and dynamic imports', () => {
  const PY: BoundaryRule = { name: 'py', from: ['app/domain/**'], forbidImports: ['app/adapters/**', 'os'] };
  const py = (content: string) => scan(content, 'app/domain/s.py', [PY]);
  it('from . import / from .. import a forbidden module', () => {
    expect(scan('from . import adapters', 'app/s.py', [{ ...PY, from: ['app/**'] }])).toHaveLength(1);
    expect(py('from .. import adapters')).toHaveLength(1);
    expect(py('from .. import (\n    models,\n    adapters as a,\n)')).toHaveLength(1);
    expect(py('from .. import models')).toHaveLength(0);
  });
  it('imports after a colon or semicolon', () => {
    expect(py('if True: import os')).toHaveLength(1);
    expect(py('x = 1; import os')).toHaveLength(1);
    expect(py('try: from os import path\nexcept ImportError: pass')).toHaveLength(1);
  });
  it('importlib.import_module and __import__ with literal names', () => {
    expect(py("m = importlib.import_module('os')")).toHaveLength(1);
    expect(py("m = import_module(\n    'os.path')")).toHaveLength(1);
    expect(py("m = __import__('os')")).toHaveLength(1);
    expect(py('m = __import__(name)')).toHaveLength(0);
  });
  it('raise/yield from are not imports', () => {
    expect(py('raise ValueError("x") from os_error\nyield from os')).toHaveLength(0);
  });
  it('matches *.py globs for dotted modules and packages', () => {
    const r: BoundaryRule = { name: 'r', from: ['app/domain/**'], forbidImports: ['app/infra/*.py'] };
    // `from app.infra import db` executes app/infra/__init__.py, which the glob covers.
    expect(scan('from app.infra import db', 'app/domain/s.py', [r])).toHaveLength(1);
    expect(scan('from app import infra_api', 'app/domain/s.py', [r])).toHaveLength(0);
    expect(scan('import app.infra.db', 'app/domain/s.py', [r])).toHaveLength(1);
    expect(scan('from ..infra.db import c', 'app/domain/s.py', [r])).toHaveLength(1);
  });
  it('records imported names only for dot-only relative imports', () => {
    expect(extractImports('from .. import a, b as c\nfrom x import y', 'python')).toEqual([
      { line: 1, specifier: '..', kind: 'python', names: ['a', 'b'] },
      { line: 2, specifier: 'x', kind: 'python' },
    ]);
  });
});

describe('error convention', () => {
  it('every boundary violation carries code, POSIX file, line, why and fix', () => {
    const v = checkBoundaries(
      [{ path: toPosixPath('src\\domain\\x.ts'), content: "import f from 'fs';" }],
      [RULE],
    );
    expect(v).toHaveLength(1);
    const one = v[0]!;
    expect(one.code).toBe('BOUNDARY_VIOLATION');
    expect(one.file).toBe('src/domain/x.ts');
    expect(one.line).toBe(1);
    expect(one.why).toContain('node:fs');
    expect(one.fix.length).toBeGreaterThan(10);
  });
});

describe('PBT: import line numbers', () => {
  it('reported lines point at the line holding the specifier', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('', 'const a = 1;', '// x', '/* y */'), { maxLength: 5 }), (pre) => {
        const src = [...pre, 'import f from', "  'node:fs';"].join('\n');
        const v = scan(src);
        return v.length === 1 && v[0]!.line === pre.length + 2;
      }),
    );
  });
});
