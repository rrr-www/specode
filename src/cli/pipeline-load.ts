/**
 * Input loading for the shared check pipeline (pipeline.ts): config → git
 * diff → repo listing → manifest/state files → the post-image texts the
 * checks need. Every path is relative to the specode root (the config
 * file's directory). Reads run concurrently; git spawns are shared between
 * consumers (ls-files feeds spec lock, the untracked scan and --all
 * boundaries).
 */

import picomatch from 'picomatch';
import { specGlobs } from '../domain/config.js';
import type { SpecodeConfig } from '../domain/config.js';
import type { ParsedDiff } from '../domain/diff-parser.js';
import { dialectForPath, languageOfDialect } from '../domain/types.js';
import type { PosixPath } from '../domain/types.js';
import type { CommitSha } from '../domain/sha-discipline.js';
import type { MutationReportFile } from '../domain/mutation.js';
import {
  listRepoFiles,
  loadEvidenceDetailed,
  loadManifestState,
  loadMutationReport,
  readRepoFile,
  resolveSpecFiles,
} from './pipeline-io.js';
import type { ManifestState, UnsafeStateFile } from './pipeline-io.js';
import { loadConfigSources } from './config-sources.js';
import { readFilesAtHead } from '../adapters/git-cat-file.js';
import { collectDiff } from './pipeline-diff.js';
import { assertBaseRef } from './pipeline-guards.js';
import type { PipelineOptions } from './pipeline.js';

export type { ManifestState, UnsafeStateFile } from './pipeline-io.js';

export function specMatcher(config: SpecodeConfig): (p: PosixPath) => boolean {
  const isSpec = picomatch([...specGlobs(config)], { dot: true });
  return (p) => isSpec(p);
}

/** Everything runPipeline reads before the checks run. */
export interface PipelineInputs {
  readonly config: SpecodeConfig;
  /** Specode root (directory of the config file). */
  readonly root: string;
  /** Extra paths governance watches (from the loaded config sources). */
  readonly governancePaths: readonly string[];
  readonly withCard: boolean;
  readonly isSpec: (p: PosixPath) => boolean;
  readonly listing: Awaited<ReturnType<typeof listRepoFiles>>;
  readonly diff: ParsedDiff;
  readonly headSha: CommitSha | null;
  /** Every path the diff touched (files plus renames' old side). */
  readonly touchedPaths: readonly PosixPath[];
  /** Which side the added-line numbers of `diff` refer to. */
  readonly postImage: 'commit' | 'worktree';
  readonly specFiles: readonly PosixPath[];
  readonly manifestState: ManifestState;
  readonly mutationReport: MutationReportFile | null;
  readonly evidence: Awaited<ReturnType<typeof loadEvidenceDetailed>>;
  /** `.specode` state files that were refused, not read (symlink / special file): treated as invalid. */
  readonly unsafeStateFiles: readonly UnsafeStateFile[];
  /** Whole post-image text of every changed spec file (weakening / test names lex it). */
  readonly specTexts: ReadonlyMap<string, string>;
  /** Post-image text of a path: HEAD blobs for a `base...HEAD` diff, worktree reads otherwise. */
  readonly readPost: (p: PosixPath) => Promise<string | null>;
}

export async function loadPipelineInputs(opts: PipelineOptions): Promise<PipelineInputs> {
  assertBaseRef(opts.baseRef);
  const { config, root, governancePaths } = opts.sources ?? (await loadConfigSources(opts.cwd, opts.configPath));
  const withCard = opts.includeCardData !== false;
  const isSpec = specMatcher(config);
  const escapeLanguages = config.escapeHatches.languages;
  // An untracked file's bytes matter only where its lines feed a check: the
  // escape-hatch scan (an enabled dialect) or the spec side. On the card
  // path every added line is rendered or analyzed, so everything is read.
  const untrackedContent = withCard
    ? undefined
    : (p: PosixPath): boolean => {
        if (isSpec(p)) return true;
        const dialect = dialectForPath(p);
        return dialect !== null && (escapeLanguages === 'auto' || escapeLanguages.includes(languageOfDialect(dialect)));
      };
  // git spawns: ls-files (shared by spec lock, untracked scan and --all
  // boundaries), rev-parse (prefix + HEAD), diff. Reads run concurrently.
  const listingP = listRepoFiles(root);
  const unsafeStateFiles: UnsafeStateFile[] = [];
  const [listing, collected, specFiles, manifestState, mutationReport, evidence] = await Promise.all([
    listingP,
    collectDiff(root, opts.baseRef, listingP.then((l) => l.untracked), {
      worktree: opts.includeWorktree === true,
      ...(untrackedContent !== undefined ? { untrackedContent } : {}),
    }),
    listingP.then((l) => resolveSpecFiles(root, config, l)),
    loadManifestState(root),
    withCard ? loadMutationReport(root, unsafeStateFiles) : Promise.resolve(null),
    withCard || config.evidence.required.length > 0 ? loadEvidenceDetailed(root, unsafeStateFiles) : Promise.resolve(null),
  ]);
  const { diff, headSha } = collected;
  // Read the side the diff's added-line numbers refer to: HEAD for a
  // `base...HEAD` diff (uncommitted edits would shift every line number and
  // corrupt the weakening scan and citation checks), the worktree otherwise.
  // The commit side is fetched in one `cat-file --batch` round trip instead
  // of one spawn per file; the map also dedupes the spec-text and line-count
  // consumers, so each HEAD blob is read once.
  const postPaths = new Set<string>();
  if (collected.postImage === 'commit') {
    for (const f of diff.files) {
      if (f.status === 'deleted') continue;
      if (withCard || isSpec(f.path) || (f.oldPath !== undefined && isSpec(f.oldPath))) postPaths.add(f.path as string);
    }
  }
  const headTexts = collected.postImage === 'commit' ? await readFilesAtHead(root, [...postPaths]) : undefined;
  const readPost =
    headTexts === undefined
      ? (p: PosixPath) => readRepoFile(root, p)
      : (p: PosixPath) => Promise.resolve(headTexts.get(p as string) ?? null);
  // Changed spec files are read whole (skipped when deleted) from the diff's
  // post-image side: the weakening scan and the added-name extraction lex the
  // file, so a comment or string that began before the changed lines is still
  // seen correctly.
  const specTexts = new Map<string, string>();
  await Promise.all(
    diff.files
      .filter((f) => f.status !== 'deleted' && (isSpec(f.path) || (f.oldPath !== undefined && isSpec(f.oldPath))))
      .map(async (f) => {
        const text = await readPost(f.path);
        if (text !== null) specTexts.set(f.path as string, text);
      }),
  );
  return {
    config,
    root,
    governancePaths,
    withCard,
    isSpec,
    listing,
    diff,
    headSha,
    touchedPaths: collected.touchedPaths,
    postImage: collected.postImage,
    specFiles,
    manifestState,
    mutationReport,
    evidence,
    unsafeStateFiles,
    specTexts,
    readPost,
  };
}
