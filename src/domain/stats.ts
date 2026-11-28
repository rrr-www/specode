/**
 * `specode stats` aggregation: what the spec lock's git history says about
 * how specs evolved (relocks, missing reasons, test totals that went down),
 * plus the `.specode/*.json` state summaries (stats-state.ts). Pure module —
 * git output and state files are read by the command and passed in.
 */

import { z } from 'zod/v3';
import { parseSpecLockManifest } from './spec-lock.js';
import type { SpecLockManifest } from './spec-lock.js';
import { parseCommitSha } from './sha-discipline.js';
import {
  summarizeAudit,
  summarizeEvidence,
  summarizeLearn,
  summarizeMutation,
  summarizeRemediation,
} from './stats-state.js';
import type { StatsState, StatsStateSummary } from './stats-state.js';

/** `git log --format` of the lock history: record separator, then sha / author date / subject (`--raw` appends the blob entry). */
export const LOCK_LOG_FORMAT = '%x1e%H%x1f%aI%x1f%s';

export interface LockCommitMeta {
  readonly sha: string;
  /** Strict ISO 8601 author date, as git printed it. */
  readonly date: string;
  readonly subject: string;
}

/** One `git log --raw` record: metadata plus the lock's post-image blob (or its removal). */
export interface LockLogEntry extends LockCommitMeta {
  /** The lock path the chosen raw row refers to. */
  readonly path: string;
  /** The commit removed the lock from that path. */
  readonly deleted: boolean;
  /** Post-image blob object id; null when the commit removed the lock. */
  readonly blobOid: string | null;
}

export type LockVersion =
  | { readonly kind: 'ok'; readonly manifest: SpecLockManifest }
  /** The lock existed in that commit but does not parse with the current schema. */
  | { readonly kind: 'invalid' }
  /** The commit removed the lock. */
  | { readonly kind: 'deleted' }
  /** The blob is not in the local object store (partial clone, `GIT_NO_LAZY_FETCH`). */
  | { readonly kind: 'unavailable' };

export interface LockCommit extends LockCommitMeta {
  readonly lock: LockVersion;
}

const logRecordSchema = z.object({
  sha: z.string().refine((s) => parseCommitSha(s) === s),
  date: z.string().min(1),
  subject: z.string(),
});

// `:oldmode newmode oldOid newOid STATUS\tpath` — `R`/`C` rows carry `old\tnew`; the post-image is the last segment.
const RAW_LINES = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) ([A-Z])\d*\t(.+)$/gm;

/**
 * Parse `git log --format=LOCK_LOG_FORMAT --raw`; malformed records are
 * dropped. `lockPaths` lists the lock names in preference order (current
 * first): a commit can touch more than one of them — a codespec→specode
 * migration shows a `D` row for the old name and an `A` row for the new one
 * when rename detection is off — and only the preferred row describes the
 * lock. Each kept record carries the post-image blob oid — or
 * `deleted: true` when the row removed the lock — so the reader fetches
 * blobs by oid instead of resolving `sha:path` per commit. A commit that
 * removes only a fallback path AFTER the preferred one already exists is
 * remnant cleanup, not a lock deletion, and is dropped.
 */
export function parseLockLog(text: string, lockPaths: readonly string[] = []): LockLogEntry[] {
  const out: LockLogEntry[] = [];
  for (const record of text.split('\x1e').slice(1)) {
    const nl = record.indexOf('\n');
    const [sha = '', date = '', ...subject] = (nl < 0 ? record : record.slice(0, nl)).split('\x1f');
    const parsed = logRecordSchema.safeParse({ sha, date, subject: subject.join('\x1f') });
    if (!parsed.success || subject.length === 0 || nl < 0) continue;
    const rows = [...record.slice(nl + 1).matchAll(RAW_LINES)].map((m) => {
      const segs = (m[3] ?? '').split('\t');
      return { oid: m[1] ?? '', status: m[2] ?? '', path: segs[segs.length - 1] ?? '', removed: m[2] === 'D' || /^0+$/.test(m[1] ?? '') };
    });
    // Candidates in lockPaths preference order (current name first). Among
    // them a lock that survives the commit wins — a reverted rename shows the
    // new name deleted AND the old one added — and only rows that all remove
    // a lock fall back to the preferred name's row.
    const candidates = lockPaths.map((p) => rows.find((r) => r.path === p)).filter((r) => r !== undefined);
    const pool = candidates.length > 0 ? candidates : rows;
    const chosen = pool.find((r) => !r.removed) ?? pool[0];
    if (chosen === undefined) continue;
    const deleted = chosen.removed;
    out.push({ ...parsed.data, path: chosen.path, deleted, blobOid: deleted ? null : chosen.oid });
  }
  const preferred = lockPaths[0];
  if (preferred === undefined) return out;
  // Records are newest-first: the last preferred-path index is the OLDEST
  // commit that touched the current lock. A fallback-path deletion newer
  // than that cleaned up a file the lock no longer lived in.
  let oldestPreferred = -1;
  out.forEach((e, i) => {
    if (e.path === preferred) oldestPreferred = i;
  });
  return out.filter((e, i) => e.path === preferred || !e.deleted || i >= oldestPreferred);
}

/**
 * Group indices so each group's sizes sum to at most `cap` (sequential,
 * order-preserving). A blob bigger than the cap gets its own group — the
 * reader treats it as unreadable rather than aborting the whole history.
 */
export function packBlobChunks(sizes: readonly number[], cap: number): number[][] {
  const out: number[][] = [];
  let sum = 0;
  for (let i = 0; i < sizes.length; i += 1) {
    const size = sizes[i] ?? 0;
    if (out.length === 0 || sum + size > cap) {
      out.push([]);
      sum = 0;
    }
    out[out.length - 1]?.push(i);
    sum += size;
  }
  return out;
}

/** One lock version's text (null: the commit deleted it) → parsed with the spec-lock schema. */
export function parseLockVersion(text: string | null): LockVersion {
  if (text === null) return { kind: 'deleted' };
  const manifest = parseSpecLockManifest(text);
  return manifest === null ? { kind: 'invalid' } : { kind: 'ok', manifest };
}

/** Locked file count and live test total (sum of `testCount`, absent = 0). */
export function lockTotals(m: SpecLockManifest): { files: number; tests: number } {
  const entries = Object.values(m.files);
  return { files: entries.length, tests: entries.reduce((sum, e) => sum + (e.testCount ?? 0), 0) };
}

export interface LockHistoryEntry extends LockCommitMeta {
  readonly status: LockVersion['kind'];
  /** The lock's `reason`; null when the version is not readable. */
  readonly reason: string | null;
  readonly files: number | null;
  readonly tests: number | null;
  /** Change vs the previous readable version in the window; null for the oldest one. */
  readonly filesDelta: number | null;
  readonly testsDelta: number | null;
}

export interface LockHistorySummary {
  /** Commits in the window that changed the lock file. */
  readonly commits: number;
  /** Commits whose lock parses (each one is a `specode lock` run). */
  readonly relocks: number;
  readonly emptyReasons: number;
  readonly unparsable: number;
  readonly deleted: number;
  /** Versions whose blob is not fetched locally (partial clone). */
  readonly unavailable: number;
  /** Test totals of the oldest / newest readable version in the window. */
  readonly firstTests: number | null;
  readonly lastTests: number | null;
  readonly netTestGrowth: number | null;
  /** Relocks whose test total went down — the ones a reviewer should look at (newest first). */
  readonly testDecreases: readonly LockHistoryEntry[];
  /** Every commit in the window, newest first. */
  readonly history: readonly LockHistoryEntry[];
}

/** Summarize the lock history; `newestFirst` is in `git log` order. */
export function summarizeLockHistory(newestFirst: readonly LockCommit[]): LockHistorySummary {
  const chronological: LockHistoryEntry[] = [];
  let prev: { files: number; tests: number } | null = null;
  for (const c of [...newestFirst].reverse()) {
    const meta = { sha: c.sha, date: c.date, subject: c.subject, status: c.lock.kind };
    if (c.lock.kind !== 'ok') {
      chronological.push({ ...meta, reason: null, files: null, tests: null, filesDelta: null, testsDelta: null });
      continue;
    }
    const t = lockTotals(c.lock.manifest);
    chronological.push({
      ...meta,
      reason: c.lock.manifest.reason,
      ...t,
      filesDelta: prev === null ? null : t.files - prev.files,
      testsDelta: prev === null ? null : t.tests - prev.tests,
    });
    prev = t;
  }
  const history = chronological.reverse();
  const readable = history.filter((h) => h.status === 'ok');
  const firstTests = readable.at(-1)?.tests ?? null;
  const lastTests = readable[0]?.tests ?? null;
  return {
    commits: history.length,
    relocks: readable.length,
    emptyReasons: readable.filter((h) => (h.reason ?? '').trim() === '').length,
    unparsable: history.filter((h) => h.status === 'invalid').length,
    deleted: history.filter((h) => h.status === 'deleted').length,
    unavailable: history.filter((h) => h.status === 'unavailable').length,
    firstTests,
    lastTests,
    netTestGrowth: firstTests === null || lastTests === null ? null : lastTests - firstTests,
    testDecreases: history.filter((h) => (h.testsDelta ?? 0) < 0),
    history,
  };
}

export interface StatsWindow {
  /** `--since` as given (passed to git), or null. */
  readonly since: string | null;
  readonly max: number;
  /** git returned `max` commits, so older lock changes may exist. */
  readonly truncated: boolean;
}

export interface StatsReport extends StatsStateSummary {
  readonly lock: LockHistorySummary & { readonly window: StatsWindow };
}

export interface StatsInput {
  readonly commits: readonly LockCommit[];
  readonly since: string | null;
  readonly max: number;
  /** The adapter saw more valid lock history than the window shows. */
  readonly truncated: boolean;
  readonly state: StatsState;
}

export function buildStatsReport(input: StatsInput): StatsReport {
  const window: StatsWindow = { since: input.since, max: input.max, truncated: input.truncated };
  return {
    lock: { ...summarizeLockHistory(input.commits), window },
    remediation: summarizeRemediation(input.state.remediation),
    learn: summarizeLearn(input.state.learn),
    evidence: summarizeEvidence(input.state.evidence),
    mutation: summarizeMutation(input.state.mutation),
    audit: summarizeAudit(input.state.audit),
  };
}
