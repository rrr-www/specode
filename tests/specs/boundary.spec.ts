import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkBoundaries,
  extractImports,
  matchesBoundaryFrom,
  resolveImport,
} from '../../src/domain/boundary.js';
import type { BoundaryViolation } from '../../src/domain/boundary.js';
import { parseConfig } from '../../src/domain/config.js';
import type { BoundaryRule } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';
import { runPipeline } from '../../src/cli/pipeline.js';
import { rmDirRetry } from './rm-retry.js';

const RULE = {
  name: 'domain-purity',
  from: ['src/domain/**'],
  forbidImports: ['src/adapters/**', 'src/infra/**', 'node:fs', 'prisma'],
  adr: 'docs/adr/001-clean-arch.md',
};

function scan(content: string, path = 'src/domain/x.ts', rules: readonly BoundaryRule[] = [RULE]) {
  return checkBoundaries([{ path: toPosixPath(path), content }], rules);
}

function firstViolation(vs: readonly BoundaryViolation[]): BoundaryViolation {
  expect(vs).toHaveLength(1);
  return vs[0]!;
}

// ---------- extractImports: TypeScript ----------

describe('extractImports: typescript', () => {
  it('extracts static import specifier and line', () => {
    const refs = extractImports("import { a } from '../x';\nimport b from 'pkg';", 'typescript');
    expect(refs.map((r) => [r.specifier, r.line, r.kind])).toEqual([
      ['../x', 1, 'import'],
      ['pkg', 2, 'import'],
    ]);
  });

  it('extracts side-effect imports', () => {
    const refs = extractImports("import 'reflect-metadata';", 'typescript');
    expect(refs).toEqual([{ line: 1, specifier: 'reflect-metadata', kind: 'import' }]);
  });

  it('extracts export-from', () => {
    const refs = extractImports("export { a } from './y';\nexport * from './z';", 'typescript');
    expect(refs.map((r) => [r.specifier, r.kind])).toEqual([
      ['./y', 'export'],
      ['./z', 'export'],
    ]);
  });

  it('extracts dynamic import() and require()', () => {
    const refs = extractImports(
      "const a = await import('./dyn');\nconst b = require('./req');",
      'typescript',
    );
    expect(refs.map((r) => [r.specifier, r.kind])).toEqual([
      ['./dyn', 'dynamic'],
      ['./req', 'require'],
    ]);
  });

  it('handles multi-line imports (specifier reported at the `from` line)', () => {
    const refs = extractImports("import {\n  a,\n  b,\n} from '../multi';", 'typescript');
    expect(refs).toEqual([{ line: 4, specifier: '../multi', kind: 'import' }]);
  });

  it('ignores imports inside comments and string literals', () => {
    const src = [
      "// import { x } from '../a';",
      "/* import { y } from '../b'; */",
      '/**',
      " * import { z } from '../c';",
      ' */',
      'const s = "import { w } from \'../d\'";',
      'const t = `import { v } from \'../e\'`;',
      'const u = "require(\'../f\')";',
    ].join('\n');
    expect(extractImports(src, 'typescript')).toEqual([]);
  });

  it('does not treat Array.from / obj.from as imports', () => {
    const refs = extractImports("const a = Array.from('x');\nconst b = obj.from('y');", 'typescript');
    expect(refs).toEqual([]);
  });

  it('extracts no-substitution template-literal specifiers', () => {
    const refs = extractImports('const m = await import(`./dyn`);', 'typescript');
    expect(refs).toEqual([{ line: 1, specifier: './dyn', kind: 'dynamic' }]);
  });

  it('skips template-literal specifiers with substitutions', () => {
    const refs = extractImports('const m = await import(`./${name}`);', 'typescript');
    expect(refs).toEqual([]);
  });
});

// ---------- extractImports: Python ----------

describe('extractImports: python', () => {
  it('extracts plain and dotted imports', () => {
    const refs = extractImports('import os\nimport a.b.c', 'python');
    expect(refs.map((r) => [r.specifier, r.line])).toEqual([
      ['os', 1],
      ['a.b.c', 2],
    ]);
  });

  it('extracts comma-separated modules and aliases', () => {
    const refs = extractImports('import os, sys\nimport numpy as np', 'python');
    expect(refs.map((r) => r.specifier)).toEqual(['os', 'sys', 'numpy']);
  });

  it('extracts from-imports including relative dots', () => {
    const refs = extractImports(
      'from x.y import z\nfrom . import w\nfrom ..pkg import v\nfrom .mod import u',
      'python',
    );
    expect(refs.map((r) => r.specifier)).toEqual(['x.y', '.', '..pkg', '.mod']);
  });

  it('reports the `from` line for parenthesized imports', () => {
    const refs = extractImports('from pkg.mod import (\n  a,\n  b,\n)', 'python');
    expect(refs).toEqual([{ line: 1, specifier: 'pkg.mod', kind: 'python' }]);
  });

  it('ignores imports inside comments and docstrings', () => {
    const src = [
      '# import os',
      '"""',
      'import sys',
      'from a.b import c',
      '"""',
      "s = 'import json'",
      "t = 'from x import y'",
    ].join('\n');
    expect(extractImports(src, 'python')).toEqual([]);
  });
});

// ---------- resolveImport ----------

describe('resolveImport', () => {
  it('resolves TS relative specifiers against the importer directory', () => {
    const r = resolveImport(toPosixPath('src/domain/x.ts'), '../adapters/git', 'typescript');
    expect(r.repoPath).toBe('src/adapters/git');
    expect(r.packageName).toBeNull();
  });

  it('resolves ./ and nested ../ chains', () => {
    expect(resolveImport(toPosixPath('src/a/b/c.ts'), './x', 'typescript').repoPath).toBe('src/a/b/x');
    expect(resolveImport(toPosixPath('src/a/b/c.ts'), '../../y', 'typescript').repoPath).toBe('src/y');
  });

  it('treats bare specifiers as packages (scope-aware)', () => {
    expect(resolveImport(toPosixPath('a.ts'), 'lodash/fp', 'typescript').packageName).toBe('lodash');
    expect(resolveImport(toPosixPath('a.ts'), '@scope/pkg/sub', 'typescript').packageName).toBe('@scope/pkg');
    expect(resolveImport(toPosixPath('a.ts'), 'node:fs', 'typescript').packageName).toBe('node:fs');
    expect(resolveImport(toPosixPath('a.ts'), 'node:fs', 'typescript').repoPath).toBeNull();
  });

  it('resolves python relative imports by dot level', () => {
    const f = toPosixPath('src/a/b/c.py');
    expect(resolveImport(f, '.mod', 'python').repoPath).toBe('src/a/b/mod');
    expect(resolveImport(f, '..pkg', 'python').repoPath).toBe('src/a/pkg');
    expect(resolveImport(f, '...top', 'python').repoPath).toBe('src/top');
    expect(resolveImport(f, '.', 'python').repoPath).toBe('src/a/b');
  });

  it('treats absolute python modules as repo guess + package', () => {
    const r = resolveImport(toPosixPath('x/y.py'), 'app.domain.mod', 'python');
    expect(r.repoPath).toBe('app/domain/mod');
    expect(r.packageName).toBe('app');
  });
});

// ---------- checkBoundaries ----------

describe('checkBoundaries', () => {
  it('flags a forbidden relative import as BOUNDARY_VIOLATION', () => {
    const v = firstViolation(scan("import { db } from '../adapters/git';"));
    expect(v.code).toBe('BOUNDARY_VIOLATION');
    expect(v.rule).toBe('domain-purity');
    expect(v.file).toBe('src/domain/x.ts');
    expect(v.line).toBe(1);
    expect(v.imported).toBe('../adapters/git');
    expect(v.adrRef).toBe('docs/adr/001-clean-arch.md');
    expect(v.why).toContain('domain-purity');
    expect(v.fix.length).toBeGreaterThan(0);
  });

  it('flags forbidden packages and node builtins', () => {
    expect(scan("import fs from 'node:fs';")).toHaveLength(1);
    expect(scan("import { c } from 'prisma';")).toHaveLength(1);
    expect(scan("import { c } from 'prisma/client/sub';")).toHaveLength(1);
    expect(scan("import { r } from 'node:fs/promises';")).toHaveLength(1);
  });

  it('skips files not matched by any rule `from` glob', () => {
    const vs = scan("import { db } from '../adapters/git';", 'src/cli/x.ts');
    expect(vs).toEqual([]);
  });

  it('allows imports outside forbidImports', () => {
    expect(scan("import { u } from './util';\nimport yaml from 'yaml';")).toEqual([]);
  });

  it('flags forbidden python imports (from, relative, package)', () => {
    const rule = {
      name: 'py-purity',
      from: ['app/domain/**'],
      forbidImports: ['app/infra/**', 'sqlalchemy'],
    };
    const files = [
      { path: toPosixPath('app/domain/s.py'), content: 'from app.infra.db import c' },
      { path: toPosixPath('app/domain/s.py'), content: 'from ..infra.db import c' },
      { path: toPosixPath('app/domain/s.py'), content: 'import sqlalchemy' },
    ];
    for (const f of files) {
      expect(checkBoundaries([f], [rule])).toHaveLength(1);
    }
  });

  it('does not flag absolute-path imports as repo paths', () => {
    expect(scan("import react from 'react';")).toEqual([]);
  });

  it('applies each matching rule independently', () => {
    const rules = [
      RULE,
      { name: 'no-adapters', from: ['src/**'], forbidImports: ['src/adapters/**'] },
    ];
    const vs = checkBoundaries(
      [{ path: toPosixPath('src/domain/x.ts'), content: "import { g } from '../adapters/git';" }],
      rules,
    );
    expect(vs).toHaveLength(2);
    expect(vs.map((v) => v.rule).sort()).toEqual(['domain-purity', 'no-adapters']);
  });

  it('produces violations sorted by file then line', () => {
    const files = [
      { path: toPosixPath('src/domain/b.ts'), content: "import { a } from '../adapters/x';\nimport { b } from '../adapters/y';" },
      { path: toPosixPath('src/domain/a.ts'), content: "import { c } from '../adapters/z';" },
    ];
    const vs = checkBoundaries(files, [RULE]);
    expect(vs.map((v) => `${v.file}:${v.line}`)).toEqual([
      'src/domain/a.ts:1',
      'src/domain/b.ts:1',
      'src/domain/b.ts:2',
    ]);
  });
});

describe('matchesBoundaryFrom', () => {
  it('matches files under rule.from globs', () => {
    expect(matchesBoundaryFrom(toPosixPath('src/domain/x.ts'), [RULE])).toBe(true);
    expect(matchesBoundaryFrom(toPosixPath('src/cli/x.ts'), [RULE])).toBe(false);
  });
});

// ---------- edge cases (coverage) ----------

describe('edge cases', () => {
  it('skips unterminated and empty specifiers', () => {
    expect(extractImports("import { a } from 'x", 'typescript')).toEqual([]);
    expect(extractImports("import a from '';", 'typescript')).toEqual([]);
  });

  it('handles python import lists with empty segments', () => {
    const refs = extractImports('import os,\nimport a,', 'python');
    expect(refs.map((r) => r.specifier)).toEqual(['os', 'a']);
  });

  it('resolves relative specifiers at repo root and clamps .. at root', () => {
    expect(resolveImport(toPosixPath('f.ts'), './x', 'typescript').repoPath).toBe('x');
    expect(resolveImport(toPosixPath('a/f.ts'), '../../x', 'typescript').repoPath).toBe('x');
    expect(resolveImport(toPosixPath('a/b/f.ts'), './m//n', 'typescript').repoPath).toBe('a/b/m/n');
  });

  it('extracts package roots for scoped and node: specifiers', () => {
    expect(resolveImport(toPosixPath('f.ts'), '@scope', 'typescript').packageName).toBe('@scope');
    expect(resolveImport(toPosixPath('f.ts'), 'node:fs/promises', 'typescript').packageName).toBe('node:fs');
    expect(resolveImport(toPosixPath('f.ts'), 'node:', 'typescript').packageName).toBe('node:');
  });

  it('matches `a/**` against `a` itself', () => {
    const vs = checkBoundaries(
      [{ path: toPosixPath('src/domain/x.ts'), content: "import { a } from '../adapters';" }],
      [RULE],
    );
    expect(vs).toHaveLength(1);
  });

  it('matches forbid entries by exact specifier and prefix', () => {
    const r = { name: 'pkg', from: ['src/**'], forbidImports: ['lodash', 'node:'] };
    expect(scan("import _ from 'lodash';", 'src/x.ts', [r])).toHaveLength(1);
    expect(scan("import fs from 'node:fs';", 'src/x.ts', [r])).toHaveLength(1);
    expect(scan("import _ from 'lodash-es';", 'src/x.ts', [r])).toEqual([]);
  });

  it('treats glob-like forbid entries as path patterns', () => {
    const r = { name: 'g', from: ['src/**'], forbidImports: ['src/infra/*'] };
    expect(scan("import { x } from '../infra/db';", 'src/domain/f.ts', [r])).toHaveLength(1);
    expect(scan("import { x } from '../infra/deep/db';", 'src/domain/f.ts', [r])).toEqual([]);
  });

  it('skips non-source files', () => {
    const vs = checkBoundaries(
      [{ path: toPosixPath('src/domain/x.json'), content: '{"a":1}' }],
      [RULE],
    );
    expect(vs).toEqual([]);
  });

  it('scopes python relative resolution across dot levels', () => {
    const f = toPosixPath('a/f.py');
    expect(resolveImport(f, '..x', 'python').repoPath).toBe('x');
    expect(resolveImport(f, '....deep.m', 'python').repoPath).toBe('deep/m');
  });
});

// ---------- config ----------

describe('config: boundaries', () => {
  it('defaults to empty when omitted (backwards compatible)', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(res.ok && res.value.boundaries).toEqual([]);
  });

  it('parses and normalizes boundary rules', () => {
    const yaml = [
      'version: 1',
      'specPaths: ["tests/**"]',
      'boundaries:',
      '  - name: domain-purity',
      '    from: ["./src/domain/**"]',
      '    forbidImports: ["src/adapters/**", "node:fs"]',
      '    adr: docs/adr/001.md',
    ].join('\n');
    const res = parseConfig(yaml);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.boundaries[0]!.name).toBe('domain-purity');
      expect(res.value.boundaries[0]!.from).toEqual(['src/domain/**']);
      expect(res.value.boundaries[0]!.adr).toBe('docs/adr/001.md');
    }
  });

  it('rejects boundary rules missing required keys', () => {
    const yaml = [
      'version: 1',
      'specPaths: ["tests/**"]',
      'boundaries:',
      '  - name: broken',
      '    from: []',
    ].join('\n');
    const res = parseConfig(yaml);
    expect(res.ok).toBe(false);
  });

  it('rejects unknown keys inside boundary rules', () => {
    const yaml = [
      'version: 1',
      'specPaths: ["tests/**"]',
      'boundaries:',
      '  - name: x',
      '    from: ["src/**"]',
      '    forbidImports: ["a"]',
      '    bogus: 1',
    ].join('\n');
    const res = parseConfig(yaml);
    expect(res.ok).toBe(false);
  });
});

// ---------- fixtures (20 cases) ----------

const FIXTURE_RULE = {
  name: 'fixture-boundary',
  from: ['tests/fixtures/boundary/**'],
  forbidImports: ['tests/fixtures/forbidden/**', 'node:fs', '@evil/pkg', 'forbidden'],
};

const EXPECTED: Record<string, number> = {
  'ts-01-clean.ts': 0,
  'ts-02-deep-relative.ts': 1,
  'ts-03-node-builtin.ts': 1,
  'ts-04-dynamic.ts': 1,
  'ts-05-require.ts': 1,
  'ts-06-export-from.ts': 1,
  'ts-07-comment.ts': 0,
  'ts-08-string.ts': 0,
  'ts-09-scoped.ts': 1,
  'ts-10-multiline.ts': 1,
  'ts-11-second-line.ts': 1,
  'ts-12-node-sub.ts': 1,
  'ts-13-empty.ts': 0,
  'py-01-clean.py': 0,
  'py-02-from.py': 1,
  'py-03-relative.py': 1,
  'py-04-relative-ok.py': 0,
  'py-05-comment.py': 0,
  'py-06-multi.py': 1,
  'py-07-alias.py': 1,
  'py-08-parenthesized.py': 1,
};

describe('fixtures: tests/fixtures/boundary', () => {
  const dir = join(import.meta.dirname, '..', 'fixtures', 'boundary');
  const files = readdirSync(dir).sort();
  it('contains the documented fixture set', () => {
    expect(files.length).toBeGreaterThanOrEqual(20);
  });
  for (const name of files) {
    const expected = EXPECTED[name];
    if (expected === undefined) continue;
    it(`${name} → ${expected} violation(s)`, () => {
      const content = readFileSync(join(dir, name), 'utf8');
      const vs = checkBoundaries(
        [{ path: toPosixPath(`tests/fixtures/boundary/${name}`), content }],
        [FIXTURE_RULE],
      );
      expect(vs).toHaveLength(expected);
      for (const v of vs) expect(v.code).toBe('BOUNDARY_VIOLATION');
    });
  }
});

// ---------- pipeline integration ----------

describe('pipeline integration', () => {
  let repo: string;
  const git = (args: readonly string[]) =>
    execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'specode-boundary-'));
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(repo, 'src', 'domain'), { recursive: true });
    mkdirSync(join(repo, 'src', 'adapters'), { recursive: true });
    writeFileSync(
      join(repo, 'specode.yaml'),
      [
        'version: 1',
        'specPaths: ["tests/**"]',
        'boundaries:',
        '  - name: domain-purity',
        '    from: ["src/domain/**"]',
        '    forbidImports: ["src/adapters/**", "node:fs"]',
        '',
      ].join('\n'),
    );
    writeFileSync(join(repo, 'src', 'domain', 'clean.ts'), "import { u } from './util';\nexport const v = u;\n");
    writeFileSync(join(repo, 'src', 'domain', 'util.ts'), 'export const u = 1;\n');
    writeFileSync(join(repo, 'src', 'adapters', 'git.ts'), 'export const g = 1;\n');
    writeFileSync(
      join(repo, 'src', 'domain', 'stale.ts'),
      "import { g } from '../adapters/git';\nexport const v = g;\n",
    );
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    // Stale violation stays committed; new violation is uncommitted.
    writeFileSync(
      join(repo, 'src', 'domain', 'fresh.ts'),
      "import fs from 'node:fs';\nexport const v = fs;\n",
    );
    git(['add', '-A']);
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('flags boundary violations on changed governed files only', async () => {
    const p = await runPipeline({ cwd: repo });
    expect(p.boundaryViolations.length).toBe(1);
    expect(p.boundaryViolations[0]!.file).toBe('src/domain/fresh.ts');
    expect(p.violations.some((v) => v.code === 'BOUNDARY_VIOLATION')).toBe(true);
  });

  it('scans every governed file with boundaryAll (--all)', async () => {
    const p = await runPipeline({ cwd: repo, boundaryAll: true });
    const files = p.boundaryViolations.map((v) => v.file as string).sort();
    expect(files).toEqual(['src/domain/fresh.ts', 'src/domain/stale.ts']);
  });
});

describe('pipeline integration: untracked source file carrying NUL bytes', () => {
  // The check path reads untracked file bytes only for consumers (escape
  // dialects, spec files); a NUL in the prefix used to mark the file binary,
  // hiding it from the boundary scan even though boundary rules apply to
  // every governed path regardless of escape-hatch language config.
  let dir: string;
  const git = (args: readonly string[]) =>
    execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' });

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'specode-boundary-nul-'));
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'specode.yaml'),
      [
        'version: 1',
        'specPaths: ["tests/**"]',
        'escapeHatches:',
        '  languages: [python]',
        'boundaries:',
        '  - name: no-fs-in-src',
        '    from: ["src/**"]',
        '    forbidImports: ["node:fs"]',
        '',
      ].join('\n'),
    );
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    // A real NUL inside a string literal; never staged, so it travels the
    // prefix-sniff path that must not mark a dialect file binary.
    writeFileSync(join(dir, 'src', 'new.mjs'), "import fs from 'node:fs';\nconst s = '\0';\nexport { fs, s };\n");
  });

  afterAll(() => {
    void rmDirRetry(dir);
  });

  it('is still boundary-scanned even though no escape dialect wants its bytes', async () => {
    const p = await runPipeline({ cwd: dir, includeCardData: false });
    expect(p.boundaryViolations.map((v) => v.file as string)).toEqual(['src/new.mjs']);
  });
});

// ---------- PBT ----------

describe('PBT: determinism and robustness', () => {
  it('PBT: extractImports never throws on arbitrary text', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        extractImports(s, 'typescript');
        extractImports(s, 'python');
        return true;
      }),
    );
  });

  it('PBT: violation ordering is input-order independent', () => {
    const arb = fc.array(
      fc.constantFrom(
        "import { a } from '../adapters/x';",
        "import { b } from './ok';",
        "import fs from 'node:fs';",
        'const c = 1;',
      ),
      { minLength: 1, maxLength: 6 },
    );
    fc.assert(
      fc.property(arb, fc.nat(), (lines, rot) => {
        const rotated =
          lines.length === 0 ? lines : [...lines.slice(rot % lines.length), ...lines.slice(0, rot % lines.length)];
        const key = (v: readonly BoundaryViolation[]) =>
          v.map((x) => `${x.imported}`).sort().join(';');
        return key(scan(lines.join('\n'))) === key(scan(rotated.join('\n')));
      }),
    );
  });

  it('PBT: relative resolution never emits .. or \\ segments', () => {
    const arb = fc.tuple(
      fc.array(fc.constantFrom('src', 'app', 'domain', 'x'), { minLength: 1, maxLength: 4 }),
      fc.array(fc.constantFrom('.', '..', 'mod', 'pkg'), { minLength: 1, maxLength: 4 }),
    );
    fc.assert(
      fc.property(arb, ([dirs, segs]) => {
        const file = toPosixPath(`${(dirs as string[]).join('/')}/f.ts`);
        const spec = (segs as string[]).join('/');
        const r = resolveImport(file, `./${spec}`, 'typescript');
        return r.repoPath === null || (!r.repoPath.includes('..') && !r.repoPath.includes('\\'));
      }),
    );
  });
});
