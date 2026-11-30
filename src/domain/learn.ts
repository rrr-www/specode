/**
 * Harness-Gap Loop: learn from git history. Revert/hotfix commits mark
 * incidents the harness failed to prevent; for each touched file that no
 * protective glob (specPaths / tier2 / boundary `from`) covers, a promotion
 * proposal is emitted. Pure module — git output arrives as text.
 */

import { z } from 'zod/v3';
import picomatch from 'picomatch';
import { at, comparePaths, toPosixPath } from './types.js';
import type { PosixPath } from './types.js';
import type { SpecodeConfig } from './config.js';
import { parseCommitSha } from './sha-discipline.js';

export interface GitCommit {
  readonly sha: string;
  readonly subject: string;
  readonly files: readonly PosixPath[];
}

export type IncidentKind = 'revert' | 'hotfix';

export interface Incident {
  readonly kind: IncidentKind;
  readonly sha: string;
  readonly subject: string;
  readonly files: readonly PosixPath[];
}

/** Abbreviated or full object ids: SHA-1 (≤40 hex) and SHA-256 (≤64 hex). */
const SHA_RE = /^[0-9a-f]{7,64}$/;

/**
 * Parse `git log --name-only --format=%x1f%H%x1f%s` output.
 * Records are `\x1f<sha>\x1f<subject>\n\n<file lines>` blocks.
 */
export function parseGitLog(text: string): GitCommit[] {
  const segs = text.split('\x1f');
  const commits: GitCommit[] = [];
  for (let i = 1; i + 1 < segs.length; i += 2) {
    const sha = at(segs, i).trim();
    const rest = at(segs, i + 1);
    if (!SHA_RE.test(sha)) continue;
    const lines = rest.split('\n');
    const subject = at(lines, 0).trim();
    const files = lines
      .slice(1)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .map(toPosixPath);
    commits.push({ sha, subject, files });
  }
  return commits;
}

/**
 * `Revert "…"` (git default), `revert: …`, and Conventional Commits forms
 * with a scope and/or breaking marker: `revert(ci): …`, `revert!: …`.
 */
const REVERT_RE = /^revert(\([^)\n]*\))?!?[\s:"']/i;
/** hotfix / hotfixes / hotfixed / hot-fix as a word (incl. `hotfix(api):`). */
const HOTFIX_RE = /\bhot-?fix(es|ed)?\b/i;

/** Commits that mark an incident the harness should have prevented. */
export function detectIncidents(commits: readonly GitCommit[]): Incident[] {
  const out: Incident[] = [];
  for (const c of commits) {
    const kind: IncidentKind | null = REVERT_RE.test(c.subject)
      ? 'revert'
      : HOTFIX_RE.test(c.subject)
        ? 'hotfix'
        : null;
    if (kind !== null) {
      out.push({ kind, sha: c.sha, subject: c.subject, files: c.files });
    }
  }
  return out;
}

export type GapKind = 'promote_tier2' | 'spec_gap';

export interface GapProposal {
  readonly kind: GapKind;
  readonly path: PosixPath;
  /** Suggested tier2 glob — only for `promote_tier2`. */
  readonly glob?: string;
  readonly incidentSha: string;
  readonly message: string;
  readonly fix: string;
}

/**
 * Backslash-escape glob syntax so the text matches only itself. `@` is only
 * special before an unescaped paren and `!` only as the first character, so
 * common names (`@scope`) stay readable.
 */
function escapeGlob(literal: string): string {
  return literal.replace(/[\\()[\]{}*?+|]/g, '\\$&').replace(/^!/, '\\!');
}

/** Parent-directory glob (or the file itself at the root), literal in every segment. */
function dirGlob(file: PosixPath): string {
  const i = (file as string).lastIndexOf('/');
  return i < 0 ? escapeGlob(file) : `${escapeGlob((file as string).slice(0, i))}/**`;
}

/** Outside printable text: a quoted YAML scalar would fold or reject these, so they must be escaped. */
const NEEDS_ESCAPE = /[^\x20-\x7e\u00a0-\ud7ff\ue000-\ufefe\uff00-\ufffd]/;

/**
 * YAML scalar for a glob: double-quoted; single-quoted (where only `'` is
 * special, doubled) when it carries a backslash or a double quote, which a
 * double-quoted scalar would read as an escape or as its end; and a JSON
 * string (a valid double-quoted scalar) when it carries control characters.
 */
export function yamlQuote(glob: string): string {
  if (NEEDS_ESCAPE.test(glob)) return JSON.stringify(glob);
  return /[\\"]/.test(glob) ? `'${glob.replace(/'/g, "''")}'` : `"${glob}"`;
}

function coveredBy(file: PosixPath, globs: readonly string[]): boolean {
  return globs.some((g) => picomatch.isMatch(file, g, { dot: true }));
}

/**
 * Map each incident file to a gap: spec-covered files yield `spec_gap`
 * (the spec existed but did not prevent the incident), files already inside
 * tier2/boundary `from` are covered and skipped, everything else yields a
 * `promote_tier2` proposal pointing at its parent directory glob.
 */
export function analyzeGaps(
  incidents: readonly Incident[],
  config: SpecodeConfig,
): GapProposal[] {
  const specGlobs = [...config.specPaths];
  const guardGlobs = [...config.riskTiers.tier2, ...config.boundaries.flatMap((b) => b.from)];
  const byKey = new Map<string, GapProposal>();
  for (const inc of incidents) {
    for (const file of inc.files) {
      if (coveredBy(file, specGlobs)) {
        byKey.set(`spec_gap:${file as string}`, {
          kind: 'spec_gap',
          path: file,
          incidentSha: inc.sha,
          message: `Incident ${inc.sha.slice(0, 8)} touched spec-covered ${file} — the spec did not prevent it`,
          fix: `Add a regression spec case capturing the reverted behavior in ${file}.`,
        });
      } else if (!coveredBy(file, guardGlobs)) {
        const glob = dirGlob(file);
        byKey.set(`promote_tier2:${glob}`, {
          kind: 'promote_tier2',
          path: file,
          glob,
          incidentSha: inc.sha,
          message: `Incident ${inc.sha.slice(0, 8)} touched ${file}, which no tier2 or boundary rule covers`,
          fix: `Add ${yamlQuote(glob)} to riskTiers.tier2 in specode.yaml.`,
        });
      }
    }
  }
  return [...byKey.values()].sort(
    (a, b) => comparePaths(a.kind, b.kind) || comparePaths(a.glob ?? a.path, b.glob ?? b.path),
  );
}

export const LEARN_MAX_INCIDENTS = 100;
export const LEARN_MAX_PROPOSALS = 50;
export const LEARN_MAX_FILES_PER_INCIDENT = 500;

export const learnIncidentSchema = z
  .object({
    sha: z.string().min(1),
    subject: z.string(),
    kind: z.enum(['revert', 'hotfix']),
    files: z.array(z.string()).max(LEARN_MAX_FILES_PER_INCIDENT),
  })
  .strict();

export const learnProposalSchema = z
  .object({
    kind: z.enum(['promote_tier2', 'spec_gap']),
    path: z.string().min(1),
    glob: z.string().min(1).optional(),
    incidentSha: z.string().min(1),
    message: z.string().min(1),
    fix: z.string().min(1),
  })
  .strict();

export const learnReportSchema = z
  .object({
    version: z.literal(1),
    // SHA-1 (40) or SHA-256 (64) object ids, exactly as git prints them.
    sha: z.string().refine((s) => parseCommitSha(s) === s, 'expected a 40- or 64-hex commit SHA'),
    recordedAt: z.string().min(1),
    scanned: z.number().int().nonnegative(),
    incidents: z.array(learnIncidentSchema).max(LEARN_MAX_INCIDENTS),
    proposals: z.array(learnProposalSchema).max(LEARN_MAX_PROPOSALS),
  })
  .strict();

export type LearnReport = z.infer<typeof learnReportSchema>;

export interface LearnReportInput {
  readonly sha: string;
  readonly recordedAt: string;
  readonly scanned: number;
  readonly incidents: readonly Incident[];
  readonly proposals: readonly GapProposal[];
}

/**
 * Build a `.specode/learn.json` document. Arrays are capped at the schema
 * limits so the written file always parses back through parseLearnFile.
 */
export function buildLearnReport(input: LearnReportInput): LearnReport {
  return {
    version: 1,
    sha: input.sha,
    recordedAt: input.recordedAt,
    scanned: input.scanned,
    incidents: input.incidents.slice(0, LEARN_MAX_INCIDENTS).map((i) => ({
      sha: i.sha,
      subject: i.subject,
      kind: i.kind,
      files: [...i.files.slice(0, LEARN_MAX_FILES_PER_INCIDENT)],
    })),
    proposals: input.proposals.slice(0, LEARN_MAX_PROPOSALS).map((p) => ({
      kind: p.kind,
      path: p.path as string,
      ...(p.glob !== undefined ? { glob: p.glob } : {}),
      incidentSha: p.incidentSha,
      message: p.message,
      fix: p.fix,
    })),
  };
}

/** Parse `.specode/learn.json`; null on malformed input. */
export function parseLearnFile(text: string): LearnReport | null {
  try {
    const res = learnReportSchema.safeParse(JSON.parse(text));
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}
