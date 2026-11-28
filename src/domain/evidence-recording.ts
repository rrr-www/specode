/**
 * Pre-write checks for `specode evidence --kind <k> -- <argv...>`: the request
 * must produce a schema-valid record, fit the per-file cap, match the
 * configured command for the kind, and run on a worktree identical to HEAD
 * (evidence is bound to a commit SHA, so uncommitted changes would let it
 * certify code that is not in that commit). Pure module — no I/O.
 */

import { evidenceCommandHint, evidenceRecordSchema, EVIDENCE_MAX_RECORDS, commandMatches } from './evidence.js';
import type { EvidenceFile } from './evidence.js';
import { at, toPosixPath } from './types.js';
import type { PosixPath } from './types.js';

export type EvidenceRefusalCode =
  | 'EVIDENCE_INVALID'
  | 'EVIDENCE_TOO_MANY_KINDS'
  | 'EVIDENCE_COMMAND_MISMATCH'
  | 'EVIDENCE_DIRTY_WORKTREE'
  | 'EVIDENCE_TREE_CHANGED';

export interface EvidenceRefusal {
  readonly code: EvidenceRefusalCode;
  readonly message: string;
  readonly why: string;
  readonly fix: string;
}

/**
 * The state / report files specode itself writes below `<root>/.specode/`
 * (evidence, remediate, audit, learn, mutate). Only these exact names are
 * exempt from the dirty check — never the directory as a whole, which may
 * hold tracked files the recorded command reads (e.g. a script).
 */
export const OWN_STATE_FILES = ['evidence.json', 'remediate.json', 'audit.json', 'learn.json', 'mutation.json'] as const;

/**
 * True for `<prefix>.specode/<known state file>` — and its codespec-era twin
 * `<prefix>.codespec/<name>`, so a mid-migration worktree is not reported
 * dirty by its own state. `prefix` is the specode root below the work-tree
 * top (`git rev-parse --show-prefix`: '' or `pkg/`), because `git status`
 * paths are relative to the top.
 */
export function isOwnStateFile(path: string, prefix: string): boolean {
  for (const d of ['.specode', '.codespec']) {
    const dir = `${prefix}${d}/`;
    if (path.startsWith(dir) && OWN_STATE_FILES.some((name) => path.slice(dir.length) === name)) return true;
  }
  return false;
}

export interface PorcelainEntry {
  /** Two status letters (index, worktree), e.g. ` M`, `R `, `??`. */
  readonly xy: string;
  readonly path: PosixPath;
  /** Source path of a rename / copy. */
  readonly origPath?: PosixPath;
}

/** Entries of `git status --porcelain=v1 -z --untracked-files=all` (`XY path\0[orig\0]`). */
export function parsePorcelain(text: string): PorcelainEntry[] {
  const parts = text.split('\0');
  const out: PorcelainEntry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = at(parts, i);
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const path = toPosixPath(entry.slice(3));
    if (xy.includes('R') || xy.includes('C')) {
      i += 1;
      out.push({ xy, path, origPath: toPosixPath(at(parts, i)) });
    } else {
      out.push({ xy, path });
    }
  }
  return out;
}

function pathsOf(entries: readonly PorcelainEntry[], prefix: string): PosixPath[] {
  return entries
    .flatMap((e) => (e.origPath !== undefined ? [e.path, e.origPath] : [e.path]))
    .filter((p) => !isOwnStateFile(p, prefix));
}

/**
 * Every path that differs from HEAD — both sides of a rename / copy (the
 * source is a deletion) — except specode's own state files of the root at
 * `prefix`.
 */
export function dirtyPathsFromPorcelain(text: string, prefix = ''): PosixPath[] {
  return pathsOf(parsePorcelain(text), prefix);
}

/** Like dirtyPathsFromPorcelain, without untracked (`??`) entries: changes to what HEAD tracks. */
export function trackedChangesFromPorcelain(text: string, prefix = ''): PosixPath[] {
  return pathsOf(parsePorcelain(text).filter((e) => e.xy !== '??'), prefix);
}

export function dirtyWorktreeRefusal(dirty: readonly PosixPath[]): EvidenceRefusal | null {
  if (dirty.length === 0) return null;
  return {
    code: 'EVIDENCE_DIRTY_WORKTREE',
    message: `worktree differs from HEAD (${shownPaths(dirty)}); nothing was run or recorded`,
    why: 'Evidence is bound to the HEAD commit SHA; a run over uncommitted changes would certify code that is not in that commit.',
    fix: 'Commit (or stash) your changes, then re-run the same `specode evidence` command.',
  };
}

function shownPaths(paths: readonly PosixPath[]): string {
  return paths.slice(0, 5).join(', ') + (paths.length > 5 ? `, … (+${paths.length - 5})` : '');
}

/** Tracked files that differ from HEAD AFTER the command ran: the run cannot be bound to HEAD. */
export function treeChangedRefusal(changed: readonly PosixPath[]): EvidenceRefusal | null {
  if (changed.length === 0) return null;
  return {
    code: 'EVIDENCE_TREE_CHANGED',
    message: `tracked files changed while the command ran (${shownPaths(changed)}); nothing was recorded`,
    why: 'Evidence is bound to the HEAD commit SHA; if the tree changed during the run, the result may come from code that is not in that commit.',
    fix: 'Restore the listed files to HEAD (and stop whatever edits them during the run), then re-run the same `specode evidence` command.',
  };
}

export interface EvidenceRequest {
  readonly kind: string;
  readonly argv: readonly string[];
  readonly existing: EvidenceFile | null;
  /** Configured argv for this kind (`evidence.commands.<kind>`), if any. */
  readonly expected?: readonly string[] | undefined;
  /** `--config` value to repeat in the Fix hint (non-default config only). */
  readonly configArg?: string | undefined;
}

/** Validate a recording request BEFORE running anything; null when it is acceptable. */
export function checkEvidenceRequest(req: EvidenceRequest): EvidenceRefusal | null {
  const probe = evidenceRecordSchema.safeParse({
    version: 1,
    kind: req.kind,
    sha: '0'.repeat(40),
    recordedAt: 'probe',
    command: req.argv,
    exitCode: 0,
    durationMs: 0,
  });
  if (!probe.success) {
    const issue = probe.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    return {
      code: 'EVIDENCE_INVALID',
      message: `the evidence record would be invalid (${issue}); nothing was run or recorded`,
      why: 'An invalid record would make .specode/evidence.json unreadable and hide every other record.',
      fix: 'Use a --kind of 1-64 characters and a command of 1-64 non-empty arguments.',
    };
  }
  const records = req.existing?.records ?? [];
  if (!records.some((r) => r.kind === req.kind) && records.length >= EVIDENCE_MAX_RECORDS) {
    return {
      code: 'EVIDENCE_TOO_MANY_KINDS',
      message: `.specode/evidence.json already holds ${EVIDENCE_MAX_RECORDS} kinds; '${req.kind}' would exceed the cap`,
      why: `The evidence file is capped at ${EVIDENCE_MAX_RECORDS} records so it always parses back.`,
      fix: 'Re-use an existing --kind (latest run per kind wins) or delete unused kinds from .specode/evidence.json.',
    };
  }
  if (req.expected !== undefined && !commandMatches(req.argv, req.expected)) {
    return {
      code: 'EVIDENCE_COMMAND_MISMATCH',
      message: `kind '${req.kind}' must run ${JSON.stringify(req.expected)} but got ${JSON.stringify(req.argv)}; nothing was run or recorded`,
      why: 'Evidence only certifies a gate when it ran the configured command — any other command (even `true`) proves nothing.',
      fix: `Run \`${evidenceCommandHint(req.kind, req.expected, req.configArg)}\`.`,
    };
  }
  return null;
}
