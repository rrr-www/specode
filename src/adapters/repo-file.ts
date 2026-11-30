/**
 * Read/write repo files WITHOUT following symlinks. Content that leaves the
 * machine (LLM prompts) or gets rewritten (remediation) must come from a
 * regular file that really lives inside the repository.
 */

import { closeSync, constants, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';

/**
 * Absolute path when `rel` is a relative path to a regular, non-symlink file
 * strictly inside `cwd`, reached without crossing any symlink. Absolute
 * `rel`, `..` escapes, and symlinked parents (even ones pointing back into
 * the repo — an alias would dodge path-based protection) all yield null.
 */
function regularRepoFile(cwd: string, rel: string): string | null {
  try {
    if (isAbsolute(rel)) return null;
    const root = realpathSync(cwd);
    const abs = resolve(root, rel);
    if (!abs.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) return null;
    if (!lstatSync(abs).isFile()) return null; // lstat: a symlink is never isFile()
    // Any symlinked parent directory moves the real path away from `abs`.
    return realpathSync(abs) === abs ? abs : null;
  } catch {
    return null;
  }
}

/**
 * Strict UTF-8: invalid bytes throw instead of becoming U+FFFD, and a BOM is
 * kept, so writing the decoded text back reproduces the original bytes.
 */
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * UTF-8 content, or null for missing files, symlinks, anything outside the
 * repo, and files that are not valid UTF-8 (Shift_JIS, Latin-1, binary):
 * a lossy decode would be written back by remediation and destroy the file.
 */
export function readRepoFileNoFollow(cwd: string, rel: string): string | null {
  const abs = regularRepoFile(cwd, rel);
  if (abs === null) return null;
  try {
    return STRICT_UTF8.decode(readFileSync(abs));
  } catch {
    return null;
  }
}

/** Overwrite an existing regular repo file; false (no write) for symlinks or outside paths. */
export function writeRepoFileNoFollow(cwd: string, rel: string, content: string): boolean {
  const abs = regularRepoFile(cwd, rel);
  if (abs === null) return false;
  try {
    // O_NOFOLLOW closes the check-then-write window: if `abs` was swapped for
    // a symlink after `regularRepoFile`, the open fails instead of following.
    const fd = openSync(abs, constants.O_WRONLY | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0));
    try {
      writeFileSync(fd, content, 'utf8');
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}
