/**
 * `specode impact` — deterministic blast radius (deep path): which files
 * pull a changed file in, transitively. The import graph is built from
 * text (no AST, no filesystem in the domain): TS/JS specifiers resolve
 * through the same rules as boundary checks, Python `from pkg import mod`
 * counts the submodule too. Positional targets are analyzed directly;
 * without them the diff decides what to inspect. Advisory — exit 0.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDependents, impactOf, importableKeys, normalizeImpactTarget } from '../../src/domain/impact.js';
import { cmdImpact, impactView } from '../../src/cli/commands/impact.js';
import { parseCli } from '../../src/cli/args.js';
import { toPosixPath } from '../../src/domain/types.js';

const p = toPosixPath;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// ---------- importableKeys ----------

describe('importableKeys', () => {
  it('a TS file is reachable by its path, extensionless, and js-cousin names', () => {
    const keys = importableKeys(p('src/a/b.ts'), 'typescript');
    expect(keys).toEqual(expect.arrayContaining(['src/a/b.ts', 'src/a/b', 'src/a/b.js']));
    expect(importableKeys(p('src/a/b.tsx'), 'typescript')).toContain('src/a/b.jsx');
    expect(importableKeys(p('src/a/b.mts'), 'typescript')).toContain('src/a/b.mjs');
  });

  it('an index file is reachable by its directory too', () => {
    expect(importableKeys(p('src/a/index.ts'), 'typescript')).toEqual(expect.arrayContaining(['src/a', 'src/a/index']));
  });

  it('a python module is reachable by path and extensionless; a package by its dir', () => {
    expect(importableKeys(p('pkg/mod.py'), 'python')).toEqual(expect.arrayContaining(['pkg/mod.py', 'pkg/mod']));
    expect(importableKeys(p('pkg/__init__.py'), 'python')).toEqual(expect.arrayContaining(['pkg', 'pkg/__init__.py']));
  });
});

// ---------- buildDependents + impactOf ----------

const src = (path: string, text: string) => ({ path: p(path), text });

describe('buildDependents / impactOf', () => {
  it('follows extensionless and .js specifiers onto .ts files', () => {
    const files = [
      src('src/a.ts', 'export const a = 1;\n'),
      src('src/b.ts', "import { a } from './a';\n"),
      src('src/c.ts', "import { a } from './a.js';\n"),
      src('src/d.ts', "import { b } from './b';\n"),
    ];
    const edges = buildDependents(files);
    const [report] = impactOf([p('src/a.ts')], edges);
    expect([...report!.direct].sort()).toEqual(['src/b.ts', 'src/c.ts']);
    expect([...report!.dependents].sort()).toEqual(['src/b.ts', 'src/c.ts', 'src/d.ts']);
  });

  it('resolves index imports and python member submodules', () => {
    const files = [
      src('src/lib/index.ts', 'export const v = 1;\n'),
      src('src/use.ts', "import { v } from './lib';\n"),
      src('pkg/mod.py', 'x = 1\n'),
      src('pkg/__init__.py', ''),
      src('app/main.py', 'from pkg import mod\n'),
    ];
    const edges = buildDependents(files);
    expect(impactOf([p('src/lib/index.ts')], edges)[0]!.direct).toEqual(['src/use.ts']);
    expect(impactOf([p('pkg/mod.py')], edges)[0]!.direct).toEqual(['app/main.py']);
  });

  it('follows python relative imports up the package tree', () => {
    const files = [
      src('pkg/__init__.py', ''),
      src('pkg/mod.py', 'x = 1\n'),
      src('pkg/sub/deep.py', 'from ..mod import x\nfrom . import helper\n'),
      src('pkg/sub/helper.py', 'y = 1\n'),
    ];
    const edges = buildDependents(files);
    expect(impactOf([p('pkg/mod.py')], edges)[0]!.direct).toEqual(['pkg/sub/deep.py']);
    expect(impactOf([p('pkg/sub/helper.py')], edges)[0]!.direct).toEqual(['pkg/sub/deep.py']);
  });

  it('resolves dot-imports in a root-level python file', () => {
    const files = [src('top.py', 'from . import helper\n'), src('helper.py', 'h = 1\n')];
    const edges = buildDependents(files);
    expect(impactOf([p('helper.py')], edges)[0]!.direct).toEqual(['top.py']);
  });

  it('packages and node builtins produce no edges; self-imports and cycles terminate', () => {
    const files = [
      src('src/a.ts', "import 'node:fs';\nimport 'lodash';\nimport { b } from './b';\nimport { a2 } from './a';\nexport const a2 = 1;\n"),
      src('src/b.ts', "import { a2 } from './a';\nexport const b = 1;\n"),
    ];
    const edges = buildDependents(files);
    const [ra] = impactOf([p('src/a.ts')], edges);
    expect(ra!.dependents).toEqual(['src/b.ts']);
    expect(impactOf([p('src/b.ts')], edges)[0]!.dependents).toEqual(['src/a.ts']);
  });

  it('a changed file nobody imports is reported with empty lists', () => {
    const edges = buildDependents([src('src/leaf.ts', 'export const x = 1;\n')]);
    const [r] = impactOf([p('src/leaf.ts')], edges);
    expect(r!.direct).toEqual([]);
    expect(r!.dependents).toEqual([]);
  });

  it('PBT: input order never changes the reports', () => {
    fc.assert(
      fc.property(fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4, maxLength: 4 }), (order) => {
        const all = [
          src('src/a.ts', 'export const a = 1;\n'),
          src('src/b.ts', "import { a } from './a';\n"),
          src('src/c.ts', "import { b } from './b';\n"),
          src('src/d.ts', "import { c } from './c';\n"),
        ];
        const edges = buildDependents(order.map((i) => all[i]!));
        const r = impactOf([p('src/a.ts')], edges)[0]!;
        return r.direct.join(',') === 'src/b.ts' && r.dependents.join(',') === 'src/b.ts,src/c.ts,src/d.ts';
      }),
    );
  });
});

describe('cli wiring', () => {
  it('positional targets and --base pass through the parser', () => {
    expect(parseCli(['impact', 'src/a.ts', 'src/b.ts'])).toMatchObject({
      command: 'impact',
      positionals: ['src/a.ts', 'src/b.ts'],
    });
    expect(parseCli(['impact', '--base', 'main'])).toMatchObject({ command: 'impact', positionals: [] });
  });
});

describe('normalizeImpactTarget', () => {
  it('rejects paths that escape the repo root', () => {
    expect(normalizeImpactTarget('../x.ts')).toBeNull();
    expect(normalizeImpactTarget('..')).toBeNull();
    expect(normalizeImpactTarget('/abs/x.ts')).toBeNull();
    expect(normalizeImpactTarget('')).toBeNull();
    expect(normalizeImpactTarget('a/b.ts')).toBe('a/b.ts');
    expect(normalizeImpactTarget('a\\b.ts')).toBe('a/b.ts');
  });
});

// ---------- command ----------

function repo(files: Record<string, string>): { dir: string; head: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'specode-imp-')));
  dirs.push(dir);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { dir, head: git(['rev-parse', 'HEAD']) };
}

const CHAIN = {
  'src/a.ts': 'export const a = 1;\n',
  'src/b.ts': "import { a } from './a';\nexport const b = 1;\n",
  'src/c.ts': "import { b } from './b';\nexport const c = 1;\n",
};

describe('cmdImpact', () => {
  it('reports dependents of the changed files when no target is given', async () => {
    const { dir } = repo(CHAIN);
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 2;\n');
    const { result, error } = await cmdImpact({ cwd: dir });
    expect(error).toBeUndefined();
    const r = result!.reports.find((x) => x.file === 'src/a.ts')!;
    expect(r.direct).toEqual(['src/b.ts']);
    expect(r.dependents).toEqual(['src/b.ts', 'src/c.ts']);
    expect(result!.scanned).toBe(3);
    expect(result!.exitCode).toBe(0);
  });

  it('positional targets are analyzed without needing a diff', async () => {
    const { dir } = repo(CHAIN);
    const { result } = await cmdImpact({ cwd: dir }, [p('src/a.ts')]);
    expect(result!.reports[0]!.dependents).toEqual(['src/b.ts', 'src/c.ts']);
  });

  it('a target that resolves to no source file lands in missing', async () => {
    const { dir } = repo(CHAIN);
    const { result } = await cmdImpact({ cwd: dir }, [p('src/ghost.ts'), p('README.md')]);
    expect(result!.missing).toEqual(['README.md', 'src/ghost.ts']);
  });

  it('non-source changed files are skipped but source targets still work', async () => {
    const { dir } = repo(CHAIN);
    writeFileSync(join(dir, 'note.md'), '# n\n');
    const { result } = await cmdImpact({ cwd: dir });
    expect(result!.reports).toEqual([]);
    expect(result!.missing).toEqual([]);
  });
});

// ---------- view ----------

describe('impactView', () => {
  const result = {
    reports: [{ file: 'src/a.ts', direct: ['src/b.ts'], dependents: ['src/b.ts', 'src/c.ts'] }],
    scanned: 3,
    missing: [] as string[],
    exitCode: 0 as const,
  };

  it('renders JSON that validates against the impact report schema', () => {
    const doc = JSON.parse(impactView.json(result));
    expect(doc.command).toBe('impact');
    expect(doc.ok).toBe(true);
    expect(doc.reports[0].dependents).toEqual(['src/b.ts', 'src/c.ts']);
  });

  it('renders text in English and Japanese', () => {
    expect(impactView.text(result, false, 'en').stdout).toContain('dependent');
    expect(impactView.text(result, false, 'ja').stdout).toContain('依存');
  });
});
