/**
 * The one way commands read and write `.specode/*.json` state and reports:
 * regular files below the specode root only (see adapters/state-file.ts).
 * A symlinked file or `.specode` directory becomes a coded failure
 * (STATE_FILE_UNSAFE) with path, Why and Fix instead of a redirected write.
 */

import { join, relative, resolve } from 'node:path';
import { StateFileError, readStateFileCompat, stateFileProblem, writeStateFile } from '../../adapters/state-file.js';
import type { StateFileErrorCode } from '../../adapters/state-file.js';
import { toPosixPath } from '../../domain/types.js';
import { PipelineError } from '../pipeline.js';
import type { UnsafeStateFile } from '../pipeline.js';
import { sanitize } from '../formatter.js';

function refusal(code: StateFileErrorCode, rel: string, reason: string): PipelineError {
  const path = toPosixPath(rel) as string;
  if (code === 'STATE_FILE_UNWRITABLE') {
    return new PipelineError(`cannot write ${path}: ${reason}`, [
      {
        path,
        message: 'specode persists its state and reports below .specode/; the file could not be written, so the result of this run was not saved.',
        fix: `Make ${path} and its directory writable by the current user, then re-run the command.`,
      },
    ], code);
  }
  return new PipelineError(`refusing to use ${path}: ${reason}; nothing was read from or written to it`, [
    {
      path,
      message: 'specode only reads and writes its state through regular files below the specode root; a symlink or special file there would redirect the write onto another file (for example a CI workflow).',
      fix: `Delete ${path} (and make sure .specode is a real directory, not a link), then re-run the command.`,
    },
  ], code);
}

/** Coded warning for a state file a reader refused (it is then handled like an invalid file, never like an absent one). */
export function unsafeStateWarning(u: UnsafeStateFile): { code: 'STATE_FILE_UNSAFE'; message: string; why: string; fix: string } {
  return {
    code: 'STATE_FILE_UNSAFE',
    message: `${sanitize(u.path)} was not read (${u.reason})`,
    why: 'specode only reads its state through regular files below the specode root; a symlink or special file there could stand in for another file, so it is handled as an invalid state file.',
    fix: `Delete ${sanitize(u.path)} (and make sure .specode is a real directory, not a link).`,
  };
}

/** The same warning as one stderr line, for commands without a warnings list. */
export function printUnsafeState(files: readonly UnsafeStateFile[]): void {
  for (const w of files.map(unsafeStateWarning)) process.stderr.write(`warning: ${w.code}: ${w.message} — Fix: ${w.fix}\n`);
}

/** Throw STATE_FILE_UNSAFE now — before any expensive or billed work — if `rel` could not be written safely. */
export function assertStateFileSafe(root: string, rel: string): void {
  const problem = stateFileProblem(root, rel);
  if (problem !== null) throw refusal('STATE_FILE_UNSAFE', rel, problem);
}

/** Text of a state file (or its codespec-era `.codespec/` twin), null when absent. Throws STATE_FILE_UNSAFE instead of following a link. */
export function loadStateText(root: string, rel: string): string | null {
  const { path, read: r } = readStateFileCompat(root, rel);
  if (r.kind === 'unsafe') throw refusal('STATE_FILE_UNSAFE', path, r.reason);
  return r.kind === 'file' ? r.content : null;
}

/** Pretty-printed JSON + trailing newline, written without following links. */
export function saveStateJson(root: string, rel: string, value: unknown): void {
  try {
    writeStateFile(root, rel, `${JSON.stringify(value, null, 2)}\n`);
  } catch (e) {
    if (e instanceof StateFileError) throw refusal(e.code, rel, e.reason);
    throw e;
  }
}

/**
 * Where a report below `root` was written, as the user's shell sees it:
 * relative to the CLI cwd (`--cwd` or the process cwd), POSIX separators.
 * Equals `rel` whenever the specode root is the cwd.
 */
export function writtenPath(cwd: string, root: string, rel: string): string {
  return toPosixPath(relative(resolve(cwd), join(root, rel))) as string;
}
