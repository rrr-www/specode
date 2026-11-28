/**
 * `specode stats`: counts from the `.specode/*.json` state files
 * (remediation, learn, evidence, mutation, audit). Each file is passed in
 * already read and parsed with its own schema; a missing, refused (unsafe)
 * or invalid file is reported by status with zero counts. Pure module.
 */

import type { RemediationState } from './remediation.js';
import type { LearnReport } from './learn.js';
import type { EvidenceFile } from './evidence.js';
import type { MutationReportFile } from './mutation.js';
import type { AuditFile } from './audit.js';
import type { HaltReason } from './remediation-halt.js';

export type StateRead<T> =
  | { readonly kind: 'missing' }
  /** Symlink / special file: refused, never read. */
  | { readonly kind: 'unsafe' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'ok'; readonly value: T };

export type StateStatus = 'none' | 'ok' | 'invalid' | 'unsafe';

/** Classify a state file read: `text` null = absent or refused (`unsafe`). */
export function readStateAs<T>(text: string | null, unsafe: boolean, parse: (text: string) => T | null): StateRead<T> {
  if (unsafe) return { kind: 'unsafe' };
  if (text === null) return { kind: 'missing' };
  const value = parse(text);
  return value === null ? { kind: 'invalid' } : { kind: 'ok', value };
}

function statusOf(s: StateRead<unknown>): StateStatus {
  return s.kind === 'missing' ? 'none' : s.kind;
}

export interface StatsState {
  readonly remediation: StateRead<RemediationState>;
  readonly learn: StateRead<LearnReport>;
  readonly evidence: StateRead<EvidenceFile>;
  readonly mutation: StateRead<MutationReportFile>;
  readonly audit: StateRead<AuditFile>;
}

const OUTCOMES = ['applied', 'no_fix', 'stuck', 'rejected', 'not_applied'] as const;
type Outcome = (typeof OUTCOMES)[number];

export interface RemediationSummary {
  readonly status: StateStatus;
  readonly attempts: number;
  readonly outcomes: Readonly<Record<Outcome, number>>;
  /** Why the loop halted without an attempt, if it did. */
  readonly halt: HaltReason | null;
}

export function summarizeRemediation(s: StateRead<RemediationState>): RemediationSummary {
  const outcomes: Record<Outcome, number> = { applied: 0, no_fix: 0, stuck: 0, rejected: 0, not_applied: 0 };
  if (s.kind !== 'ok') return { status: statusOf(s), attempts: 0, outcomes, halt: null };
  for (const a of s.value.attempts) outcomes[a.outcome] += 1;
  return { status: 'ok', attempts: s.value.attempts.length, outcomes, halt: s.value.halt?.reason ?? null };
}

export interface LearnSummary {
  readonly status: StateStatus;
  readonly scanned: number;
  readonly incidents: { readonly revert: number; readonly hotfix: number };
  readonly proposals: { readonly promote_tier2: number; readonly spec_gap: number };
}

export function summarizeLearn(s: StateRead<LearnReport>): LearnSummary {
  const incidents = { revert: 0, hotfix: 0 };
  const proposals = { promote_tier2: 0, spec_gap: 0 };
  if (s.kind !== 'ok') return { status: statusOf(s), scanned: 0, incidents, proposals };
  for (const i of s.value.incidents) incidents[i.kind] += 1;
  for (const p of s.value.proposals) proposals[p.kind] += 1;
  return { status: 'ok', scanned: s.value.scanned, incidents, proposals };
}

export interface EvidenceSummary {
  readonly status: StateStatus;
  readonly records: number;
  readonly passing: number;
  readonly failing: number;
}

export function summarizeEvidence(s: StateRead<EvidenceFile>): EvidenceSummary {
  if (s.kind !== 'ok') return { status: statusOf(s), records: 0, passing: 0, failing: 0 };
  const passing = s.value.records.filter((r) => r.exitCode === 0).length;
  return { status: 'ok', records: s.value.records.length, passing, failing: s.value.records.length - passing };
}

export interface MutationSummary {
  readonly status: StateStatus;
  readonly score: number | null;
  readonly killed: number;
  readonly survived: number;
}

export function summarizeMutation(s: StateRead<MutationReportFile>): MutationSummary {
  if (s.kind !== 'ok') return { status: statusOf(s), score: null, killed: 0, survived: 0 };
  return { status: 'ok', score: s.value.score, killed: s.value.killed, survived: s.value.survived };
}

export interface AuditSummary {
  readonly status: StateStatus;
  readonly findings: number;
  readonly errors: number;
  readonly source: AuditFile['source'] | null;
}

export function summarizeAudit(s: StateRead<AuditFile>): AuditSummary {
  if (s.kind !== 'ok') return { status: statusOf(s), findings: 0, errors: 0, source: null };
  const errors = s.value.findings.filter((f) => f.severity === 'error').length;
  return { status: 'ok', findings: s.value.findings.length, errors, source: s.value.source };
}

export interface StatsStateSummary {
  readonly remediation: RemediationSummary;
  readonly learn: LearnSummary;
  readonly evidence: EvidenceSummary;
  readonly mutation: MutationSummary;
  readonly audit: AuditSummary;
}
