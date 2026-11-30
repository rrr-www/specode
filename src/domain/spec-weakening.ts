/**
 * Spec weakening (advisory): changes to spec files that keep the live test
 * count — so Spec Lock's count check passes, and a relock or an approved
 * spec change accepts them — but weaken what the tests check:
 * - `assertions_removed`: fewer assertions in a file than before,
 * - `matcher_weakened`: a strict check on a subject replaced by a weaker one
 *   on the same subject (`toEqual` → `toBeDefined`, `==` → truthiness),
 * - `expected_value_changed`: the same assertion with only an expected
 *   literal rewritten (`toBe(4)` → `toBe(5)`).
 * Removed and added lines are paired conservatively (identical lines first,
 * then same shape, then same subject), so moved code is never a finding.
 * Comments and strings are masked first. Findings never become violations.
 * Linear in the diff size. Pure module.
 */

import type { AddedLine, ChangedFile } from './diff-file.js';
import { pairLines, sides, unused } from './spec-weakening-pairs.js';
import { comparePaths, dialectForPath, languageOfDialect } from './types.js';
import type { Language, PosixPath } from './types.js';

export type WeakeningKind = 'assertions_removed' | 'matcher_weakened' | 'expected_value_changed';

export interface WeakeningFinding {
  /** Old path for a removed-line anchor of a renamed or deleted file, else the new path. */
  readonly file: PosixPath;
  /** New-file line when anchored on an added line, else the old-file line. */
  readonly line: number;
  readonly kind: WeakeningKind;
  /** `toEqual → toBeDefined`, `4 → 5`, `-3 / +1` (assertions removed / added): code only, never prose. */
  readonly detail: string;
}

export interface WeakeningFileStats {
  readonly file: PosixPath;
  readonly assertionsRemoved: number;
  readonly assertionsAdded: number;
  /** Removed lines were missing or cut at MAX_REMOVED_LINES: removals were not all seen. */
  readonly partial?: true;
}

export interface SpecWeakeningReport {
  readonly findings: readonly WeakeningFinding[];
  readonly files: readonly WeakeningFileStats[];
}

/**
 * Reconstruct the pre-image of a `-U0` diff: the new text minus added lines
 * gives the unchanged sequence; removed lines slot back at their old line
 * numbers. Null when the inputs disagree (the text is not this diff's
 * post-image), so callers fall back to masking the diff lines alone.
 */
export function reconstructOldText(newText: string, added: readonly AddedLine[], removed: readonly AddedLine[]): string | null {
  const newLines = newText.split('\n');
  const addedSet = new Set(added.map((l) => l.lineNumber));
  if (addedSet.size !== added.length || added.some((l) => l.lineNumber < 1 || l.lineNumber > newLines.length)) return null;
  const unchanged = newLines.filter((_, i) => !addedSet.has(i + 1));
  const old: string[] = [];
  let ui = 0;
  let prev = 0;
  let lastRemoved = 0;
  for (const r of removed) {
    if (r.lineNumber <= prev) return null;
    while (prev + 1 < r.lineNumber) {
      const u = unchanged[ui++];
      if (u === undefined) return null;
      old.push(u);
      prev += 1;
    }
    old.push(r.content);
    prev = r.lineNumber;
    lastRemoved = r.lineNumber;
  }
  while (ui < unchanged.length) {
    const u = unchanged[ui++];
    if (u === undefined) return null;
    old.push(u);
    prev += 1;
  }
  return lastRemoved > 0 && prev < lastRemoved ? null : old.join('\n');
}

/**
 * Removed lines contiguous from line 1 are the old file's head — lexing
 * just those lines still gives exact comment state for them (a deleted
 * file's removed lines cover the whole old file this way). Null when the
 * first line is not line 1 or a line number is skipped.
 */
function removedHeadText(removedLines: readonly AddedLine[]): string | null {
  let prev = 0;
  for (const l of removedLines) {
    if (l.lineNumber !== prev + 1) return null;
    prev = l.lineNumber;
  }
  return removedLines.length === 0 ? null : removedLines.map((l) => l.content).join('\n');
}

function analyzeFile(f: ChangedFile, lang: Language, newText: string | undefined): { stats: WeakeningFileStats; findings: WeakeningFinding[] } {
  const added = sides(f.addedLines, lang, f.path, newText).filter((s) => s.facts.assertions > 0);
  const assertionsAdded = added.reduce((n, s) => n + s.facts.assertions, 0);
  if (f.removedLines === undefined && f.removedLineCount > 0) {
    return { stats: { file: f.path, assertionsRemoved: 0, assertionsAdded, partial: true }, findings: [] };
  }
  const removedLines = f.removedLines ?? [];
  // The old file is rebuilt from the new text plus the diff; when it cannot
  // be, comment state on removed lines is unverified, so the file is partial.
  const reconstructed =
    newText !== undefined && f.removedLinesTruncated !== true ? reconstructOldText(newText, f.addedLines, removedLines) : null;
  const oldText = reconstructed ?? removedHeadText(removedLines) ?? undefined;
  const partial = oldText === undefined && removedLines.length > 0;
  const removed = sides(removedLines, lang, f.oldPath ?? f.path, oldText).filter((s) => s.facts.assertions > 0);
  const assertionsRemoved = removed.reduce((n, s) => n + s.facts.assertions, 0);
  const findings = pairLines(f.path, removed, added);
  if (assertionsRemoved > assertionsAdded) {
    const anchor = unused(removed)[0] ?? removed[0];
    findings.push({
      file: f.oldPath ?? f.path,
      line: anchor?.line.lineNumber ?? 0,
      kind: 'assertions_removed',
      detail: `-${assertionsRemoved} / +${assertionsAdded}`,
    });
  }
  const partialFlag = f.removedLinesTruncated === true || partial ? { partial: true as const } : {};
  return { stats: { file: f.path, assertionsRemoved, assertionsAdded, ...partialFlag }, findings };
}

function compareFindings(a: WeakeningFinding, b: WeakeningFinding): number {
  return comparePaths(a.file, b.file) || a.line - b.line || comparePaths(a.kind, b.kind) || comparePaths(a.detail, b.detail);
}

/**
 * Weakening signals in the changed spec files (`isSpec` on the new or the
 * old path). Null when no spec file changed; spec files no scanner reads
 * (Markdown, snapshots) and binary files are skipped.
 */
export function analyzeSpecWeakening(
  files: readonly ChangedFile[],
  isSpec: (p: PosixPath) => boolean,
  texts?: ReadonlyMap<string, string>,
): SpecWeakeningReport | null {
  const specs = files.filter((f) => isSpec(f.path) || (f.oldPath !== undefined && isSpec(f.oldPath)));
  if (specs.length === 0) return null;
  const stats: WeakeningFileStats[] = [];
  const findings: WeakeningFinding[] = [];
  for (const f of specs) {
    const dialect = dialectForPath(f.path) ?? (f.oldPath === undefined ? null : dialectForPath(f.oldPath));
    if (f.isBinary || dialect === null) continue;
    const r = analyzeFile(f, languageOfDialect(dialect), texts?.get(f.path as string));
    stats.push(r.stats);
    findings.push(...r.findings);
  }
  return { findings: findings.sort(compareFindings), files: stats.sort((a, b) => comparePaths(a.file, b.file)) };
}
