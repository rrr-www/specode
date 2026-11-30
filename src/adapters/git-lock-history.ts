/**
 * Spec-lock history for `specode stats`: one `git log --raw` of the lock
 * file (metadata plus the post-image blob oid per commit), one
 * `cat-file --batch-check` for object sizes, then `cat-file --batch`
 * chunked so a single spawn never exceeds the output cap. Blobs a partial
 * clone has not fetched stay `unavailable` — every spawn runs with
 * `GIT_NO_LAZY_FETCH=1`, so stats never reaches the network.
 * Always execFile('git', args, { shell: false }) with the pinned C locale.
 */

import { runGit } from './git.js';
import { runGitWithInput, parseBatchCheck, splitCatFileBatch } from './git-cat-file.js';
import { LOCK_LOG_FORMAT, packBlobChunks, parseLockLog, parseLockVersion } from '../domain/stats.js';
import type { LockLogEntry, LockVersion } from '../domain/stats.js';

/** Leave headroom under `maxBuffer` for headers and the trailing LF per blob. */
const BATCH_CHUNK = 48 * 1024 * 1024;

/** Stats-only environment: never let git fetch missing objects from a remote. */
const NO_LAZY_FETCH: NodeJS.ProcessEnv = { GIT_NO_LAZY_FETCH: '1' };

/** First-parent `git log --raw` of the lock path(s) below `cwd`, newest first; `since` goes to git as one `--since=` argv element. */
export async function getFileLog(
  cwd: string,
  files: readonly string[],
  opts: { readonly max: number; readonly since: string | null },
): Promise<{ readonly entries: readonly LockLogEntry[]; readonly truncated: boolean }> {
  // Parsed entries can shrink below the fetched count — a commit that only
  // cleans up a legacy lock name is dropped — so keep widening the window
  // until `max` valid entries are collected or the history runs out.
  let limit = opts.max;
  for (;;) {
    const out = await runGit(
      cwd,
      [
        '-c',
        'core.quotepath=false',
        'log',
        '--no-show-signature',
        '--no-color',
        // One line of lock versions: deltas compare a version with its mainline predecessor, never across branches.
        '--first-parent',
        `--max-count=${limit}`,
        `--format=${LOCK_LOG_FORMAT}`,
        '--raw',
        // `log.showRoot=false` in user config would silently drop the first
        // lock commit; --root pins the behaviour like the rest of this argv.
        '--root',
        ...(opts.since !== null ? [`--since=${opts.since}`] : []),
        'HEAD',
        '--',
        ...files,
      ],
      { envExtra: NO_LAZY_FETCH },
    );
    const fetched = (out.match(/\x1e/g) ?? []).length;
    const entries = parseLockLog(out, files);
    if (fetched < limit) return { entries: entries.slice(0, opts.max), truncated: entries.length > opts.max };
    if (entries.length > opts.max) return { entries: entries.slice(0, opts.max), truncated: true };
    if (entries.length === opts.max) {
      // Exactly at the cap — peek one commit further to learn whether the
      // window cut the history or reached its end.
      limit = fetched + 1;
      continue;
    }
    limit = fetched + (opts.max - entries.length);
  }
}

export { parseBatchCheck, splitCatFileBatch } from './git-cat-file.js';

/**
 * The lock's `LockVersion` at each `git log --raw` entry, in order: the
 * manifest text where the blob is local, `deleted` where the commit removed
 * the lock, `unavailable` where the blob is not in the local object store
 * (a partial clone with lazy fetch disabled) or is bigger than one batch.
 * Objects are fetched in size-capped chunks, so a large history never
 * exceeds one spawn's output cap.
 */
export async function readLockVersions(cwd: string, entries: readonly LockLogEntry[]): Promise<LockVersion[]> {
  const wanted = entries.map((e) => (e.deleted || e.blobOid === null ? null : e.blobOid));
  if (wanted.every((o) => o === null)) return entries.map(() => ({ kind: 'deleted' }));
  const sizes = parseBatchCheck(
    (await runGitWithInput(cwd, ['cat-file', '--batch-check'], wanted.map((o) => `${o ?? '-'}\n`).join(''), { envExtra: NO_LAZY_FETCH })).toString('utf8'),
    wanted.length,
  );
  const present = sizes.map((s, i) => (s !== null && s <= BATCH_CHUNK ? i : -1)).filter((i) => i >= 0);
  const texts: (string | null)[] = wanted.map(() => null);
  for (const chunk of packBlobChunks(present.map((i) => sizes[i] ?? 0), BATCH_CHUNK)) {
    const idx = chunk.map((c) => present[c] ?? -1).filter((i) => i >= 0);
    const out = await runGitWithInput(cwd, ['cat-file', '--batch'], idx.map((i) => `${wanted[i] ?? ''}\n`).join(''), { envExtra: NO_LAZY_FETCH });
    const split = splitCatFileBatch(out, idx.length);
    idx.forEach((i, j) => {
      texts[i] = split[j] ?? null;
    });
  }
  return entries.map((e, i) => {
    if (e.deleted || e.blobOid === null) return { kind: 'deleted' } as const;
    const text = texts[i] ?? null;
    return text === null ? ({ kind: 'unavailable' } as const) : parseLockVersion(text);
  });
}
