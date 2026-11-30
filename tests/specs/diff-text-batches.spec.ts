/**
 * Forced-text batches never split a rename: git only detects a rename when
 * the source and the destination are in the same invocation, so a pair split
 * across two batches would come back as an add (and a delete), losing the
 * rename source that risk tiers and governance read.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEXT_PATHS_PER_CALL } from '../../src/adapters/git.js';
import { gitPath } from '../../src/domain/diff-parser.js';
import type { ChangedFile, ParsedDiff } from '../../src/domain/diff-parser.js';
import { pathsNeedingText, textPathBatches } from '../../src/domain/diff-text.js';
import { runPipeline } from '../../src/cli/pipeline.js';
import { rmDirRetry } from './rm-retry.js';

const hidden = (path: string, oldPath?: string): ChangedFile => ({
  path: gitPath(path),
  status: oldPath === undefined ? 'modified' : 'renamed',
  ...(oldPath !== undefined ? { oldPath: gitPath(oldPath) } : {}),
  addedLines: [],
  removedLineCount: 0,
  isBinary: true,
  hunkCount: 0,
});

describe('textPathBatches', () => {
  it('keeps a rename pair together across what would be a batch boundary', () => {
    const files = [hidden('src/z.ts', 'src/a.ts'), hidden('src/m1.ts'), hidden('src/m2.ts')];
    // Flat and sorted, a batch of 2 would be [a, m1] [m2, z] — the pair split.
    expect(textPathBatches({ files }, 2)).toEqual([['src/a.ts', 'src/z.ts'], ['src/m1.ts', 'src/m2.ts']]);
  });

  it('a swap (a→b, b→a) and a chain share one batch', () => {
    const swap = [hidden('src/b.ts', 'src/a.ts'), hidden('src/a.ts', 'src/b.ts'), hidden('src/c.ts')];
    expect(textPathBatches({ files: swap }, 2)).toEqual([['src/a.ts', 'src/b.ts'], ['src/c.ts']]);
    const chain = [hidden('src/b.ts', 'src/a.ts'), hidden('src/c.ts', 'src/b.ts'), hidden('src/d.ts')];
    expect(textPathBatches({ files: chain }, 3)).toEqual([['src/a.ts', 'src/b.ts', 'src/c.ts'], ['src/d.ts']]);
  });

  it('nothing hidden → no batch', () => {
    expect(textPathBatches({ files: [{ ...hidden('src/a.ts'), isBinary: false }] }, 10)).toEqual([]);
  });

  it('PBT: same paths as pathsNeedingText, bounded batches, rename pairs never split', () => {
    const name = fc.constantFrom(...Array.from({ length: 12 }, (_, i) => `src/f${i}.ts`));
    const entry = fc.tuple(name, fc.option(name, { nil: undefined })).filter(([p, o]) => p !== o);
    fc.assert(
      fc.property(fc.uniqueArray(entry, { selector: ([p]) => p, maxLength: 10 }), fc.integer({ min: 3, max: 6 }), (entries, size) => {
        const parsed: ParsedDiff = { files: entries.map(([p, o]) => hidden(p, o)) };
        const batches = textPathBatches(parsed, size);
        const flat = batches.flat();
        expect([...flat].sort()).toEqual(pathsNeedingText(parsed));
        for (const b of batches) expect(b.length).toBeLessThanOrEqual(size);
        const batchOf = new Map(batches.flatMap((b, i) => b.map((p) => [p, i] as const)));
        // Union-find over rename edges: only a component larger than `size` may span batches.
        const parent = new Map<string, string>();
        const find = (p: string): string => {
          const q = parent.get(p) ?? p;
          return q === p ? p : find(q);
        };
        for (const [p, o] of entries) if (o !== undefined && find(p) !== find(o)) parent.set(find(p), find(o));
        const sizeOf = (p: string): number => flat.filter((x) => find(x) === find(p)).length;
        for (const [p, o] of entries) {
          if (o !== undefined && sizeOf(p) <= size) expect(batchOf.get(o)).toBe(batchOf.get(p));
        }
      }),
    );
  });
});

describe('collectDiff: a renamed hidden source file across the batch boundary', () => {
  let repo: string;
  const git = (args: readonly string[]): string => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'specode-text-batch-'));
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n');
    writeFileSync(join(repo, '.gitattributes'), '*.ts -diff\n');
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n');
    for (let i = 0; i < TEXT_PATHS_PER_CALL; i++) writeFileSync(join(repo, 'src', `m${String(i).padStart(3, '0')}.ts`), `export const m = ${i};\n`);
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    git(['branch', 'base']);
    // Flat-sorted, a.ts is path 1 and z.ts path TEXT_PATHS_PER_CALL + 2: different batches.
    git(['mv', 'src/a.ts', 'src/z.ts']);
    // Edited as well, so git reports it as a (hidden) binary change, not a pure rename.
    writeFileSync(join(repo, 'src', 'z.ts'), 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n');
    for (let i = 0; i < TEXT_PATHS_PER_CALL; i++) writeFileSync(join(repo, 'src', `m${String(i).padStart(3, '0')}.ts`), `export const m = ${i + 1};\n`);
    git(['add', '-A']);
    git(['commit', '-qm', 'rename + edits']);
  }, 30_000);
  afterAll(() => rmDirRetry(repo));

  it('the rename keeps its source', async () => {
    const p = await runPipeline({ cwd: repo, baseRef: 'base' });
    expect(p.diff.files.find((f) => f.path === 'src/z.ts')).toMatchObject({ status: 'renamed', oldPath: 'src/a.ts', isBinary: false });
    expect(p.diff.files.filter((f) => f.path === 'src/a.ts')).toEqual([]);
    expect(p.diff.files).toHaveLength(TEXT_PATHS_PER_CALL + 1);
  });
});
