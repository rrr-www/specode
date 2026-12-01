/**
 * `.specode/audit.json` schema and the deterministic merge of rule-based
 * findings with (untrusted) LLM review findings. Pure module — no I/O.
 */

import { z } from 'zod/v3';
import { parseCommitSha } from './sha-discipline.js';

/** Hard cap on persisted findings — the audit file schema enforces it too. */
export const MAX_AUDIT_FINDINGS = 50;

export const auditFindingSchema = z
  .object({
    file: z.string().min(1),
    line: z.number().int().positive().optional(),
    severity: z.enum(['info', 'warn', 'error']),
    message: z.string().min(1),
    suggestion: z.string().default(''),
  })
  .strict();

export type AuditFinding = z.infer<typeof auditFindingSchema>;

export const auditFileSchema = z
  .object({
    version: z.literal(1),
    // SHA-1 (40) or SHA-256 (64) object ids, exactly as git prints them.
    sha: z.string().refine((s) => parseCommitSha(s) === s, 'expected a 40- or 64-hex commit SHA'),
    source: z.enum(['llm', 'deterministic']),
    findings: z.array(auditFindingSchema).max(MAX_AUDIT_FINDINGS),
    /** Findings dropped by the MAX_AUDIT_FINDINGS cap (additive, optional). */
    omitted: z.number().int().nonnegative().optional(),
  })
  .strict();

export type AuditFile = z.infer<typeof auditFileSchema>;

/** Parse `.specode/audit.json`; null on malformed input. */
export function parseAuditFile(text: string): AuditFile | null {
  try {
    const res = auditFileSchema.safeParse(JSON.parse(text));
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

export interface MergedAudit {
  readonly findings: readonly AuditFinding[];
  /** Findings beyond MAX_AUDIT_FINDINGS (deterministic first, then LLM). */
  readonly omitted: number;
  /** LLM findings dropped for citing an unprovided file or out-of-range line. */
  readonly droppedLlm: number;
}

/**
 * LLM findings may only ADD to deterministic ones, and only when they cite a
 * file that was actually sent (`provided`: path → line count) at an existing
 * line AND — when `diffFiles` is given — is part of the diff under review:
 * the audit reports on the patch, so citations of context files (sent for
 * the deterministic findings, e.g. `.specode/evidence.json`) are dropped.
 * Deterministic findings come first so truncation never drops them in
 * favour of model output.
 */
export function mergeAuditFindings(
  deterministic: readonly AuditFinding[],
  llm: readonly AuditFinding[],
  provided: ReadonlyMap<string, number>,
  diffFiles?: ReadonlySet<string>,
): MergedAudit {
  const grounded = llm.filter((f) => {
    if (diffFiles !== undefined && !diffFiles.has(f.file)) return false;
    const lines = provided.get(f.file);
    return lines !== undefined && (f.line === undefined || f.line <= lines);
  });
  const all = [...deterministic, ...grounded];
  return {
    findings: all.slice(0, MAX_AUDIT_FINDINGS),
    omitted: Math.max(0, all.length - MAX_AUDIT_FINDINGS),
    droppedLlm: llm.length - grounded.length,
  };
}

/** Most audit findings passed to one remediation call. */
export const MAX_AUDIT_HINTS = 20;

export interface AuditHint {
  readonly code: 'AUDIT_FINDING';
  readonly file: string;
  readonly line?: number;
  readonly message: string;
  readonly fix: string;
}

/**
 * Findings of an LLM audit for `headSha` that the fixer may act on: warn or
 * error severity, on a file it is already allowed to edit. Deterministic
 * audits only restate the check violations, so they add nothing. Advisory:
 * hints never widen the edit allow-list or change the loop's stop rules.
 */
export function auditHints(
  audit: AuditFile | null,
  headSha: string,
  editable: ReadonlySet<string>,
  /**
   * Files whose shown content is no longer the audited commit's (uncommitted
   * changes, or edits an earlier iteration applied); null when that is
   * unknown. Their line numbers would point at the wrong code, so they are left out.
   */
  changedSinceAudit: ReadonlySet<string> | null = new Set(),
): AuditHint[] {
  if (audit === null || audit.sha !== headSha || audit.source !== 'llm') return [];
  return audit.findings
    .filter((f) => f.severity !== 'info' && editable.has(f.file))
    .slice(0, MAX_AUDIT_HINTS)
    .map((f) => ({
      code: 'AUDIT_FINDING' as const,
      file: f.file,
      ...(f.line !== undefined && changedSinceAudit !== null && !changedSinceAudit.has(f.file) ? { line: f.line } : {}),
      message: `audit (${f.severity}): ${f.message}`,
      fix: f.suggestion !== '' ? f.suggestion : 'Address the audit finding without weakening any test.',
    }));
}
