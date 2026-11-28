/**
 * `specode init --with-hooks`: add the Stop hook to `.claude/settings.json`.
 * The merge itself is pure (domain/agent-settings.ts); this file only reads
 * the file with the loader's guards and writes the merged text back.
 */

import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { readRegularFile } from '../../adapters/fs.js';
import { mergeStopHook } from '../../domain/agent-settings.js';
import { SETTINGS_FILE, hookMigration, settingsInvalid } from '../hook-text.js';

function errCode(e: unknown): string {
  return typeof e === 'object' && e !== null && 'code' in e ? String(e.code) : '';
}
import type { InitWarning } from '../hook-text.js';

export type StopHookInstall =
  | { readonly kind: 'written'; readonly warning?: InitWarning }
  | { readonly kind: 'skipped'; readonly warning?: InitWarning }
  | { readonly kind: 'refused'; readonly warning: InitWarning };

export async function installStopHook(cwd: string): Promise<StopHookInstall> {
  const path = join(cwd, SETTINGS_FILE);
  const read = await readRegularFile(path, cwd);
  if (read.kind !== 'file' && read.kind !== 'missing') {
    // A directory, FIFO, out-of-root symlink or unreadable file is never written through.
    const reason = read.kind === 'unreadable' ? `cannot be read (${read.reason})` : 'is not a regular file inside the repository';
    return { kind: 'refused', warning: settingsInvalid(reason) };
  }
  const merged = mergeStopHook(read.kind === 'file' ? read.content : null);
  if (merged.kind === 'present') {
    return merged.advice !== undefined ? { kind: 'skipped', warning: hookMigration(merged.advice) } : { kind: 'skipped' };
  }
  if (merged.kind === 'invalid') return { kind: 'refused', warning: settingsInvalid(merged.reason) };
  // readRegularFile guards the leaf when it exists; a missing leaf still lets
  // `writeFile` follow a `.claude` symlink out of the repo, so the parent is
  // verified before any write: a `.claude` link or non-directory is refused,
  // wherever it points (CWE-59).
  const dir = join(cwd, '.claude');
  const st = await fs.lstat(dir).catch((e) => (errCode(e) === 'ENOENT' ? null : e));
  if (st instanceof Error) {
    return { kind: 'refused', warning: settingsInvalid(`the .claude directory cannot be inspected (${errCode(st)})`) };
  }
  if (st !== null && (st.isSymbolicLink() || !st.isDirectory())) {
    return { kind: 'refused', warning: settingsInvalid('the .claude directory is a link or a non-directory file') };
  }
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path, merged.content, 'utf8');
  return merged.advice !== undefined ? { kind: 'written', warning: hookMigration(merged.advice) } : { kind: 'written' };
}

/** Install the hook, recording the file as written or skipped; returns any warning. */
export async function addStopHook(cwd: string, written: string[], skipped: string[]): Promise<InitWarning[]> {
  const hook = await installStopHook(cwd);
  (hook.kind === 'written' ? written : skipped).push(SETTINGS_FILE);
  return hook.warning !== undefined ? [hook.warning] : [];
}
