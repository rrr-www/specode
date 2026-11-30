/**
 * Stable `--json` contract. Every document written to stdout is built
 * through one of these Zod schemas (parse-then-print), so the schema *is*
 * the contract: fields may only ever be added (optional), never removed.
 * check / lock / card / ci are strict; the deep-path commands share a
 * looser envelope.
 */

import { z } from 'zod/v3';

export const JSON_VERSION = 1 as const;

/** Violations carry command-specific extras (rule, imported, kind, …). */
export const violationJsonSchema = z
  .object({
    code: z.string(),
    file: z.string().optional(),
    line: z.number().int().optional(),
    snippet: z.string().optional(),
    message: z.string(),
    why: z.string(),
    fix: z.string(),
    acknowledged: z.boolean().optional(),
  })
  .passthrough();

const issueSchema = z.object({ path: z.string(), message: z.string(), fix: z.string() }).strict();

export const warningJsonSchema = z
  .object({ code: z.string(), message: z.string(), why: z.string(), fix: z.string() })
  .strict();
export type JsonWarning = z.infer<typeof warningJsonSchema>;

const envelope = {
  version: z.literal(JSON_VERSION),
  command: z.string(),
  ok: z.boolean(),
  violations: z.array(violationJsonSchema),
};

export const errorReportSchema = z
  .object({
    ...envelope,
    ok: z.literal(false),
    error: z.string(),
    code: z.string(),
    why: z.string(),
    fix: z.string(),
    file: z.string().optional(),
    line: z.number().int().optional(),
    issues: z.array(issueSchema).optional(),
  })
  .strict();

/** Advisory spec-weakening signals (`check --json`; empty arrays when a spec file changed nothing). */
export const specWeakeningJsonSchema = z
  .object({
    findings: z.array(
      z
        .object({
          file: z.string(),
          line: z.number().int(),
          kind: z.enum(['assertions_removed', 'matcher_weakened', 'expected_value_changed']),
          detail: z.string(),
        })
        .strict(),
    ),
    files: z.array(
      z
        .object({ file: z.string(), assertionsRemoved: z.number().int(), assertionsAdded: z.number().int(), partial: z.literal(true).optional() })
        .strict(),
    ),
  })
  .strict();

export const checkReportSchema = z
  .object({
    ...envelope,
    command: z.literal('check'),
    mode: z.enum(['observe', 'enforce']),
    headSha: z.string().optional(),
    riskTier: z.string(),
    stats: z
      .object({
        filesChanged: z.number(),
        specFilesLocked: z.number(),
        specLockViolations: z.number(),
        escapeHatches: z.number(),
        boundaryViolations: z.number(),
        specSeparationViolations: z.number().optional(),
        evidenceViolations: z.number(),
        durationMs: z.number(),
      })
      .strict(),
    specWeakening: specWeakeningJsonSchema,
    /** Spec-looking paths added/renamed in the diff that specPaths does not cover (only when detected). */
    uncoveredSpecFiles: z.array(z.string()).optional(),
  })
  .strict();

export const lockReportSchema = z
  .object({
    ...envelope,
    command: z.literal('lock'),
    ok: z.literal(true),
    stats: z.object({ fileCount: z.number(), testTotal: z.number() }).strict(),
    path: z.string(),
    added: z.array(z.string()),
    removed: z.array(z.string()),
    changed: z.array(z.string()),
    reason: z.string().optional(),
  })
  .strict();

const cardVerdictSchema = z.enum(['pass', 'observe', 'stale', 'fail', 'stuck']);

export const cardReportSchema = z
  .object({
    ...envelope,
    command: z.literal('card'),
    headSha: z.string().optional(),
    stats: z.object({ llm: z.number() }).strict(),
    markdown: z.string().optional(),
    verdict: cardVerdictSchema,
    outputPath: z.string().optional(),
  })
  .strict();

export const ciReportSchema = z
  .object({
    ...envelope,
    command: z.literal('ci'),
    stats: z.object({ commentCreated: z.number() }).strict(),
    verdict: cardVerdictSchema,
    comment: z.enum(['created', 'updated', 'forbidden', 'rate_limited', 'failed', 'skipped']),
    /** Silence Until Ready: notification state of the card and how its comment was handled. */
    cardState: z.enum(['ready', 'needs_human', 'in_progress']).optional(),
    commentAction: z.enum(['created', 'updated', 'recreated', 'suppressed']).optional(),
    commitStatus: z.enum(['posted', 'forbidden', 'failed', 'skipped']).optional(),
    /** Risk tier of the diff and the Tier-0 auto-merge gate (the `automerge` step output). */
    riskTier: z.string().optional(),
    autoMerge: z.boolean().optional(),
    /** Stale-reservation disarm outcome (only when SPECODE_AUTOMERGE_DISARM=on). */
    autoMergeDisarm: z
      .enum(['disarmed', 'unarmed', 'head_moved', 'fresh', 'fork', 'skipped', 'forbidden', 'failed'])
      .optional(),
    allowSpecChange: z.boolean(),
    baseRef: z.string().nullable(),
    certifiedSha: z.string().nullable(),
    /** forge:none — the Decision Card markdown that was not posted as a comment. */
    markdown: z.string().optional(),
    warnings: z.array(warningJsonSchema),
  })
  .strict();

/** Envelope for init / mutate / evidence / audit / remediate / learn / gc / resolve-threads. */
export const genericReportSchema = z
  .object({
    ...envelope,
    mode: z.string().optional(),
    stats: z.record(z.number()).optional(),
    /** mutate: which command judged the mutants (`mutation.judge`). */
    judge: z.enum(['suite', 'spec']).optional(),
    survivors: z.array(z.unknown()).optional(),
    incidents: z.array(z.unknown()).optional(),
    proposals: z.array(z.unknown()).optional(),
    reportPath: z.string().optional(),
    /** remediate: why the LLM produced no patch, and which `llm.*` cap was hit. */
    llmFallbackReason: z.string().optional(),
    llmFallbackDetail: z.string().optional(),
    /** init --with-hooks: files left untouched, with code / Why / Fix. */
    warnings: z.array(warningJsonSchema).optional(),
    /** completion: the shell the script was generated for. */
    shellName: z.string().optional(),
    /** completion: the generated shell completion script. */
    script: z.string().optional(),
  })
  .strict();

/** Validate a document against its schema and serialise it. Throws on drift. */
export function toJsonText<S extends z.ZodType>(schema: S, doc: z.input<S>): string {
  return `${JSON.stringify(schema.parse(doc), null, 2)}\n`;
}

/** Violations as JSON input (interfaces lack the index signature passthrough expects). */
export function jsonViolations<T extends { readonly code: string; readonly message: string; readonly why: string; readonly fix: string }>(
  vs: readonly T[],
): z.input<typeof violationJsonSchema>[] {
  return vs.map((v) => ({ ...v }));
}
