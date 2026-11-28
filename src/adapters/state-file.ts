/**
 * Read/write specode's own state and report files (`.specode/*.json`)
 * WITHOUT following symlinks. A PR can commit `.specode/remediate.json` as a
 * link to a CI workflow; writing "through" it would rewrite the workflow.
 * So the file and every directory between it and the specode root must be
 * real (non-symlink) entries: the file a regular file or absent, the
 * directories real directories or absent (they are created). The final open
 * uses O_NOFOLLOW, so a link swapped in after the check is refused as well.
 */

import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { legacyStatePath } from '../domain/legacy.js';

export type StateFileErrorCode = 'STATE_FILE_UNSAFE' | 'STATE_FILE_UNWRITABLE';

export class StateFileError extends Error {
  readonly code: StateFileErrorCode;
  /** Root-relative POSIX path of the state file. */
  readonly rel: string;
  readonly reason: string;
  constructor(code: StateFileErrorCode, rel: string, reason: string) {
    super(`${rel}: ${reason}`);
    this.name = 'StateFileError';
    this.code = code;
    this.rel = rel;
    this.reason = reason;
  }
}

export type StateFileRead =
  | { readonly kind: 'file'; readonly content: string }
  | { readonly kind: 'missing' }
  /** Symlink, non-regular entry, or a path that leaves the root — never read. */
  | { readonly kind: 'unsafe'; readonly reason: string };

const posix = (p: string): string => p.split(sep).join('/');

function errCode(e: unknown): string {
  return typeof e === 'object' && e !== null && 'code' in e ? String(e.code) : String(e);
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (e) {
    if (errCode(e) === 'ENOENT') return null;
    throw e;
  }
}

type Inspection =
  | { readonly ok: true; readonly abs: string; readonly exists: boolean }
  | { readonly ok: false; readonly reason: string };

/** Walk root → file with lstat only; any symlink or wrong entry type is unsafe. */
function inspect(root: string, rel: string): Inspection {
  const segs = rel.split(/[\\/]/).filter((s) => s !== '' && s !== '.');
  if (isAbsolute(rel) || segs.length === 0 || segs.includes('..')) {
    return { ok: false, reason: 'the path leaves the specode root' };
  }
  try {
    let cur = realpathSync(root);
    for (const [i, seg] of segs.entries()) {
      cur = join(cur, seg);
      const st = lstatOrNull(cur);
      const leaf = i === segs.length - 1;
      const name = posix(segs.slice(0, i + 1).join('/'));
      if (st === null) return { ok: true, abs: join(cur, ...segs.slice(i + 1)), exists: false };
      if (st.isSymbolicLink()) return { ok: false, reason: `${name} is a symbolic link` };
      if (leaf && !st.isFile()) return { ok: false, reason: `${name} is not a regular file` };
      if (!leaf && !st.isDirectory()) return { ok: false, reason: `${name} is not a directory` };
    }
    return { ok: true, abs: cur, exists: true };
  } catch (e) {
    return { ok: false, reason: `cannot inspect the path (${errCode(e)})` };
  }
}

/** Why `rel` cannot be used as a state file, or null when it is safe (present or absent). */
export function stateFileProblem(root: string, rel: string): string | null {
  const i = inspect(root, rel);
  return i.ok ? null : i.reason;
}

/**
 * `readStateFile` with upgrade compatibility: when `rel` is missing, its
 * codespec-era `.codespec/` twin is tried once. An unsafe new path fails
 * closed without reaching for the legacy file. `path` reports which file the
 * result belongs to, so warnings name the file actually read.
 */
export function readStateFileCompat(root: string, rel: string): { readonly path: string; readonly read: StateFileRead } {
  const r = readStateFile(root, rel);
  if (r.kind !== 'missing') return { path: rel, read: r };
  const legacy = legacyStatePath(rel);
  if (legacy === null) return { path: rel, read: r };
  const lr = readStateFile(root, legacy);
  return lr.kind === 'missing' ? { path: rel, read: r } : { path: legacy, read: lr };
}

/** UTF-8 content of a regular state file; never follows a symlink. */
export function readStateFile(root: string, rel: string): StateFileRead {
  const i = inspect(root, rel);
  if (!i.ok) return { kind: 'unsafe', reason: i.reason };
  if (!i.exists) return { kind: 'missing' };
  let fd: number | undefined;
  try {
    fd = openSync(i.abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    return { kind: 'file', content: readFileSync(fd, 'utf8') };
  } catch (e) {
    return { kind: 'unsafe', reason: `cannot read the file (${errCode(e)})` };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Create or overwrite a state file (parent directories are created). Throws
 * StateFileError — STATE_FILE_UNSAFE for a symlink / non-regular entry / path
 * outside the root, STATE_FILE_UNWRITABLE for an I/O failure — and writes
 * nothing in that case.
 */
export function writeStateFile(root: string, rel: string, content: string): void {
  const relPosix = posix(rel);
  const first = inspect(root, rel);
  if (!first.ok) throw new StateFileError('STATE_FILE_UNSAFE', relPosix, first.reason);
  let fd: number | undefined;
  try {
    mkdirSync(dirname(first.abs), { recursive: true });
    // Re-inspect: the directories now exist and must still be real ones.
    const again = inspect(root, rel);
    if (!again.ok) throw new StateFileError('STATE_FILE_UNSAFE', relPosix, again.reason);
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);
    fd = openSync(again.abs, flags, 0o644);
    writeFileSync(fd, content, 'utf8');
  } catch (e) {
    if (e instanceof StateFileError) throw e;
    const code = errCode(e);
    if (code === 'ELOOP') throw new StateFileError('STATE_FILE_UNSAFE', relPosix, `${relPosix} is a symbolic link`);
    throw new StateFileError('STATE_FILE_UNWRITABLE', relPosix, `cannot write the file (${code})`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
