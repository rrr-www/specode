/**
 * Runtime evidence gate: SHA-tied records proving a command actually ran at
 * a specific HEAD. One record per kind (latest wins), deterministic ordering
 * by kind. Pure module — no I/O.
 */

import { z } from 'zod/v3';
import { comparePaths, toPosixPath } from './types.js';
import type { PosixPath, Violation } from './types.js';
import type { CommitSha } from './sha-discipline.js';
import { parseCommitSha, shortSha } from './sha-discipline.js';
import { evidenceCommandHint } from './evidence-hint.js';

export const EVIDENCE_MAX_RECORDS = 100;

export const evidenceRecordSchema = z
  .object({
    version: z.literal(1),
    kind: z.string().min(1).max(64),
    sha: z.custom<CommitSha>((v) => typeof v === 'string' && parseCommitSha(v) !== null),
    recordedAt: z.string().min(1),
    command: z.array(z.string().min(1)).min(1).max(64),
    exitCode: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  })
  .strict();

export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;

export const evidenceFileSchema = z
  .object({
    version: z.literal(1),
    records: z.array(evidenceRecordSchema).max(EVIDENCE_MAX_RECORDS),
  })
  .strict();

export type EvidenceFile = z.infer<typeof evidenceFileSchema>;

export interface RejectedEvidenceRecord {
  /** Index in the `records` array. */
  readonly index: number;
  /** The record's kind when it is a string, else null. */
  readonly kind: string | null;
  /** 1-based line in the file text (best effort: the `"kind"` line). */
  readonly line: number;
  readonly reason: string;
}

export interface ParsedEvidenceFile {
  readonly file: EvidenceFile | null;
  readonly rejected: readonly RejectedEvidenceRecord[];
}

const evidenceEnvelopeSchema = z.object({ version: z.literal(1), records: z.array(z.unknown()) }).strict();

/** Line of the `nth` (0-based) `"kind": <kind>` entry, so a duplicate points at itself. */
function kindLine(text: string, kind: string | null, nth: number): number {
  if (kind === null) return 1;
  const needle = `"kind": ${JSON.stringify(kind)}`;
  let seen = 0;
  const idx = text.split('\n').findIndex((l) => l.includes(needle) && seen++ === nth);
  return idx < 0 ? 1 : idx + 1;
}

/**
 * Tolerant parse of `.specode/evidence.json`: the envelope must be valid,
 * but each record is validated on its own so one bad record cannot discard
 * the others. Invalid records, duplicate kinds (first wins) and records
 * beyond the cap are returned in `rejected`. `file` is null only when the
 * envelope itself is malformed.
 */
export function parseEvidenceFileDetailed(text: string): ParsedEvidenceFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { file: null, rejected: [] };
  }
  const env = evidenceEnvelopeSchema.safeParse(json);
  if (!env.success) return { file: null, rejected: [] };
  const records: EvidenceRecord[] = [];
  const rejected: RejectedEvidenceRecord[] = [];
  const seen = new Set<string>();
  const occurrences = new Map<string, number>();
  for (const [index, raw] of env.data.records.entries()) {
    const rawKind =
      typeof raw === 'object' && raw !== null && 'kind' in raw && typeof raw.kind === 'string' ? raw.kind : null;
    const nth = rawKind === null ? 0 : (occurrences.get(rawKind) ?? 0);
    if (rawKind !== null) occurrences.set(rawKind, nth + 1);
    const res = evidenceRecordSchema.safeParse(raw);
    const reject = (reason: string) =>
      rejected.push({ index, kind: rawKind, line: kindLine(text, rawKind, nth), reason });
    if (!res.success) {
      reject(res.error.issues.map((i) => `${i.path.join('.') || 'record'}: ${i.message}`).join('; '));
      continue;
    }
    if (seen.has(res.data.kind)) {
      reject(`duplicate kind '${res.data.kind}'`);
      continue;
    }
    if (records.length >= EVIDENCE_MAX_RECORDS) {
      reject(`more than ${EVIDENCE_MAX_RECORDS} records`);
      continue;
    }
    seen.add(res.data.kind);
    records.push(res.data);
  }
  return { file: { version: 1, records }, rejected };
}

/** Parse `.specode/evidence.json`; null only when the envelope is malformed (bad records are dropped). */
export function parseEvidenceFile(text: string): EvidenceFile | null {
  return parseEvidenceFileDetailed(text).file;
}

/** Turn rejected records into user-facing violations (code + path:line + Why + Fix). */
export function rejectedEvidenceViolations(
  rejected: readonly RejectedEvidenceRecord[],
  path: PosixPath,
  configArg?: string,
): Violation[] {
  return rejected.map((r) => ({
    code: 'EVIDENCE_INVALID',
    file: path,
    line: r.line,
    message: `Evidence record #${r.index}${r.kind !== null ? ` ('${r.kind}')` : ''} is invalid and was ignored: ${r.reason}`,
    why: 'A malformed record cannot certify anything; the other records are still honored.',
    fix: `Re-record it with \`${evidenceCommandHint(r.kind, undefined, configArg)}\` (this rewrites the file without the bad record).`,
  }));
}

/**
 * Insert or replace the record for `record.kind`, keeping records sorted by
 * kind. Returns a new object — input is never mutated.
 */
export function upsertEvidenceRecord(file: EvidenceFile, record: EvidenceRecord): EvidenceFile {
  const records = file.records.filter((r) => r.kind !== record.kind);
  records.push(record);
  records.sort((a, b) => comparePaths(a.kind, b.kind));
  return { version: 1, records };
}

export { configFlag, evidenceCommandHint, shellQuote } from './evidence-hint.js';

/**
 * The configured argv for `kind` (`evidence.commands.<kind>`), own keys only:
 * a kind such as `constructor` must never resolve to an inherited property.
 */
export function expectedCommandFor(
  commands: Readonly<Record<string, readonly string[]>>,
  kind: string,
): readonly string[] | undefined {
  return Object.hasOwn(commands, kind) ? commands[kind] : undefined;
}

/** True when `actual` argv equals the configured `expected` argv exactly. */
export function commandMatches(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((a, i) => a === expected[i]);
}

/**
 * Gate evaluation: each required kind needs a record that exists, exited 0,
 * was recorded at the current HEAD, and — when `expectedCommands` names an
 * argv for the kind — ran exactly that command. Non-required kinds are
 * informational and never produce violations. When `headSha` is null
 * (unborn repo) the freshness check is skipped, matching sha-discipline.
 */
export function evaluateEvidence(
  file: EvidenceFile | null,
  headSha: CommitSha | null,
  requiredKinds: readonly string[],
  expectedCommands: Readonly<Record<string, readonly string[]>> = {},
  configArg?: string,
): Violation[] {
  const violations: Violation[] = [];
  for (const kind of requiredKinds) {
    const record = file?.records.find((r) => r.kind === kind);
    const expected = expectedCommandFor(expectedCommands, kind);
    const hint = evidenceCommandHint(kind, expected, configArg);
    if (record === undefined) {
      violations.push({
        code: 'EVIDENCE_MISSING',
        message: `Required evidence kind '${kind}' has no record`,
        why: 'A green check must prove the runtime gate actually ran — absent evidence can hide a skipped suite.',
        fix: `Run \`${hint}\` to record a fresh run.`,
      });
      continue;
    }
    if (expected !== undefined && !commandMatches(record.command, expected)) {
      violations.push({
        code: 'EVIDENCE_COMMAND_MISMATCH',
        message: `Evidence '${kind}' ran ${JSON.stringify(record.command)} but evidence.commands.${kind} is ${JSON.stringify(expected)}`,
        why: 'Evidence only certifies the gate when it ran the configured command — any other command (even `true`) proves nothing.',
        fix: `Run \`${hint}\`.`,
      });
      continue;
    }
    if (record.exitCode !== 0) {
      violations.push({
        code: 'EVIDENCE_FAILED',
        message: `Evidence '${kind}' recorded a failing run (exit ${record.exitCode})`,
        why: 'The recorded gate run did not pass, so it cannot certify this change.',
        fix: `Fix the failure, then re-run \`${hint}\`.`,
      });
      continue;
    }
    if (headSha !== null && record.sha !== headSha) {
      violations.push({
        code: 'EVIDENCE_STALE',
        message: `Evidence '${kind}' certifies ${shortSha(record.sha)} but HEAD is ${shortSha(headSha)}`,
        why: 'Evidence recorded before the latest commits no longer proves the current tree works.',
        fix: `Re-run \`${hint}\` at the current HEAD.`,
      });
    }
  }
  return violations;
}

/**
 * The gate as `check` runs it: with required kinds, every rejected record is
 * an EVIDENCE_INVALID violation and the valid ones are still evaluated, so a
 * file mixing good and malformed records can never pass silently.
 */
export function evaluateEvidenceGate(
  parsed: ParsedEvidenceFile | null,
  headSha: CommitSha | null,
  gate: { readonly required: readonly string[]; readonly commands?: Readonly<Record<string, readonly string[]>> | undefined },
  path: PosixPath = toPosixPath('.specode/evidence.json'),
  configArg?: string,
): Violation[] {
  if (gate.required.length === 0) return [];
  return [
    ...rejectedEvidenceViolations(parsed?.rejected ?? [], path, configArg),
    ...evaluateEvidence(parsed?.file ?? null, headSha, gate.required, gate.commands ?? {}, configArg).map((v) => ({
      ...v,
      // Kind-level finding: anchored at the evidence file it refers to.
      file: v.file ?? path,
      line: v.line ?? 1,
    })),
  ];
}
