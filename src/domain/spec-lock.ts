/**
 * Spec Lock: SHA-256 manifest for spec files (.specode.lock.json) and
 * tamper/modification detection. Pure module — hashing happens in adapters.
 */

import { z } from 'zod/v3';
import { comparePaths, languageForPath, toPosixPath } from './types.js';
import type { PosixPath, Violation } from './types.js';
import { countLiveTests } from './test-count.js';

export const specLockFileEntrySchema = z
  .object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/, 'sha256 must be 64 lowercase hex chars'),
    lines: z.number().int().nonnegative(),
    testCount: z.number().int().nonnegative().optional(),
  })
  .strict();

export const specLockManifestSchema = z
  .object({
    version: z.literal(1),
    lockedAt: z.string().min(1),
    reason: z.string().default(''),
    files: z.record(z.string(), specLockFileEntrySchema),
  })
  .strict();

export type SpecLockFileEntry = z.infer<typeof specLockFileEntrySchema>;
export type SpecLockManifest = z.infer<typeof specLockManifestSchema>;

export interface SpecFileEntry {
  readonly path: PosixPath;
  readonly sha256: string;
  readonly lines: number;
  readonly testCount?: number;
}

/** Deterministic manifest construction: entries sorted by path. */
export function createSpecLockManifest(
  entries: readonly SpecFileEntry[],
  metadata: { lockedAt: string; reason?: string },
): SpecLockManifest {
  // Sort by normalized key, then raw path, then payload — `toPosixPath` can
  // map distinct raw paths (`./a`, `a`) to one key, and callers may pass
  // already-normalized duplicates, so dedupe must not depend on the input
  // order to stay deterministic.
  const sorted = entries
    .map((e) => ({ e, key: toPosixPath(e.path) as string }))
    .sort(
      (a, b) =>
        comparePaths(a.key, b.key) ||
        comparePaths(a.e.path as string, b.e.path as string) ||
        comparePaths(a.e.sha256, b.e.sha256) ||
        a.e.lines - b.e.lines ||
        (a.e.testCount ?? -1) - (b.e.testCount ?? -1),
    );
  const files: Record<string, SpecLockFileEntry> = {};
  const seen = new Set<string>();
  for (const { e, key } of sorted) {
    if (seen.has(key)) continue; // first occurrence wins; callers dedupe paths
    seen.add(key);
    const entry: { sha256: string; lines: number; testCount?: number } = {
      sha256: e.sha256,
      lines: e.lines,
    };
    if (e.testCount !== undefined) entry.testCount = e.testCount;
    files[key] = entry;
  }
  return {
    version: 1,
    lockedAt: metadata.lockedAt,
    reason: metadata.reason ?? '',
    files,
  };
}

/** Deterministic serialization (stable key order + trailing newline). */
export function serializeManifest(manifest: SpecLockManifest): string {
  const sortedFiles: Record<string, SpecLockFileEntry> = {};
  for (const [k, v] of Object.entries(manifest.files).sort(([a], [b]) => comparePaths(a, b))) {
    sortedFiles[k] = v;
  }
  return `${JSON.stringify({ ...manifest, files: sortedFiles }, null, 2)}\n`;
}

/** Parse a manifest JSON text; returns null on any malformed input. */
export function parseSpecLockManifest(text: string): SpecLockManifest | null {
  const r = parseSpecLockManifestDetailed(text);
  return r.ok ? r.manifest : null;
}

export type ManifestParse =
  | { readonly ok: true; readonly manifest: SpecLockManifest }
  | { readonly ok: false; readonly reason: string; readonly line?: number };

/**
 * Parse a manifest and say why it is invalid. A present-but-invalid lock
 * must fail closed, so callers need the reason (and line, for JSON syntax
 * errors) rather than a bare null that reads like "no lock".
 */
export function parseSpecLockManifestDetailed(text: string): ManifestParse {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    const msg = String(e);
    const line = /line (\d+)/.exec(msg);
    return {
      ok: false,
      reason: `invalid JSON: ${msg}`,
      ...(line?.[1] !== undefined ? { line: Number.parseInt(line[1], 10) } : {}),
    };
  }
  const res = specLockManifestSchema.safeParse(json);
  if (res.success) return { ok: true, manifest: res.data };
  const issues = res.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  return { ok: false, reason: `schema violation — ${issues.join('; ')}` };
}

export type SpecLockViolationKind =
  | 'modified'
  | 'deleted'
  | 'test_count_decreased'
  | 'governance'
  | 'invalid_lock';

export interface SpecLockViolation extends Violation {
  readonly code: 'SPEC_LOCK_VIOLATION';
  readonly kind: SpecLockViolationKind;
  readonly file: PosixPath;
}

export interface SpecLockResult {
  readonly violations: readonly SpecLockViolation[];
  /** Spec files present now but absent from the lock (informational). */
  readonly addedSpecFiles: readonly PosixPath[];
  /** True when violations were explicitly acknowledged (spec-change-approved). */
  readonly acknowledged: boolean;
}

const WHY =
  'Spec files are the contract: silent edits erode the link between code and spec. An intended spec change needs a re-lock (`specode lock --reason "<why>"`) acknowledged with `--allow-spec-change` (CI derives the flag from the `spec-change-approved` label).';

function mkViolation(
  kind: SpecLockViolationKind,
  path: PosixPath,
  message: string,
  fix: string,
  acknowledged: boolean,
): SpecLockViolation {
  return {
    code: 'SPEC_LOCK_VIOLATION',
    kind,
    file: path,
    // File-level finding: anchored at the first line of the file.
    line: 1,
    message,
    why: WHY,
    fix,
    ...(acknowledged ? { acknowledged: true } : {}),
  };
}

/**
 * Compare the locked manifest against current spec-file entries.
 * Added spec files are reported (not violations). With allowSpecChange the
 * violations are returned but marked acknowledged.
 */
export function verifySpecLock(
  manifest: SpecLockManifest,
  current: readonly SpecFileEntry[],
  options: { allowSpecChange?: boolean } = {},
): SpecLockResult {
  const ack = options.allowSpecChange === true;
  const violations: SpecLockViolation[] = [];
  const currentByPath = new Map<string, SpecFileEntry>(current.map((e) => [toPosixPath(e.path) as string, e]));
  const manifestPaths = new Set(Object.keys(manifest.files));

  for (const [pathStr, locked] of Object.entries(manifest.files)) {
    const path = toPosixPath(pathStr);
    const cur = currentByPath.get(pathStr);
    const fixRestore = `Restore ${pathStr} to its locked content.`;
    if (cur === undefined) {
      violations.push(
        mkViolation('deleted', path, `Locked spec file was deleted: ${pathStr}`, fixRestore, ack),
      );
      continue;
    }
    if (cur.sha256 !== locked.sha256) {
      violations.push(
        mkViolation(
          'modified',
          path,
          `Locked spec file changed: ${pathStr} (content hash mismatch)`,
          fixRestore,
          ack,
        ),
      );
    }
    // Same hash = same content: a different count then only reflects how
    // tests are counted (the counter improves between versions), not a
    // removed test, so the counts are compared for changed files only.
    if (
      cur.sha256 !== locked.sha256 &&
      locked.testCount !== undefined &&
      cur.testCount !== undefined &&
      cur.testCount < locked.testCount
    ) {
      violations.push(
        mkViolation(
          'test_count_decreased',
          path,
          `Test count in ${pathStr} dropped ${locked.testCount} → ${cur.testCount}`,
          `Restore the removed or skipped test cases in ${pathStr}.`,
          ack,
        ),
      );
    }
  }
  const addedSpecFiles = current
    .map((e) => toPosixPath(e.path))
    .filter((p) => !manifestPaths.has(p as string))
    .sort();
  return { violations, addedSpecFiles, acknowledged: ack };
}

// Governance rules live in governance.ts; re-exported for existing callers.
export {
  checkGovernanceChanges,
  invalidLockViolation,
  isGovernancePath,
  isGovernanceViolation,
} from './governance.js';

/** Live test-case counter for lock weakening detection (see test-count.ts). */
export function countTests(content: string, lang: 'typescript' | 'python', path?: string): number {
  return countLiveTests(content, lang, path);
}

/** Pick the right counter from a file path; null when unsupported. */
export function countTestsForPath(
  content: string,
  path: string,
): number | undefined {
  const lang = languageForPath(path);
  if (lang === null) return undefined;
  return countTests(content, lang, path);
}
