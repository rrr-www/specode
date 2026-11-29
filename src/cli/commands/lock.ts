/**
 * `specode lock` — (re)generate .specode.lock.json over specPaths.
 * A no-op run (same files, no new --reason) leaves the lock byte-identical:
 * rewriting `lockedAt` would turn a no-op into a governance diff.
 */

import {
  buildSpecEntries,
  loadConfigSources,
  loadManifestState,
  resolveSpecFiles,
  LOCK_FILE,
  PipelineError,
} from '../pipeline.js';
import { optString } from '../args.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { errorOutcome } from '../errors.js';
import type { CliIssue } from '../errors.js';
import { createSpecLockManifest, serializeManifest } from '../../domain/spec-lock.js';
import type { SpecLockManifest } from '../../domain/spec-lock.js';
import { StateFileError, writeStateFile } from '../../adapters/state-file.js';

export interface LockResult {
  readonly path: string;
  readonly fileCount: number;
  readonly testTotal: number;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly reason: string;
  /**
   * True when a lock already on disk — `.specode.lock.json` or the
   * codespec-era `.codespec.lock.json` it was compared against — matched the
   * new manifest. This is about CONTENT, not about whether a file was
   * written: a matching legacy lock still produces a new `.specode.lock.json`
   * when none exists.
   */
  readonly unchanged: boolean;
}

function sameFiles(a: SpecLockManifest['files'], b: SpecLockManifest['files']): boolean {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/**
 * Write the lock WITHOUT following a symlink: a PR can commit the lock as a
 * link to a source file, and `check` tells the reviewer to run `specode lock`.
 */
function writeLock(root: string, text: string): void {
  try {
    writeStateFile(root, LOCK_FILE, text);
  } catch (e) {
    const reason =
      e instanceof StateFileError
        ? e.reason
        : typeof e === 'object' && e !== null && 'code' in e
          ? String(e.code)
          : String(e);
    throw new PipelineError(`cannot write ${LOCK_FILE} (${reason})`, [
      {
        path: LOCK_FILE,
        message: `The lock file could not be written (${reason}).`,
        fix: `Make ${LOCK_FILE} a writable regular file.`,
      },
    ], 'LOCK_WRITE_FAILED');
  }
}

export async function cmdLock(
  options: Record<string, string | boolean | undefined>,
): Promise<{
  result?: LockResult;
  error?: string;
  /** Machine code of a coded pipeline error (e.g. LOCK_WRITE_FAILED). */
  code?: string;
  issues?: readonly CliIssue[];
  gitError?: string;
}> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  try {
    const { config, root } = await loadConfigSources(cwd, optString(options, 'config'));
    const [specFiles, prevState] = await Promise.all([resolveSpecFiles(root, config), loadManifestState(root)]);
    const entries = await buildSpecEntries(root, specFiles);
    const prev = prevState.status === 'ok' ? prevState.manifest : null;
    const reasonOpt = optString(options, 'reason');

    const fresh = createSpecLockManifest(entries, {
      lockedAt: new Date().toISOString(),
      ...(reasonOpt !== undefined && reasonOpt !== '' ? { reason: reasonOpt } : {}),
    });
    const unchanged =
      prev !== null && sameFiles(prev.files, fresh.files) && (reasonOpt === undefined || reasonOpt === prev.reason);

    // A re-lock that changes the pinned contract needs its audit trail. The
    // first lock (no valid previous manifest) is the bootstrap and exempt, as
    // is a no-op run; everything else must say WHY the contract moves.
    if (prev !== null && !unchanged && (reasonOpt === undefined || reasonOpt.trim() === '')) {
      return {
        error: 'Re-locking changed spec files requires `--reason`.',
        code: 'LOCK_REASON_REQUIRED',
        issues: [
          {
            path: LOCK_FILE,
            message:
              'The lock pins the spec contract; a re-lock that moves it without a reason leaves no audit trail, so nobody can tell later whether the change was intended.',
            fix: 'Re-run `specode lock --reason "<why>"` describing the spec change.',
          },
        ],
      };
    }

    const manifest = unchanged && prev !== null ? prev : fresh;
    // An unchanged verdict against a codespec-era lock still writes: the
    // legacy file satisfied the comparison, but only .specode.lock.json
    // keeps the specs pinned once the migration removes it.
    if (!unchanged || !existsSync(join(root, LOCK_FILE))) writeLock(root, serializeManifest(manifest));

    const prevPaths = new Set(Object.keys(prev?.files ?? {}));
    const nextPaths = new Set(Object.keys(manifest.files));
    const added = [...nextPaths].filter((p) => !prevPaths.has(p)).sort();
    const removed = [...prevPaths].filter((p) => !nextPaths.has(p)).sort();
    const changed = [...nextPaths]
      .filter((p) => prevPaths.has(p) && prev?.files[p]?.sha256 !== manifest.files[p]?.sha256)
      .sort();

    return {
      result: {
        path: LOCK_FILE,
        fileCount: entries.length,
        testTotal: entries.reduce((n, e) => n + (e.testCount ?? 0), 0),
        added,
        removed,
        changed,
        reason: manifest.reason,
        unchanged,
      },
    };
  } catch (e) {
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
