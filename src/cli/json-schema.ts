/**
 * Stable `--json` contract. Every document written to stdout is built
 * through one of these Zod schemas (parse-then-print), so the schema *is*
 * the contract: fields may only ever be added (optional), never removed.
 * check / lock / card / ci are strict; the deep-path commands share a
 * looser envelope. Per-command report schemas live in json-schema-reports.ts.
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

export const envelope = {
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
    /** impact: blast radius per traced file (direct ⊆ dependents, both sorted). */
    reports: z
      .array(
        z
          .object({ file: z.string(), direct: z.array(z.string()), dependents: z.array(z.string()) })
          .strict(),
      )
      .optional(),
    /** impact: positional targets that matched no source file. */
    missing: z.array(z.string()).optional(),
  })
  .strict();

/** Validate a document against its schema and serialise it. Throws on drift. */
export function toJsonText<S extends z.ZodType>(schema: S, doc: z.input<S>): string {
  return `${JSON.stringify(schema.parse(doc), null, 2)}\n`;
}

/** `ok: true` generic report — commands whose json output never carries violations. */
export function genericOk(
  command: string,
  doc: Omit<z.input<typeof genericReportSchema>, 'version' | 'command' | 'ok' | 'violations'>,
): string {
  return toJsonText(genericReportSchema, { version: JSON_VERSION, command, ok: true, violations: [], ...doc });
}

/** Violations as JSON input (interfaces lack the index signature passthrough expects). */
export function jsonViolations<T extends { readonly code: string; readonly message: string; readonly why: string; readonly fix: string }>(
  vs: readonly T[],
): z.input<typeof violationJsonSchema>[] {
  return vs.map((v) => ({ ...v }));
}
