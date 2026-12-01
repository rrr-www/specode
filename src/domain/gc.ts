/**
 * Entropy GC: detect harness cruft that accumulates over time — dead globs,
 * stale spec-lock entries, and `.specode/*` state files bound to old SHAs
 * or orphaned kinds. Pure module; callers supply already-parsed state.
 */

import picomatch from 'picomatch';
import { comparePaths, toPosixPath } from './types.js';
import type { PosixPath, Violation } from './types.js';
import { isTestFilePath } from './change-insights.js';
import { plural } from './plural.js';
import { specGlobs } from './config.js';
import type { SpecodeConfig } from './config.js';
import type { SpecLockManifest } from './spec-lock.js';
import type { MutationReportFile } from './mutation.js';
import type { AuditFile, RemediationState } from './remediation.js';
import type { EvidenceFile } from './evidence.js';
import type { LearnReport } from './learn.js';

export type GcKind =
  | 'dead_glob'
  | 'missing_lock'
  | 'stale_lock_entry'
  | 'stale_state'
  | 'orphan_evidence'
  | 'spec_uncovered';

export interface GcFinding extends Violation {
  readonly code: 'GC_ENTROPY';
  readonly kind: GcKind;
  /** The glob, path, or record the finding refers to. */
  readonly subject: string;
}

export interface GcState {
  readonly mutation: MutationReportFile | null;
  readonly audit: AuditFile | null;
  readonly evidence: EvidenceFile | null;
  readonly remediation: RemediationState | null;
  readonly learn: LearnReport | null;
}

export interface GcInput {
  readonly config: SpecodeConfig;
  /** Every file currently in the repo (tracked + untracked), POSIX paths. */
  readonly files: readonly PosixPath[];
  readonly manifest: SpecLockManifest | null;
  readonly state: GcState;
  readonly headSha: string | null;
  /** State files that were refused, not read (symlink, special file); their `state` entry is null. */
  readonly unsafeState?: readonly { readonly path: string; readonly reason: string }[];
}

function mkFinding(
  kind: GcKind,
  subject: string,
  message: string,
  why: string,
  fix: string,
  file?: PosixPath,
): GcFinding {
  return {
    code: 'GC_ENTROPY',
    kind,
    subject,
    message,
    why,
    fix,
    // File-level finding when the subject is a file: anchored at its first line.
    ...(file !== undefined ? { file, line: 1 } : {}),
  };
}

const DEAD_GLOB_WHY = 'A glob that matches nothing is dead config — it misleads readers into thinking coverage exists.';
const STALE_WHY = 'Harness state accumulated drift: stale artifacts hide whether the current tree was ever verified.';

function matchesAny(glob: string, files: readonly PosixPath[]): boolean {
  const is = picomatch(glob, { dot: true });
  return files.some((f) => is(f));
}

/** Spec/test-looking paths specPaths does not cover — never spec-locked. */
export function uncoveredSpecPaths(config: SpecodeConfig, files: readonly PosixPath[]): PosixPath[] {
  const isSpec = picomatch([...specGlobs(config)], { dot: true });
  return files.filter((f) => isTestFilePath(f) && !isSpec(f)).sort(comparePaths);
}

const UNCOVERED_SAMPLE = 5;

/** Scan all configured globs and `.specode` state for accumulated drift. */
export function collectEntropy(input: GcInput): GcFinding[] {
  const { config, files, manifest, state, headSha } = input;
  const findings: GcFinding[] = [];

  const globSubjects: readonly { glob: string; where: string }[] = [
    ...config.specPaths.map((g) => ({ glob: g, where: 'specPaths' })),
    ...config.riskTiers.tier2.map((g) => ({ glob: g, where: 'riskTiers.tier2' })),
    ...config.riskTiers.tier1.map((g) => ({ glob: g, where: 'riskTiers.tier1' })),
    ...config.riskTiers.tier0.map((g) => ({ glob: g, where: 'riskTiers.tier0' })),
    ...config.boundaries.flatMap((b) => b.from.map((g) => ({ glob: g, where: `boundaries.${b.name}` }))),
  ];
  for (const { glob, where } of globSubjects) {
    if (!matchesAny(glob, files)) {
      findings.push(
        mkFinding(
          'dead_glob',
          glob,
          `${where} glob "${glob}" matches no file in the repo`,
          DEAD_GLOB_WHY,
          `Remove "${glob}" from ${where} in specode.yaml, or fix the path it was meant to cover.`,
          toPosixPath('specode.yaml'),
        ),
      );
    }
  }

  const specGlobs = [...config.specPaths];
  const specGlobsMatch = specGlobs.some((g) => matchesAny(g, files));
  const isSpec = picomatch(specGlobs, { dot: true });
  if (specGlobsMatch && manifest === null) {
    findings.push(
      mkFinding(
        'missing_lock',
        '.specode.lock.json',
        'Spec files exist but no spec-lock manifest was found',
        'Without a manifest, silent spec edits cannot be detected.',
        'Run `specode lock` to generate .specode.lock.json.',
        toPosixPath('.specode.lock.json'),
      ),
    );
  }
  const uncovered = uncoveredSpecPaths(config, files);
  if (uncovered.length > 0) {
    const sample = uncovered.slice(0, UNCOVERED_SAMPLE).join(', ');
    const rest = uncovered.length > UNCOVERED_SAMPLE ? ` (+${uncovered.length - UNCOVERED_SAMPLE} more)` : '';
    findings.push(
      mkFinding(
        'spec_uncovered',
        'specPaths',
        `${plural(uncovered.length, 'spec-looking file')} not covered by specPaths: ${sample}${rest}`,
        'A file that looks like a spec but sits outside specPaths is never spec-locked — silent edits to it are invisible.',
        'Cover these files with a glob in specPaths in specode.yaml, or rename them so they no longer look like spec files.',
        toPosixPath('specode.yaml'),
      ),
    );
  }

  if (manifest !== null) {
    for (const locked of Object.keys(manifest.files).sort()) {
      if (!isSpec(locked)) {
        findings.push(
          mkFinding(
            'stale_lock_entry',
            locked,
            `Locked entry "${locked}" no longer matches specPaths`,
            'The spec scope changed but the lock still tracks the old file — stale entries obscure real violations.',
            'Run `specode lock --reason "spec scope changed"` to regenerate the manifest.',
            toPosixPath(locked),
          ),
        );
      }
    }
  }

  if (headSha !== null) {
    if (state.mutation !== null && state.mutation.sha !== headSha) {
      findings.push(
        mkFinding(
          'stale_state',
          '.specode/mutation.json',
          `Mutation report certifies ${state.mutation.sha.slice(0, 8)} but HEAD is ${headSha.slice(0, 8)}`,
          STALE_WHY,
          'Re-run `specode mutate` or delete .specode/mutation.json.',
          toPosixPath('.specode/mutation.json'),
        ),
      );
    }
    if (state.audit !== null && state.audit.sha !== headSha) {
      findings.push(
        mkFinding(
          'stale_state',
          '.specode/audit.json',
          `Audit report certifies ${state.audit.sha.slice(0, 8)} but HEAD is ${headSha.slice(0, 8)}`,
          STALE_WHY,
          'Re-run `specode audit` or delete .specode/audit.json.',
          toPosixPath('.specode/audit.json'),
        ),
      );
    }
    if (state.learn !== null && state.learn.sha !== headSha) {
      findings.push(
        mkFinding(
          'stale_state',
          '.specode/learn.json',
          `Learn report certifies ${state.learn.sha.slice(0, 8)} but HEAD is ${headSha.slice(0, 8)}`,
          STALE_WHY,
          'Re-run `specode learn` or delete .specode/learn.json.',
          toPosixPath('.specode/learn.json'),
        ),
      );
    }
  }
  if (state.remediation !== null && state.remediation.attempts.length > 0) {
    findings.push(
      mkFinding(
        'stale_state',
        '.specode/remediate.json',
        `${plural(state.remediation.attempts.length, 'remediation attempt')} left unfinished`,
        'Leftover loop state means a remediation never converged — the circuit breaker memory blocks future retries.',
        'Resolve the underlying violations, or delete .specode/remediate.json to reset the loop.',
        toPosixPath('.specode/remediate.json'),
      ),
    );
  }
  for (const u of input.unsafeState ?? []) {
    findings.push(
      mkFinding(
        'stale_state',
        u.path,
        `${u.path} was not read (${u.reason})`,
        'specode reads its state only through regular files below the specode root; a symlink or special file there could stand in for another file, so nothing behind it was verified.',
        `Delete ${u.path} (and make sure .specode is a real directory, not a link).`,
        toPosixPath(u.path),
      ),
    );
  }
  if (state.evidence !== null) {
    const required = new Set(config.evidence.required);
    for (const rec of state.evidence.records) {
      if (!required.has(rec.kind)) {
        findings.push(
          mkFinding(
            'orphan_evidence',
            rec.kind,
            `Evidence record "${rec.kind}" is not in evidence.required`,
            'Orphaned records bloat the evidence file and suggest gates that no longer exist.',
            `Remove the "${rec.kind}" record from .specode/evidence.json, or add it to evidence.required.`,
            toPosixPath('.specode/evidence.json'),
          ),
        );
      }
    }
  }

  return findings.sort(
    (a, b) => comparePaths(a.kind, b.kind) || comparePaths(a.subject, b.subject),
  );
}
