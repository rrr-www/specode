/**
 * Binary files in the diff. The pinned `git diff` no longer forces `--text`
 * on everything: a large asset is one summary line instead of megabytes of
 * "text" that overflow the 64 MiB output cap and stop `check` / `ci`. The
 * guarantee `--text` gave is kept for the files the scanners read: a source
 * file git reports as binary (`-diff` / `binary` attribute, NUL byte) is
 * diffed again by name as forced text.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIFF_ARGS, TEXT_PATHS_PER_CALL, diffArgsFor, getUnifiedDiff, runPinnedDiff } from '../../src/adapters/git.js';
import { gitPath, parseUnifiedDiff } from '../../src/domain/diff-parser.js';
import type { ChangedFile, ParsedDiff } from '../../src/domain/diff-parser.js';
import { mergeForcedText, pathsNeedingText } from '../../src/domain/diff-text.js';
import { runPipeline } from '../../src/cli/pipeline.js';

const HATCH = `export const leak = input as an${'y'};`;

const file = (path: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
  path: gitPath(path),
  status: 'modified',
  addedLines: [],
  removedLineCount: 0,
  isBinary: false,
  hunkCount: 0,
  ...over,
});
const diffOf = (...files: ChangedFile[]): ParsedDiff => ({ files });

describe('pathsNeedingText', () => {
  it('names source files reported as binary, and nothing else', () => {
    const parsed = diffOf(
      file('src/a.ts', { isBinary: true }),
      file('lib/b.py', { isBinary: true }),
      file('web/c.jsx', { isBinary: true }),
      file('assets/video.mp4', { isBinary: true }),
      file('src/text.ts'),
      file('docs/readme.md', { isBinary: true }),
    );
    expect(pathsNeedingText(parsed)).toEqual(['lib/b.py', 'src/a.ts', 'web/c.jsx']);
  });

  it('includes the rename source, and a source file renamed to a non-source name', () => {
    const parsed = diffOf(
      file('src/new.ts', { isBinary: true, status: 'renamed', oldPath: gitPath('src/old.ts') }),
      file('blob.bin', { isBinary: true, status: 'renamed', oldPath: gitPath('src/was.ts') }),
    );
    expect(pathsNeedingText(parsed)).toEqual(['blob.bin', 'src/new.ts', 'src/old.ts', 'src/was.ts']);
  });

  it('is empty for a diff without hidden source (no second git call)', () => {
    expect(pathsNeedingText(diffOf(file('a.ts'), file('big.iso', { isBinary: true })))).toEqual([]);
  });
});

describe('mergeForcedText', () => {
  const text = file('src/a.ts', { addedLines: [{ lineNumber: 1, content: HATCH }], hunkCount: 1 });

  it('replaces a hidden source entry with its text entry, keeping order and other files', () => {
    const bin = file('assets/video.mp4', { isBinary: true });
    const plain = file('src/z.ts', { addedLines: [{ lineNumber: 3, content: 'x' }] });
    const merged = mergeForcedText(diffOf(bin, file('src/a.ts', { isBinary: true }), plain), diffOf(text));
    expect(merged.files).toEqual([bin, text, plain]);
  });

  it('keeps the summary entry when the forced diff does not list the file', () => {
    const hidden = file('src/a.ts', { isBinary: true });
    expect(mergeForcedText(diffOf(hidden), diffOf()).files).toEqual([hidden]);
  });

  it('never takes an entry for a file that was not hidden', () => {
    const plain = file('src/a.ts', { addedLines: [{ lineNumber: 9, content: 'kept' }] });
    const asset = file('a.png', { isBinary: true });
    const forced = diffOf(text, file('a.png', { addedLines: [{ lineNumber: 1, content: 'raw' }] }));
    expect(mergeForcedText(diffOf(plain, asset), forced).files).toEqual([plain, asset]);
  });

  it('PBT: the file list (paths, order) never changes; only hidden source entries may', () => {
    const pathArb = fc.constantFrom('a.ts', 'b.py', 'c.js', 'd.png', 'e.md', 'f.bin');
    const filesArb = fc.uniqueArray(fc.record({ path: pathArb, isBinary: fc.boolean() }), { selector: (f) => f.path });
    fc.assert(
      fc.property(filesArb, filesArb, (a, b) => {
        const parsed = diffOf(...a.map((f) => file(f.path, { isBinary: f.isBinary })));
        const forced = diffOf(...b.map((f) => file(f.path, { hunkCount: 7 })));
        const merged = mergeForcedText(parsed, forced);
        expect(merged.files.map((f) => f.path)).toEqual(parsed.files.map((f) => f.path));
        const need = new Set(pathsNeedingText(parsed));
        merged.files.forEach((f, i) => {
          if (!need.has(f.path)) expect(f).toBe(parsed.files[i]);
        });
      }),
    );
  });
});

describe('diffArgsFor', () => {
  it('the default invocation does not force text', () => {
    expect(DIFF_ARGS).not.toContain('--text');
    expect(diffArgsFor('HEAD')).toEqual([...DIFF_ARGS, '--end-of-options', 'HEAD']);
  });

  it('forced text is limited to literal, top-relative pathspecs after `--`', () => {
    const args = diffArgsFor('base...HEAD', ['src/a.ts', 'we*ird [x].py']);
    expect(args).toEqual([...DIFF_ARGS, '--text', '--end-of-options', 'base...HEAD', '--', ':(top,literal)src/a.ts', ':(top,literal)we*ird [x].py']);
  });
});

describe('git diff with binaries (real repository)', () => {
  let repo: string;
  const git = (args: readonly string[]): string => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
  // 2 MiB of bytes that are binary to git (NUL in the first block) and dense in newlines.
  const BLOB = Buffer.alloc(2 * 1024 * 1024, 'ab\n\0cd\n');

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'specode-diff-binary-'));
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(repo, 'src'));
    mkdirSync(join(repo, 'assets'));
    writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n');
    writeFileSync(join(repo, 'src', 'moved.ts'), 'export const moved = 1;\nexport const more = 2;\nexport const most = 3;\n');
    writeFileSync(join(repo, 'assets', 'old.bin'), BLOB);
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    git(['branch', 'base']);
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('a large binary costs a summary line, not its content', async () => {
    writeFileSync(join(repo, 'assets', 'video.mp4'), BLOB);
    git(['mv', 'assets/old.bin', 'assets/renamed.bin']);
    git(['add', '-A']);
    git(['commit', '-qm', 'assets']);
    const text = await getUnifiedDiff(repo, 'base');
    expect(text.length).toBeLessThan(2000);
    const parsed = parseUnifiedDiff(text);
    expect(parsed.files.map((f) => [f.path, f.status, f.isBinary, f.oldPath])).toEqual([
      ['assets/renamed.bin', 'renamed', false, 'assets/old.bin'],
      ['assets/video.mp4', 'added', true, undefined],
    ]);
    // The pipeline sees both names (risk tiers, governance) and scans neither.
    const p = await runPipeline({ cwd: repo, baseRef: 'base' });
    expect(p.diff.files.map((f) => f.path)).toEqual(['assets/renamed.bin', 'assets/video.mp4']);
    expect(p.violations).toEqual([]);
  });

  it.each([
    ['-diff', 'src/** -diff\n'],
    ['binary', '*.ts binary\n'],
    ['a diff driver marked binary', '*.ts diff=opaque\n'],
  ])('a `%s` attribute cannot hide an escape hatch in source', async (_name, attributes) => {
    git(['config', 'diff.opaque.binary', 'true']);
    git(['checkout', '-q', '-B', 'work', 'base']);
    writeFileSync(join(repo, '.gitattributes'), attributes);
    writeFileSync(join(repo, 'src', 'hidden.ts'), `${HATCH}\n`);
    git(['add', '-A']);
    git(['commit', '-qm', 'hidden']);
    // Git alone reports the file as binary …
    const plain = parseUnifiedDiff(await getUnifiedDiff(repo, 'base')).files.find((f) => f.path === 'src/hidden.ts');
    expect(plain).toMatchObject({ isBinary: true, addedLines: [] });
    // … and the pipeline still reads and flags it.
    const p = await runPipeline({ cwd: repo, baseRef: 'base' });
    expect(p.diff.files.find((f) => f.path === 'src/hidden.ts')).toMatchObject({ isBinary: false, status: 'added' });
    expect(p.escapeViolations.map((v) => [v.file, v.line])).toEqual([['src/hidden.ts', 1]]);
  });

  it('a NUL byte at the top of a source file does not hide the lines below it', async () => {
    git(['checkout', '-q', '-B', 'work', 'base']);
    writeFileSync(join(repo, 'src', 'nul-byte.ts'), `// \0\n${HATCH}\n`);
    writeFileSync(join(repo, 'src', 'nul-byte.js'), `// \0\n// eslint-disable-next-line\nexport const j = 1;\n`);
    git(['add', '-A']);
    git(['commit', '-qm', 'nul']);
    const p = await runPipeline({ cwd: repo, baseRef: 'base' });
    expect(p.escapeViolations.map((v) => [v.file, v.line])).toEqual([
      ['src/nul-byte.js', 2],
      ['src/nul-byte.ts', 2],
    ]);
  });

  it('a hidden source file that is renamed keeps its rename source and is scanned', async () => {
    git(['checkout', '-q', '-B', 'work', 'base']);
    writeFileSync(join(repo, '.gitattributes'), '*.ts -diff\n');
    git(['mv', 'src/moved.ts', 'src/renamed.ts']);
    writeFileSync(join(repo, 'src', 'renamed.ts'), `export const moved = 1;\nexport const more = 2;\nexport const most = 3;\n${HATCH}\n`);
    git(['add', '-A']);
    git(['commit', '-qm', 'rename']);
    const p = await runPipeline({ cwd: repo, baseRef: 'base' });
    expect(p.diff.files.find((f) => f.path === 'src/renamed.ts')).toMatchObject({ status: 'renamed', oldPath: 'src/moved.ts', isBinary: false });
    expect(p.escapeViolations.map((v) => [v.file, v.line])).toEqual([['src/renamed.ts', 4]]);
  });

  it('the working-tree check (no --base) and the merge-base-to-worktree diff read hidden source too', async () => {
    git(['checkout', '-q', '-B', 'work', 'base']);
    writeFileSync(join(repo, '.gitattributes'), '*.ts -diff\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'attributes']);
    writeFileSync(join(repo, 'src', 'moved.ts'), `export const moved = 1;\n${HATCH}\n`);
    for (const opts of [{}, { baseRef: 'base', includeWorktree: true }]) {
      const p = await runPipeline({ cwd: repo, ...opts });
      expect(p.escapeViolations.map((v) => [v.file, v.line])).toEqual([['src/moved.ts', 2]]);
    }
    git(['checkout', '-q', '--', 'src/moved.ts']);
  });

  it('forced-text paths are matched literally and fetched in bounded batches', async () => {
    git(['checkout', '-q', '-B', 'work', 'base']);
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(repo, 'src', 'b.ts'), 'export const b = 1;\n');
    git(['add', '-A']);
    // A glob-looking name selects nothing but itself.
    expect(await runPinnedDiff(repo, 'HEAD', ['src/*.ts'])).toBe('');
    const many = [...Array.from({ length: TEXT_PATHS_PER_CALL }, (_, i) => `src/none-${i}.ts`), 'src/a.ts', 'src/b.ts'];
    const parsed = parseUnifiedDiff(await runPinnedDiff(repo, 'HEAD', many));
    expect(parsed.files.map((f) => f.path)).toEqual(['src/a.ts', 'src/b.ts']);
    git(['reset', '-q', '--hard']);
  });
});
