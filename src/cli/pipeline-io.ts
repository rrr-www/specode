/**
 * Pipeline I/O: coded errors, repo file listing, spec entries, and the
 * lock / mutation / evidence files (config loading: config-sources.ts). All paths are relative to the specode
 * root (the directory holding the config file).
 */

import { join } from 'node:path';
import picomatch from 'picomatch';
import { promises as fs } from 'node:fs';
import type { SpecodeConfig } from '../domain/config.js';
import { countTestsForPath, parseSpecLockManifestDetailed } from '../domain/spec-lock.js';
import type { SpecFileEntry, SpecLockManifest } from '../domain/spec-lock.js';
import { parseMutationReportFile } from '../domain/mutation.js';
import type { MutationReportFile } from '../domain/mutation.js';
import { parseEvidenceFileDetailed } from '../domain/evidence.js';
import type { EvidenceFile, ParsedEvidenceFile } from '../domain/evidence.js';
import { toPosixPath } from '../domain/types.js';
import type { PosixPath } from '../domain/types.js';
import { readStateFileCompat } from '../adapters/state-file.js';
import { existsSync } from 'node:fs';
import { listWorkingFiles } from '../adapters/git.js';
import { countLines, readRegularFile, sha256Hex, walkFiles } from '../adapters/fs.js';

import { LEGACY_CONFIG_FILE, LEGACY_LOCK_FILE, LEGACY_STATE_DIR } from '../domain/legacy.js';
export { LEGACY_CONFIG_FILE, LEGACY_LOCK_FILE };

export const LOCK_FILE = '.specode.lock.json';
export const CONFIG_FILE = 'specode.yaml';
export const MUTATION_REPORT_FILE = join('.specode', 'mutation.json');
export const EVIDENCE_FILE = join('.specode', 'evidence.json');

export interface PipelineIssue {
  readonly path: string;
  readonly message: string;
  readonly fix: string;
}

export class PipelineError extends Error {
  readonly issues: readonly PipelineIssue[];
  /** Machine-readable code (also the message prefix when set). */
  readonly code: string | undefined;
  /** POSIX path of the file at fault (e.g. the `--config` file), when known. */
  readonly file: string | undefined;
  constructor(message: string, issues: readonly PipelineIssue[] = [], code?: string, file?: string) {
    super(code === undefined ? message : `${code}: ${message}`);
    this.issues = issues;
    this.code = code;
    this.file = file;
  }
}

/**
 * Read a root-relative file. Missing and non-regular entries (directories,
 * gitlinks, embedded repos, symlinks leaving the root) yield null; an
 * unreadable file fails closed with a coded error instead of a raw EACCES.
 * `normalizeEol: false` returns the raw text for byte-exact hashing.
 */
export async function readRepoFile(root: string, rel: string, normalizeEol = true): Promise<string | null> {
  const r = await readRegularFile(join(root, rel), root, normalizeEol);
  if (r.kind === 'file') return r.content;
  if (r.kind === 'unreadable') {
    throw new PipelineError(`cannot read ${rel} (${r.reason})`, [
      {
        path: rel,
        message: `File is not readable (${r.reason}); an unreadable file cannot be verified, so the check cannot pass.`,
        fix: `Make ${rel} readable by the current user (e.g. \`chmod u+r ${rel}\`).`,
      },
    ], 'FILE_UNREADABLE');
  }
  return null;
}

/** Tracked + untracked (gitignore-aware) files; filesystem walk outside git. */
export interface RepoListing {
  readonly all: readonly PosixPath[];
  /** null when git listing failed (walk fallback in use). */
  readonly untracked: readonly PosixPath[] | null;
}

export async function listRepoFiles(root: string): Promise<RepoListing> {
  try {
    // A repo with zero commits has no tracked files yet, but its spec files
    // still need locking — hence untracked too. One tagged ls-files pass
    // keeps the fast path to a single spawn.
    const { tracked, untracked } = await listWorkingFiles(root);
    return { all: [...tracked, ...untracked], untracked };
  } catch {
    return { all: await walkFiles(root), untracked: null };
  }
}

/** Files matching specPath globs, from git or a filesystem walk fallback. */
export async function resolveSpecFiles(
  cwd: string,
  config: SpecodeConfig,
  listing?: RepoListing,
): Promise<PosixPath[]> {
  const all = (listing ?? (await listRepoFiles(cwd))).all;
  const isSpec = picomatch(config.specPaths, { dot: true });
  return [...new Set(all.filter((f) => isSpec(f)))].sort();
}

/**
 * Build hash/line/test-count entries for the given spec files (parallel
 * reads). `prefetched` supplies already-read worktree content — only pass
 * texts that came from the working tree, never a `--base` post-image read,
 * or the lock would hash the wrong side of the diff.
 */
export async function buildSpecEntries(
  cwd: string,
  files: readonly PosixPath[],
  prefetched?: ReadonlyMap<string, string>,
  locked?: SpecLockManifest,
): Promise<SpecFileEntry[]> {
  const entries = await Promise.all(
    files.map(async (f) => {
      const hit = prefetched?.get(f as string);
      const content = hit !== undefined ? hit : await readRepoFile(cwd, f);
      if (content === null) return null;
      const sha256 = sha256Hex(content);
      const certified = locked?.files[f as string];
      if (certified?.sha256 === sha256) {
        return {
          path: f,
          sha256,
          lines: certified.lines,
          ...(certified.testCount !== undefined ? { testCount: certified.testCount } : {}),
        };
      }
      const testCount = countTestsForPath(content, f);
      return {
        path: f,
        sha256,
        lines: countLines(content),
        ...(testCount !== undefined ? { testCount } : {}),
      };
    }),
  );
  return entries.filter((e): e is SpecFileEntry => e !== null);
}

export type ManifestState =
  | { readonly status: 'absent' }
  | { readonly status: 'ok'; readonly manifest: SpecLockManifest }
  | { readonly status: 'invalid'; readonly reason: string; readonly line?: number };

/** Distinguishes "no lock" from "a lock that is present but unusable". */
export async function loadManifestState(root: string): Promise<ManifestState> {
  const from = async (rel: string): Promise<ManifestState | 'missing'> => {
    const r = await readRegularFile(join(root, rel), root);
    if (r.kind === 'missing') return 'missing';
    if (r.kind === 'not_regular') return { status: 'invalid', reason: 'not a regular file' };
    if (r.kind === 'unreadable') return { status: 'invalid', reason: `unreadable: ${r.reason}` };
    const p = parseSpecLockManifestDetailed(r.content);
    if (p.ok) return { status: 'ok', manifest: p.manifest };
    return { status: 'invalid', reason: p.reason, ...(p.line !== undefined ? { line: p.line } : {}) };
  };
  const s = await from(LOCK_FILE);
  if (s !== 'missing') return s;
  // A codespec-era lock still certifies the spec files it pinned: the
  // upgrade keeps enforcing them instead of reporting "no lock".
  const legacy = await from(LEGACY_LOCK_FILE);
  return legacy === 'missing' ? { status: 'absent' } : legacy;
}

/** Valid manifest or null (absent and invalid alike) — for non-gating callers. */
export async function loadManifest(cwd: string): Promise<SpecLockManifest | null> {
  const s = await loadManifestState(cwd);
  return s.status === 'ok' ? s.manifest : null;
}

/** A `.specode` state file that was refused instead of read (symlink, special file, unreadable). */
export interface UnsafeStateFile {
  /** Root-relative POSIX path. */
  readonly path: string;
  readonly reason: string;
}

/**
 * Text of a `.specode/*.json` file, read without following symlinks (see
 * adapters/state-file.ts). An unsafe file yields null like an invalid one —
 * never its target's content — and is recorded in `unsafe` so the caller can
 * report it (STATE_FILE_UNSAFE) instead of treating it as merely absent.
 */
export function readStateText(root: string, rel: string, unsafe: UnsafeStateFile[] = []): string | null {
  const { path, read: r } = readStateFileCompat(root, rel);
  if (r.kind === 'unsafe') unsafe.push({ path: toPosixPath(path), reason: r.reason });
  return r.kind === 'file' ? r.content : null;
}

export async function loadMutationReport(cwd: string, unsafe?: UnsafeStateFile[]): Promise<MutationReportFile | null> {
  const text = readStateText(cwd, MUTATION_REPORT_FILE, unsafe);
  return text === null ? null : parseMutationReportFile(text);
}

/**
 * Mutated sources whose CURRENT content still matches the report's recorded
 * hashes — i.e. the bytes the mutants were generated from are still on disk.
 * The hashes cover the raw bytes `mutate` snapshotted, so the read must not
 * normalise line endings (a CRLF file would never match). A reverted or
 * edited file drops out, so commit-bound questions are never shown for code
 * that no longer exists.
 */
export async function verifyReportSources(
  root: string,
  sources: Readonly<Record<string, string>>,
): Promise<Set<string>> {
  const matches = new Set<string>();
  await Promise.all(
    Object.entries(sources).map(async ([p, hash]) => {
      const content = await readRepoFile(root, p, false);
      if (content !== null && sha256Hex(content) === hash) matches.add(p);
    }),
  );
  return matches;
}

/** Valid records plus the rejected ones (null when absent or refused); the gate reports both. */
export async function loadEvidenceDetailed(cwd: string, unsafe?: UnsafeStateFile[]): Promise<ParsedEvidenceFile | null> {
  const text = readStateText(cwd, EVIDENCE_FILE, unsafe);
  return text === null ? null : parseEvidenceFileDetailed(text);
}

export async function loadEvidence(cwd: string, unsafe?: UnsafeStateFile[]): Promise<EvidenceFile | null> {
  return (await loadEvidenceDetailed(cwd, unsafe))?.file ?? null;
}

/** fs.writeFile wrapper kept here so commands stay thin. */
export async function writeTextFile(path: string, content: string): Promise<void> {
  await fs.writeFile(path, content, 'utf8');
}

/**
 * True while the root still carries codespec-era files — the reason `ci`
 * keeps posting the legacy `codespec/verify` commit status: branch
 * protection may still require it until the migration is done. The state
 * directory counts too: a leftover `.codespec/` means the repo is still
 * mid-migration, and the extra context costs nothing.
 */
export function hasLegacyArtifacts(root: string): boolean {
  return [LEGACY_CONFIG_FILE, LEGACY_LOCK_FILE, LEGACY_STATE_DIR].some((f) => existsSync(join(root, f)));
}
