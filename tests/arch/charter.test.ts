/**
 * Charter invariants not covered elsewhere (AGENTS.md section 1):
 * - zero-bloat runtime: package.json `dependencies` ⊆ {zod, yaml, picomatch},
 *   and src/ imports no other npm package (Node builtins are fine outside the
 *   domain; the domain itself is covered by boundary.test.ts);
 * - small files: the charter's 250-line figure is a TARGET, so this test only
 *   enforces a hard ceiling of MAX_LINES (2× the target) and reports every
 *   file over the target without failing on it.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { extractImports } from '../../src/domain/boundary.js';
import { isNodeBuiltin } from '../../src/domain/import-resolve.js';
import { listFiles, readSource, ROOT, SRC } from './source-scan.js';

const RUNTIME_ALLOWED = ['picomatch', 'yaml', 'zod'];
const TARGET_LINES = 250;
const MAX_LINES = 500;

/** Root npm package of a bare specifier (`zod/v3` → `zod`, `@a/b/c` → `@a/b`). */
function packageOf(spec: string): string {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? spec);
}

const srcFiles = listFiles(SRC).map(readSource);

describe('charter: runtime dependencies', () => {
  it('package.json dependencies are a subset of zod, yaml, picomatch', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    const deps = Object.keys(pkg.dependencies ?? {}).sort();
    expect(deps.filter((d) => !RUNTIME_ALLOWED.includes(d))).toEqual([]);
    expect(deps.length).toBeLessThanOrEqual(3);
  });

  it('src/ imports no npm package beyond zod, yaml, picomatch', () => {
    const offenders = srcFiles.flatMap((src) =>
      extractImports(src.content, 'typescript')
        .filter((r) => !r.specifier.startsWith('.') && !isNodeBuiltin(r.specifier))
        .filter((r) => !RUNTIME_ALLOWED.includes(packageOf(r.specifier)))
        .map((r) => `${src.rel}:${r.line} '${r.specifier}'`),
    );
    expect(offenders).toEqual([]);
  });
});

describe('charter: file size', () => {
  const sizes = srcFiles.map((s) => ({ rel: s.rel, lines: s.content.split('\n').length - (s.content.endsWith('\n') ? 1 : 0) }));

  it(`no src file exceeds the hard ceiling of ${MAX_LINES} lines`, () => {
    expect(sizes.filter((s) => s.lines > MAX_LINES).map((s) => `${s.rel}: ${s.lines}`)).toEqual([]);
  });

  it(`reports files over the ${TARGET_LINES}-line target (informational)`, () => {
    const over = sizes.filter((s) => s.lines >= TARGET_LINES).sort((a, b) => b.lines - a.lines);
    if (over.length > 0) {
      console.info(
        `[charter] ${over.length} src file(s) at or over the ${TARGET_LINES}-line target:\n` +
          over.map((s) => `  ${s.lines}\t${s.rel}`).join('\n'),
      );
    }
    expect(sizes.length).toBeGreaterThan(0);
  });
});

describe('charter rules detect violations (self-test)', () => {
  it('flags a non-allow-listed package and accepts builtins and sub-paths', () => {
    const refs = extractImports(
      "import { Octokit } from '@octokit/rest';\nimport { z } from 'zod/v3';\nimport fs from 'node:fs';\nimport p from 'path';",
      'typescript',
    );
    const bad = refs.filter((r) => !isNodeBuiltin(r.specifier) && !RUNTIME_ALLOWED.includes(packageOf(r.specifier)));
    expect(bad.map((r) => r.specifier)).toEqual(['@octokit/rest']);
  });
});

describe('repo hygiene', () => {
  it('git does not track node_modules (a committed self-referential symlink breaks installs)', () => {
    const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, shell: false, encoding: 'utf8' });
    const entries = tracked.split('\n').filter((p) => p === 'node_modules' || p.startsWith('node_modules/'));
    expect(entries).toEqual([]);
  });

  it('.gitignore ignores node_modules even as a symlink (no trailing slash)', () => {
    const gitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
    const lines = gitignore.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'));
    expect(lines).toContain('node_modules');
    expect(lines).not.toContain('node_modules/');
  });
});
