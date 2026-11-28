/**
 * Stable `--json` contract of `specode stats` (same rules as
 * json-schema.ts: parse-then-print, fields are only ever added).
 */

import { z } from 'zod/v3';
import { JSON_VERSION, violationJsonSchema, warningJsonSchema } from './json-schema.js';

const count = z.number().int().nonnegative();
const status = z.enum(['none', 'ok', 'invalid', 'unsafe']);

const lockEntrySchema = z
  .object({
    sha: z.string(),
    date: z.string(),
    subject: z.string(),
    status: z.enum(['ok', 'invalid', 'deleted', 'unavailable']),
    reason: z.string().nullable(),
    files: count.nullable(),
    tests: count.nullable(),
    filesDelta: z.number().int().nullable(),
    testsDelta: z.number().int().nullable(),
  })
  .strict();

export const statsReportSchema = z
  .object({
    version: z.literal(JSON_VERSION),
    command: z.literal('stats'),
    ok: z.literal(true),
    violations: z.array(violationJsonSchema).max(0),
    lock: z
      .object({
        path: z.string(),
        window: z.object({ since: z.string().nullable(), max: count, truncated: z.boolean() }).strict(),
        commits: count,
        relocks: count,
        emptyReasons: count,
        unparsable: count,
        deleted: count,
        unavailable: count,
        firstTests: count.nullable(),
        lastTests: count.nullable(),
        netTestGrowth: z.number().int().nullable(),
        testDecreases: z.array(lockEntrySchema),
        history: z.array(lockEntrySchema),
      })
      .strict(),
    remediation: z
      .object({
        status,
        attempts: count,
        outcomes: z.object({ applied: count, no_fix: count, stuck: count, rejected: count, not_applied: count }).strict(),
        halt: z.enum(['nothing_editable', 'budget_exhausted']).nullable(),
      })
      .strict(),
    learn: z
      .object({
        status,
        scanned: count,
        incidents: z.object({ revert: count, hotfix: count }).strict(),
        proposals: z.object({ promote_tier2: count, spec_gap: count }).strict(),
      })
      .strict(),
    evidence: z.object({ status, records: count, passing: count, failing: count }).strict(),
    mutation: z.object({ status, score: z.number().min(0).max(1).nullable(), killed: count, survived: count }).strict(),
    audit: z.object({ status, findings: count, errors: count, source: z.enum(['llm', 'deterministic']).nullable() }).strict(),
    /** State files that were refused instead of read (STATE_FILE_UNSAFE). */
    warnings: z.array(warningJsonSchema),
  })
  .strict();

export type StatsReportJson = z.infer<typeof statsReportSchema>;
