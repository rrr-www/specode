/**
 * Thin filesystem adapter: LF normalization, POSIX paths, sha256, walking.
 */

import { promises as fs } from 'node:fs';
import type { Stats } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { toPosixPath } from '../domain/types.js';
import type { PosixPath } from '../domain/types.js';

export function normalizeEol(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export async function readFileNormalized(path: string): Promise<string> {
  return normalizeEol(await fs.readFile(path, 'utf8'));
}

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.access(path);
    return true;
  } catch {
    return false;
  }
}

export type FileRead =
  | { readonly kind: 'file'; readonly content: string }
  | { readonly kind: 'missing' }
  /** Directory, submodule gitlink, socket, or a path that resolves outside `root`. */
  | { readonly kind: 'not_regular' }
  | { readonly kind: 'unreadable'; readonly reason: string };

function errCode(e: unknown): string {
  return typeof e === 'object' && e !== null && 'code' in e ? String(e.code) : '';
}

/**
 * One `realpath` resolution of a specode root per process — every guarded
 * read needs the resolved root for the escape check, and a lock run reads
 * hundreds of files under the same root.
 */
const realRootCache = new Map<string, Promise<string>>();

function realpathRoot(root: string): Promise<string> {
  const hit = realRootCache.get(root);
  if (hit !== undefined) return hit;
  const p = fs.realpath(root).catch((e: unknown) => {
    realRootCache.delete(root);
    throw e;
  });
  realRootCache.set(root, p);
  return p;
}

/**
 * Outside means the first relative segment IS `..` (or the path is on another
 * drive). A name that merely starts with dots — `..evil.ts`, `..dir/a.ts` —
 * is inside.
 */
function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Read a regular file (LF-normalized unless `normalize` is false) without
 * crashing on what a repo can contain: directories (gitlinks, embedded
 * repos, dir symlinks) and paths resolving outside `root` — through a
 * symlink at the leaf or in any parent directory — are `not_regular`;
 * EACCES and friends become `unreadable` so callers can report a coded
 * error instead of a raw stack. `normalize: false` returns the raw text —
 * for byte-exact comparisons, e.g. hashing what `mutate` snapshotted.
 */
export async function readRegularFile(path: string, root: string, normalize = true): Promise<FileRead> {
  let st;
  try {
    st = await fs.lstat(path);
  } catch (e) {
    const code = errCode(e);
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
    return { kind: 'unreadable', reason: code || String(e) };
  }
  if (!st.isSymbolicLink() && !st.isFile()) return { kind: 'not_regular' };
  let real: string;
  try {
    const [resolved, realRoot] = await Promise.all([fs.realpath(path), realpathRoot(root)]);
    if (!isWithin(realRoot, resolved)) return { kind: 'not_regular' };
    if (st.isSymbolicLink() && !(await fs.stat(resolved)).isFile()) return { kind: 'not_regular' };
    real = resolved;
  } catch (e) {
    if (st.isSymbolicLink()) return { kind: 'not_regular' }; // dangling link
    return { kind: 'unreadable', reason: errCode(e) || String(e) };
  }
  try {
    // Read the resolved path, so a link swapped in after the check cannot redirect the read.
    return { kind: 'file', content: normalize ? await readFileNormalized(real) : await fs.readFile(real, 'utf8') };
  } catch (e) {
    return { kind: 'unreadable', reason: errCode(e) || String(e) };
  }
}

/** lstat without throwing: null for any failure (missing, unreadable, races). */
export async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await fs.lstat(path);
  } catch {
    return null;
  }
}

/** Up to `limit` leading bytes of `path`; null when it cannot be opened. */
export async function readFilePrefix(path: string, limit: number): Promise<Buffer | null> {
  try {
    const fh = await fs.open(path, 'r');
    try {
      const buf = Buffer.alloc(limit);
      const { bytesRead } = await fh.read(buf, 0, limit, 0);
      return buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

const MAX_SYMLINK_HOPS = 40;

/**
 * Every in-root hop on the way from `path` to the file it finally names:
 * each symlink crossed (leaf, intermediate link of a chain, or a parent
 * directory link — at any depth) plus the final target, root-relative POSIX.
 * Re-pointing any of them changes what `path` reads. Hops outside `root` are
 * skipped; a cycle or a dangling link ends the walk with what was seen.
 */
export async function symlinkHops(path: string, root: string): Promise<PosixPath[]> {
  let realRoot: string;
  try {
    realRoot = await realpathRoot(root);
  } catch {
    return [];
  }
  const hops: PosixPath[] = [];
  const record = (abs: string): void => {
    if (isWithin(realRoot, abs) && abs !== realRoot) hops.push(toPosixPath(relative(realRoot, abs).split(sep).join('/')));
  };
  let pending = resolve(path);
  for (let jumps = 0; jumps <= MAX_SYMLINK_HOPS; jumps++) {
    const top = parse(pending).root;
    const parts = pending.slice(top.length).split(sep).filter((p) => p !== '');
    let cur = top;
    let redirected = false;
    for (let i = 0; i < parts.length; i++) {
      const next = join(cur, parts[i] ?? '');
      try {
        if ((await fs.lstat(next)).isSymbolicLink()) {
          record(next);
          pending = resolve(cur, await fs.readlink(next), ...parts.slice(i + 1));
          redirected = true;
          break;
        }
      } catch {
        return hops;
      }
      cur = next;
    }
    if (!redirected) {
      record(cur);
      return hops;
    }
  }
  return hops;
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory();
  } catch {
    return false;
  }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', '.next', '.venv', 'venv', '__pycache__']);

/** Recursively list files under root as POSIX paths relative to root. */
export async function walkFiles(root: string): Promise<PosixPath[]> {
  const out: PosixPath[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(full);
      } else if (e.isFile()) {
        out.push(toPosixPath(relative(root, full).split(sep).join('/')));
      }
    }
  }
  await walk(root);
  return out.sort();
}
