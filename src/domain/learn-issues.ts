/**
 * Harness-Gap Loop → GitHub issues: one issue per prevention proposal,
 * identified by a marker on the first line of its body so the same proposal
 * is never filed twice. Paths and globs come from commit history (untrusted)
 * and are neutralised before they reach markdown. Pure module.
 */

import type { GapProposal } from './learn.js';
import { flattenText, mdCode, mdText } from './markdown-safe.js';

export const LEARN_ISSUE_LABEL = 'specode-learn';
/** Most issues one `specode learn --open-issues` run creates. */
export const MAX_LEARN_ISSUES = 10;

const MARKER_PREFIX = '<!-- specode:learn:v1 key:';
const MARKER_RE = /^<!-- specode:learn:v1 key:(\S+) -->(?:\r?\n|$)/;
const TITLE_MAX = 200;

export interface LearnIssue {
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
}

/**
 * Same identity `analyzeGaps` deduplicates by — the glob of a promotion, the
 * path of a spec gap — within `scope`: the specode root (config directory)
 * relative to the git work-tree top, '' at the top. Proposals of two packages
 * in one repository therefore never share a key, while a config at the top
 * keeps the unscoped key of earlier versions (its issues stay recognised).
 */
export function learnIssueKey(p: GapProposal, scope = ''): string {
  const target = p.kind === 'promote_tier2' ? (p.glob ?? p.path) : p.path;
  const root = scope.replace(/\/+$/, '');
  return root === '' ? `${p.kind}:${target}` : `${p.kind}@${root}:${target}`;
}

/** The key in an issue body's first-line marker, or null. */
export function readLearnIssueKey(body: string): string | null {
  const raw = MARKER_RE.exec(body)?.[1];
  if (raw === undefined) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function renderLearnIssue(p: GapProposal, scope = ''): LearnIssue {
  const key = learnIssueKey(p, scope);
  const target = flattenText(p.kind === 'promote_tier2' ? (p.glob ?? p.path) : p.path, 150);
  const title = (
    p.kind === 'promote_tier2'
      ? `specode learn: add ${target} to riskTiers.tier2`
      : `specode learn: add a regression spec for ${target}`
  ).slice(0, TITLE_MAX);
  // encodeURIComponent leaves no space or `>`, so the marker cannot be closed early.
  const body = [
    `${MARKER_PREFIX}${encodeURIComponent(key)} -->`,
    `**Incident:** ${mdCode(p.incidentSha.slice(0, 12))} · **File:** ${mdCode(p.path)}`,
    '',
    mdText(p.message),
    '',
    `**Fix:** ${mdText(p.fix)}`,
    '',
    '_Opened by `specode learn --open-issues` (Harness-Gap Loop). Close this issue once the harness covers the gap._',
  ].join('\n');
  return { key, title, body, labels: [LEARN_ISSUE_LABEL] };
}

export interface LearnIssuePlan {
  readonly issues: readonly LearnIssue[];
  /** Proposals that already have an issue (open or closed). */
  readonly alreadyFiled: number;
  /** New proposals left for a later run by the MAX_LEARN_ISSUES cap. */
  readonly deferred: number;
}

/** `scope`: the specode root relative to the work-tree top (see learnIssueKey). */
export function newLearnIssues(
  proposals: readonly GapProposal[],
  filed: ReadonlySet<string>,
  scope = '',
): LearnIssuePlan {
  const fresh = proposals.filter((p) => !filed.has(learnIssueKey(p, scope)));
  return {
    issues: fresh.slice(0, MAX_LEARN_ISSUES).map((p) => renderLearnIssue(p, scope)),
    alreadyFiled: proposals.length - fresh.length,
    deferred: Math.max(0, fresh.length - MAX_LEARN_ISSUES),
  };
}
