/**
 * SARIF 2.1.0 builder — the pure mapping from specode violations to the
 * industry-standard static-analysis interchange format, so `check` results
 * flow into GitHub code scanning and any SARIF viewer (replaceability).
 * Results sort by (file, line, code) and rules are deduplicated and sorted,
 * so the document is invariant under input ordering. Pure module.
 */

import { z } from 'zod/v3';
import type { Violation } from './types.js';

export const SARIF_VERSION = '2.1.0' as const;
export const SARIF_SCHEMA_URI = 'https://json.schemastore.org/sarif-2.1.0.json';
export const SARIF_INFORMATION_URI = 'https://github.com/rrr-www/specode';

const sarifRuleSchema = z
  .object({
    id: z.string(),
    name: z.string(),
  })
  .strict();

const sarifRegionSchema = z.object({ startLine: z.number().int() }).strict();

const sarifLocationSchema = z
  .object({
    physicalLocation: z
      .object({
        artifactLocation: z.object({ uri: z.string() }).strict(),
        region: sarifRegionSchema.optional(),
      })
      .strict(),
  })
  .strict();

const sarifResultSchema = z
  .object({
    ruleId: z.string(),
    level: z.enum(['error', 'warning']),
    message: z.object({ text: z.string() }).strict(),
    locations: z.array(sarifLocationSchema).optional(),
  })
  .strict();

export const sarifDocumentSchema = z
  .object({
    $schema: z.literal(SARIF_SCHEMA_URI),
    version: z.literal(SARIF_VERSION),
    runs: z
      .array(
        z
          .object({
            tool: z
              .object({
                driver: z
                  .object({
                    name: z.literal('specode'),
                    version: z.string(),
                    informationUri: z.literal(SARIF_INFORMATION_URI),
                    rules: z.array(sarifRuleSchema),
                  })
                  .strict(),
              })
              .strict(),
            results: z.array(sarifResultSchema),
          })
          .strict(),
      )
      .length(1),
  })
  .strict();

export type SarifDocument = z.infer<typeof sarifDocumentSchema>;
type SarifResult = z.infer<typeof sarifResultSchema>;

export interface SarifMeta {
  readonly toolVersion: string;
}

/**
 * Encode a repo-relative POSIX path into a valid URI reference: each segment
 * is percent-encoded so spaces, non-ASCII names and `#`/`?` cannot corrupt
 * the URI's structure, while ordinary names pass through unchanged.
 */
function toUriReference(posixPath: string): string {
  return posixPath.split('/').map(encodeURIComponent).join('/');
}

/** One violation → one result; location keys appear only when the violation carries them. */
function toResult(v: Violation): SarifResult {
  const location =
    v.file !== undefined
      ? [
          {
            physicalLocation: {
              artifactLocation: { uri: toUriReference(v.file) },
              ...(v.line !== undefined ? { region: { startLine: v.line } } : {}),
            },
          },
        ]
      : undefined;
  return {
    ruleId: v.code,
    level: v.acknowledged === true ? 'warning' : 'error',
    message: { text: [v.message, v.why, v.fix].join(' ') },
    ...(location !== undefined ? { locations: location } : {}),
  };
}

const byPosition = (a: SarifResult, b: SarifResult): number => {
  const fa = a.locations?.[0]?.physicalLocation.artifactLocation.uri ?? '';
  const fb = b.locations?.[0]?.physicalLocation.artifactLocation.uri ?? '';
  if (fa !== fb) return fa < fb ? -1 : 1;
  const la = a.locations?.[0]?.physicalLocation.region?.startLine ?? 0;
  const lb = b.locations?.[0]?.physicalLocation.region?.startLine ?? 0;
  if (la !== lb) return la - lb;
  return a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0;
};

/**
 * Build the SARIF document for one `check` run. Pure: output depends only
 * on the violations and the tool version handed in.
 */
export function toSarifDocument(violations: readonly Violation[], meta: SarifMeta): SarifDocument {
  const results = violations.map(toResult).sort(byPosition);
  const ruleIds = [...new Set(violations.map((v) => v.code))].sort();
  return sarifDocumentSchema.parse({
    $schema: SARIF_SCHEMA_URI,
    version: SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: 'specode',
            version: meta.toolVersion,
            informationUri: SARIF_INFORMATION_URI,
            rules: ruleIds.map((id) => ({ id, name: id })),
          },
        },
        results,
      },
    ],
  });
}
