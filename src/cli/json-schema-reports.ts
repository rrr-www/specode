/**
 * Per-command `--json` report schemas (check / lock / card / ci / describe /
 * version). Shared envelope pieces live in json-schema.ts.
 */

import { z } from 'zod/v3';
import { envelope, warningJsonSchema } from './json-schema.js';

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
        /** Emitted only when `slop.rules` is configured (opt-in family). */
        slopViolations: z.number().optional(),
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

const describeDraftSchema = z
  .object({
    file: z.string(),
    line: z.number().int(),
    text: z.string(),
    source: z.enum(['static', 'llm']),
    verified: z.boolean().optional(),
  })
  .strict();

const describeItemSchema = z
  .object({ file: z.string(), line: z.number().int(), text: z.string(), verified: z.boolean().optional() })
  .strict();

/** `describe` — code-to-spec document for agent/IDE callers. */
export const describeReportSchema = z
  .object({
    ...envelope,
    command: z.literal('describe'),
    ok: z.literal(true),
    stats: z
      .object({ files: z.number(), skipped: z.number(), drafts: z.number(), descriptions: z.number() })
      .strict(),
    llm: z.enum(['llm', 'fallback', 'disabled']),
    markdown: z.string(),
    files: z.array(z.object({ path: z.string(), lineCount: z.number().int(), truncated: z.boolean() }).strict()),
    skipped: z.array(z.object({ path: z.string(), reason: z.string() }).strict()),
    drafts: z.array(describeDraftSchema),
    descriptions: z.array(describeItemSchema),
    /** Overview mode (no targets): directory roll-up, root first. */
    overview: z
      .object({
        nodes: z.array(
          z
            .object({
              path: z.string(),
              depth: z.number().int(),
              files: z.number().int(),
              specFiles: z.number().int(),
              tier: z.enum(['tier0', 'tier1', 'tier2']),
              summary: z.string().optional(),
            })
            .strict(),
        ),
      })
      .strict()
      .optional(),
  })
  .strict();

/** `--version --json` — the specode release, inside the same envelope. */
export const versionReportSchema = z
  .object({
    ...envelope,
    command: z.literal('version'),
    ok: z.literal(true),
    specodeVersion: z.string(),
  })
  .strict();
