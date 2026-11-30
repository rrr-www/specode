/**
 * Post-image reads for `--base` runs go through `git cat-file --batch`: two
 * spawns (batch-check for sizes, batch in size-capped chunks) no matter how
 * many files the diff touched — before this adapter, each file cost its own
 * `cat-file blob` spawn, so a PR touching every spec file stalled the fast
 * path on process startup alone. Paths the line-delimited batch protocol
 * cannot carry (a newline in the name) and blobs too large for one chunk
 * fall back to a per-file read, so nothing becomes silently invisible.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { accessSync, appendFileSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { readFilesAtHead } from '../../src/adapters/git-cat-file.js';
import { showFileAtHead } from '../../src/adapters/git.js';
import { runPipeline } from '../../src/cli/pipeline.js';
import { rmDirRetry } from './rm-retry.js';

const POSIX = process.platform !== 'win32';
const SAVED_PATH = process.env['PATH'];
const tmpRoots: string[] = [];

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });
}

function newRepo(prefix: string): string {
  const r = mkdtempSync(join(tmpdir(), `specode-head-${prefix}-`));
  tmpRoots.push(r);
  git(r, ['init', '-q', '-b', 'main']);
  git(r, ['config', 'user.email', 't@t.dev']);
  git(r, ['config', 'user.name', 't']);
  return r;
}

function write(root: string, rel: string, text: string): void {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
}

/** The git executable on PATH, found without a shell (same pattern as pipeline-paths). */
function whichGit(): string {
  for (const dir of (process.env['PATH'] ?? '').split(delimiter)) {
    const candidate = join(dir, 'git');
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // not in this PATH entry
    }
  }
  throw new Error('git not found on PATH');
}

let shimDir: string;
let logFile: string;

/** Put a logging `git` shim first on PATH; returns the shim's log file. */
function shimGit(): void {
  shimDir = mkdtempSync(join(tmpdir(), 'specode-head-shim-'));
  tmpRoots.push(shimDir);
  logFile = join(shimDir, 'git.log');
  writeFileSync(logFile, '');
  writeFileSync(join(shimDir, 'git'), `#!/bin/sh\necho "$@" >> ${logFile}\nexec ${whichGit()} "$@"\n`);
  chmodSync(join(shimDir, 'git'), 0o755);
  process.env['PATH'] = `${shimDir}${delimiter}${SAVED_PATH ?? ''}`;
}

function spawnsMatching(re: RegExp): string[] {
  return readFileSync(logFile, 'utf8').split('\n').filter((l) => re.test(l));
}

/** Put a `git` shim on PATH that fails every batched cat-file but passes `cat-file blob`. */
function shimFailingBatch(): void {
  const dir = mkdtempSync(join(tmpdir(), 'specode-head-fail-'));
  tmpRoots.push(dir);
  writeFileSync(
    join(dir, 'git'),
    `#!/bin/sh\nif [ "$1" = "cat-file" ] && [ "$2" != "blob" ]; then exit 128; fi\nexec ${whichGit()} "$@"\n`,
  );
  chmodSync(join(dir, 'git'), 0o755);
  process.env['PATH'] = `${dir}${delimiter}${SAVED_PATH ?? ''}`;
}

/** Put a `git` shim on PATH where the size query passes but every `--batch` read fails. */
function shimFailingBatchRead(): void {
  const dir = mkdtempSync(join(tmpdir(), 'specode-head-bfail-'));
  tmpRoots.push(dir);
  writeFileSync(
    join(dir, 'git'),
    `#!/bin/sh\nif [ "$1" = "cat-file" ] && [ "$2" = "--batch" ]; then exit 128; fi\nexec ${whichGit()} "$@"\n`,
  );
  chmodSync(join(dir, 'git'), 0o755);
  process.env['PATH'] = `${dir}${delimiter}${SAVED_PATH ?? ''}`;
}

afterAll(() => {
  process.env['PATH'] = SAVED_PATH ?? '';
  for (const d of tmpRoots) void rmDirRetry(d);
});

describe('readFilesAtHead', () => {
  let repo: string;
  beforeAll(() => {
    repo = newRepo('basic');
    write(repo, 'src/a.ts', 'export const a = 1;\r\nexport const b = 2;\r\n');
    write(repo, 'src/empty.ts', '');
    write(repo, 'src/dir/inner.ts', 'export const inner = 1;\n');
    git(repo, ['add', '-A']);
    // Windows rejects '\n' in filenames at the filesystem layer, so the odd
    // path is injected straight into the index — the batch-parser fallback is
    // exercised identically on every platform.
    const nlBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo,
      shell: false,
      encoding: 'utf8',
      input: 'export const nl = 1;\n',
    }).trim();
    execFileSync('git', ['update-index', '-z', '--index-info'], {
      cwd: repo,
      shell: false,
      input: `100644 ${nlBlob}\tbad\nname.ts\0`,
    });
    git(repo, ['commit', '-qm', 'init']);
    // A tracked blob whose HEAD content differs from the worktree.
    write(repo, 'src/a.ts', 'export const a = 99;\n');
  });

  it('returns HEAD bytes like showFileAtHead, LF-normalized', async () => {
    const rels = ['src/a.ts', 'src/empty.ts', 'src/dir/inner.ts'];
    const texts = await readFilesAtHead(repo, rels);
    for (const rel of rels) {
      expect(texts.get(rel)).toBe(await showFileAtHead(repo, rel));
    }
    expect(texts.get('src/a.ts')).toBe('export const a = 1;\nexport const b = 2;\n');
    expect(texts.get('src/empty.ts')).toBe('');
  });

  it('missing path and non-blob object yield null', async () => {
    const texts = await readFilesAtHead(repo, ['nope.ts', 'src/dir', 'src']);
    expect(texts.get('nope.ts')).toBeNull();
    expect(texts.get('src/dir')).toBeNull();
    expect(texts.get('src')).toBeNull();
  });

  it('a path containing a newline is still read (per-file fallback)', async () => {
    if (!POSIX) return; // a newline cannot ride a Windows command line to git
    const texts = await readFilesAtHead(repo, ['bad\nname.ts']);
    expect(texts.get('bad\nname.ts')).toBe('export const nl = 1;\n');
  });

  it('blobs over one chunk fall back to per-file reads, content intact', async () => {
    // A newline cannot ride a Windows command line, so the odd path joins the
    // chunked set only on POSIX — the size fallback itself runs everywhere.
    const rels = POSIX ? ['src/a.ts', 'src/dir/inner.ts', 'bad\nname.ts'] : ['src/a.ts', 'src/dir/inner.ts'];
    const texts = await readFilesAtHead(repo, rels, { chunkBytes: 1 });
    expect(texts.get('src/a.ts')).toBe('export const a = 1;\nexport const b = 2;\n');
    expect(texts.get('src/dir/inner.ts')).toBe('export const inner = 1;\n');
    if (POSIX) expect(texts.get('bad\nname.ts')).toBe('export const nl = 1;\n');
  });

  it('a specode root below the work-tree top resolves ./-relative paths', async () => {
    const top = newRepo('nested');
    write(top, 'pkg/x.ts', 'export const x = 1;\n');
    write(top, 'other/y.ts', 'export const y = 2;\n');
    git(top, ['add', '-A']);
    git(top, ['commit', '-qm', 'init']);
    const texts = await readFilesAtHead(join(top, 'pkg'), ['x.ts', '../other/y.ts']);
    expect(texts.get('x.ts')).toBe('export const x = 1;\n');
    // `HEAD:./../other/y.ts` escapes the cwd anchor — resolved like showFileAtHead.
    expect(texts.get('../other/y.ts')).toBe(await showFileAtHead(join(top, 'pkg'), '../other/y.ts'));
  });

  it('a failed batch spawn degrades the chunk to per-file reads, not a run failure', async () => {
    if (!POSIX) return; // needs a /bin/sh git shim
    // Old per-file reads converted a GitError into null per file; a dead
    // --batch spawn must degrade to that granularity instead of rejecting.
    shimFailingBatch();
    try {
      const texts = await readFilesAtHead(repo, ['src/a.ts', 'src/dir/inner.ts', 'nope.ts']);
      expect(texts.get('src/a.ts')).toBe('export const a = 1;\nexport const b = 2;\n');
      expect(texts.get('src/dir/inner.ts')).toBe('export const inner = 1;\n');
      expect(texts.get('nope.ts')).toBeNull();
    } finally {
      process.env['PATH'] = SAVED_PATH ?? '';
    }
  });

  it('a failed --batch read with a live --batch-check still degrades per file', async () => {
    if (!POSIX) return; // needs a /bin/sh git shim
    shimFailingBatchRead();
    try {
      const texts = await readFilesAtHead(repo, ['src/a.ts', 'src/dir/inner.ts', 'nope.ts']);
      expect(texts.get('src/a.ts')).toBe('export const a = 1;\nexport const b = 2;\n');
      expect(texts.get('src/dir/inner.ts')).toBe('export const inner = 1;\n');
      expect(texts.get('nope.ts')).toBeNull();
    } finally {
      process.env['PATH'] = SAVED_PATH ?? '';
    }
  });

  it('N files cost a fixed number of cat-file spawns, not N', async () => {
    if (!POSIX) return; // needs a /bin/sh git shim
    const big = newRepo('many');
    for (let i = 0; i < 40; i++) write(big, `src/f${i}.ts`, `export const f${i} = ${i};\n`);
    git(big, ['add', '-A']);
    git(big, ['commit', '-qm', 'init']);
    shimGit();
    const rels = Array.from({ length: 40 }, (_, i) => `src/f${i}.ts`);
    const texts = await readFilesAtHead(big, rels);
    for (const rel of rels) expect(texts.get(rel)).toContain('export const');
    // batch-check + batch; never one `cat-file blob` per file.
    expect(spawnsMatching(/^cat-file --batch-check/).length).toBe(1);
    expect(spawnsMatching(/^cat-file --batch$/).length).toBe(1);
    expect(spawnsMatching(/^cat-file blob/).length).toBe(0);
  });
});

describe('runPipeline --base reads the commit side through the batch adapter', () => {
  let repo: string;
  beforeAll(() => {
    repo = newRepo('pipe');
    write(repo, 'specode.yaml', 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n');
    for (let i = 0; i < 30; i++) {
      write(repo, `tests/s${i}.spec.ts`, `import { it, expect } from 'vitest';\nit('t${i}', () => { expect(1).toBe(1); });\n`);
    }
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'init']);
    for (let i = 0; i < 30; i++) {
      appendFileSync(join(repo, `tests/s${i}.spec.ts`), `it('t${i}b', () => { expect(2).toBe(2); });\n`);
    }
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'more tests']);
  });

  it('weakening scan sees every changed spec via the batch read, in bounded spawns', async () => {
    if (!POSIX) return; // needs a /bin/sh git shim
    shimGit();
    const p = await runPipeline({ cwd: repo, baseRef: 'HEAD~1', includeCardData: false });
    expect(p.specWeakening?.files).toHaveLength(30);
    for (const f of p.specWeakening?.files ?? []) {
      expect(f.assertionsAdded).toBe(1);
    }
    // ls-files + rev-parse + diff + batch-check + batch — never one spawn per spec file.
    expect(spawnsMatching(/^cat-file blob/).length).toBe(0);
    expect(spawnsMatching(/^cat-file /).length).toBeLessThanOrEqual(3);
  });
});
