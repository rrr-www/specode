/**
 * `git cat-file` batch reads: one `--batch-check` for object sizes, then
 * `--batch` in size-capped chunks so a single spawn never exceeds the output
 * cap. Shared by the spec-lock history (`stats`) and the post-image reads of
 * `--base` runs — where fetching every changed file used to cost one spawn
 * per file. Input goes on stdin, so argv stays small; a path containing a
 * newline cannot go through the line-delimited protocol and is read with a
 * dedicated spawn instead.
 * Always execFile('git', args, { shell: false }) with the pinned C locale.
 */

import { execFile } from 'node:child_process';
import { GIT_TIMEOUT_MS, GitError, gitEnv, showFileAtHead } from './git.js';
import { normalizeEol } from './fs.js';
import { packBlobChunks } from '../domain/stats.js';

const MAX_BUFFER = 64 * 1024 * 1024;
/** Leave headroom under `maxBuffer` for headers and the trailing LF per blob. */
const BATCH_CHUNK = 48 * 1024 * 1024;

/** Run git with `input` on stdin; resolves raw stdout bytes. */
export function runGitWithInput(
  cwd: string,
  args: readonly string[],
  input: string,
  opts: { readonly envExtra?: NodeJS.ProcessEnv } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...args],
      { cwd, shell: false, env: { ...gitEnv(), ...opts.envExtra }, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'buffer' },
      (err, stdout, stderr) => {
        if (err === null) {
          resolve(stdout);
          return;
        }
        const first = stderr.toString('utf8').split('\n').find((l) => l.trim() !== '') ?? err.message;
        reject(new GitError('GIT_FAILED', `git ${args[0] ?? ''} failed: ${first.trim()}`, stderr.toString('utf8')));
      },
    );
    // git exiting early closes stdin (EPIPE); the exit callback above reports it.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}

/** `cat-file --batch-check` output: each requested oid's byte size, or null when the object is not local. */
export function parseBatchCheck(out: string, count: number): (number | null)[] {
  const result: (number | null)[] = [];
  for (const line of out.split('\n')) {
    if (result.length >= count) break;
    if (line.trim() === '') continue;
    const fields = line.split(' ');
    const size = fields.length === 3 && fields[1] !== 'missing' ? Number(fields[2]) : NaN;
    result.push(Number.isSafeInteger(size) && size >= 0 ? size : null);
  }
  while (result.length < count) result.push(null);
  return result;
}

interface CatFileEntry {
  readonly blob: boolean;
  readonly text: string;
}

/**
 * Split `cat-file --batch` output into one entry per requested object:
 * the blob's UTF-8 text (empty blobs give ''), `blob: false` for a non-blob
 * object, null for a missing or unparseable one.
 */
function parseCatFileBatch(out: Buffer, count: number): (CatFileEntry | null)[] {
  const result: (CatFileEntry | null)[] = [];
  let pos = 0;
  while (result.length < count && pos < out.length) {
    const nl = out.indexOf(0x0a, pos);
    const header = out.toString('utf8', pos, nl < 0 ? out.length : nl).split(' ');
    if (nl < 0) break;
    const size = Number(header[2]);
    if (header.length !== 3 || !Number.isSafeInteger(size) || size < 0) {
      result.push(null); // `<name> missing` / `<name> ambiguous`
      pos = nl + 1;
      continue;
    }
    result.push({ blob: header[1] === 'blob', text: out.toString('utf8', nl + 1, nl + 1 + size) });
    pos = nl + 1 + size + 1;
  }
  while (result.length < count) result.push(null);
  return result;
}

/**
 * Split `cat-file --batch` output into one entry per requested object:
 * the blob's UTF-8 text, '' for an object that is not a blob, null for a
 * missing one.
 */
export function splitCatFileBatch(out: Buffer, count: number): (string | null)[] {
  return parseCatFileBatch(out, count).map((e) => (e === null ? null : e.blob ? e.text : ''));
}

export interface HeadReadOptions {
  /** Bytes one batch output may carry; smaller caps exercise the per-file fallback. */
  readonly chunkBytes?: number;
}

/**
 * HEAD content of every `rel` (cwd-relative, `HEAD:./<rel>`), LF-normalized.
 * Missing paths and non-blob objects (trees, gitlinks) are null — the same
 * outcome `cat-file blob` gave per file. Two spawns serve any number of
 * paths (batch-check, then one batch per size-capped chunk); paths that
 * cannot ride the batch protocol — a newline in the name, or a blob larger
 * than a chunk — get a dedicated spawn, so nothing becomes invisible.
 */
export async function readFilesAtHead(
  cwd: string,
  rels: readonly string[],
  opts: HeadReadOptions = {},
): Promise<Map<string, string | null>> {
  const chunkBytes = opts.chunkBytes ?? BATCH_CHUNK;
  const texts: (string | null)[] = rels.map(() => null);
  const revs = rels.map((rel) => (rel.includes('\n') ? null : `HEAD:./${rel}`));
  // A spawn-level failure used to degrade per file (showFileAtHead → null),
  // not reject the whole run; indices in `perFile` get that treatment.
  const perFile = new Set<number>();
  let sizes: (number | null)[];
  try {
    sizes = parseBatchCheck(
      (await runGitWithInput(cwd, ['cat-file', '--batch-check'], revs.map((r) => `${r ?? '-'}\n`).join(''))).toString('utf8'),
      rels.length,
    );
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
    sizes = rels.map(() => null);
    revs.forEach((r, i) => {
      if (r !== null) perFile.add(i);
    });
  }
  const batched = sizes.map((s, i) => (s !== null && s <= chunkBytes ? i : -1)).filter((i) => i >= 0);
  for (const chunk of packBlobChunks(batched.map((i) => sizes[i] ?? 0), chunkBytes)) {
    const idx = chunk.map((c) => batched[c] ?? -1).filter((i) => i >= 0);
    try {
      const out = await runGitWithInput(cwd, ['cat-file', '--batch'], idx.map((i) => `${revs[i] ?? ''}\n`).join(''));
      parseCatFileBatch(out, idx.length).forEach((e, j) => {
        const i = idx[j];
        if (i !== undefined && e !== null && e.blob) texts[i] = normalizeEol(e.text);
      });
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
      for (const i of idx) perFile.add(i);
    }
  }
  await Promise.all(
    rels.map(async (rel, i) => {
      // In-batch misses are final; names the protocol cannot carry,
      // oversized blobs and failed-chunk entries get a dedicated read.
      if (!perFile.has(i) && revs[i] !== null && (sizes[i] === null || (sizes[i] ?? 0) <= chunkBytes)) return;
      texts[i] = await showFileAtHead(cwd, rel);
    }),
  );
  return new Map(rels.map((rel, i) => [rel, texts[i] ?? null]));
}
