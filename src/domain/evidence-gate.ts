/**
 * Evidence gate evaluation: which configured kinds the diff requires and how
 * a record proves (or fails to prove) one actually ran. Records and parsing
 * live in evidence.ts; this module only judges them. Pure — no I/O.
 */

import picomatch from 'picomatch';
import type { Violation } from './types.js';
import type { CommitSha } from './sha-discipline.js';
import { shortSha } from './sha-discipline.js';
import { evidenceCommandHint } from './evidence-hint.js';
import type { EvidenceFile } from './evidence.js';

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

/** One `evidence.requiredWhen` rule: fire `kinds` when the diff touches `files`. */
export interface RequiredWhenRule {
  readonly files: readonly string[];
  readonly kinds: readonly string[];
}

/**
 * Kinds a `requiredWhen` rule adds for this diff: kind → the first glob that
 * matched a changed path (kept for violation messages). Rules are evaluated
 * in config order and each kind is recorded once.
 */
export function requiredWhenKinds(changedPaths: readonly string[], rules: readonly RequiredWhenRule[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const rule of rules) {
    const hit = rule.files.find((glob) => changedPaths.some((p) => picomatch.isMatch(p, glob, { dot: true })));
    if (hit === undefined) continue;
    for (const kind of rule.kinds) if (!out.has(kind)) out.set(kind, hit);
  }
  return out;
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
  /** kind → the `requiredWhen` glob that made it conditional (for messages). */
  origins?: ReadonlyMap<string, string>,
): Violation[] {
  const violations: Violation[] = [];
  for (const kind of requiredKinds) {
    const record = file?.records.find((r) => r.kind === kind);
    const expected = expectedCommandFor(expectedCommands, kind);
    const hint = evidenceCommandHint(kind, expected, configArg);
    if (record === undefined) {
      const glob = origins?.get(kind);
      violations.push({
        code: 'EVIDENCE_MISSING',
        message:
          glob === undefined
            ? `Required evidence kind '${kind}' has no record`
            : `Required evidence kind '${kind}' (requiredWhen: a changed file matches "${glob}") has no record`,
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
