/**
 * Silence Until Ready: who gets notified about a Decision Card, and when.
 * A card is `ready` (passes), `needs_human` (fails and nothing automatic is
 * left to try) or `in_progress` (fails while auto-remediation is still
 * working). GitHub notifies on a new comment and never on an edit, so the
 * comment plan creates a comment only on a change into a notify state and
 * edits in place otherwise. The state travels in a marker on the card's
 * second line. Pure module.
 */

import type { CardVerdict } from './decision-card.js';
import { decideNext } from './remediation.js';
import type { RemediationAttempt } from './remediation.js';
import type { CommitSha } from './sha-discipline.js';

export const CARD_STATES = ['ready', 'needs_human', 'in_progress'] as const;
export type CardState = (typeof CARD_STATES)[number];

/** State of the card already on the PR: `unknown` = ours but without a readable state. */
export type PreviousCard = CardState | 'unknown' | 'none';

/**
 * What to do with the single card comment.
 * `create` and `recreate` (delete, then create) notify; `update` and `suppress` are silent.
 */
export type CommentPlan = 'create' | 'update' | 'recreate' | 'suppress';

/**
 * True while the auto-remediation loop is mid-flight for the checked commit:
 * its last recorded attempt applied a fix to one of `shas`, and the circuit
 * breaker would still allow another attempt for `currentSignature` (cap not
 * reached, signature not repeated). Everything else — no attempts, attempts
 * for another commit, a last attempt that fixed nothing, a tripped breaker —
 * is not in progress, so a failing card is never withheld from a repository
 * that does not run the loop.
 */
export function remediationInProgress(
  attempts: readonly RemediationAttempt[],
  shas: readonly (CommitSha | null)[],
  currentSignature: string,
  maxAttempts: number,
): boolean {
  const last = attempts[attempts.length - 1];
  if (last === undefined || last.outcome !== 'applied') return false;
  if (!shas.some((s) => s !== null && s === last.sha)) return false;
  return decideNext(attempts, currentSignature, maxAttempts) === 'fix';
}

/** Attempts recorded for any of `shas` (null entries never match). */
export function attemptsForCommit(
  attempts: readonly RemediationAttempt[],
  shas: readonly (CommitSha | null)[],
): number {
  return attempts.filter((a) => shas.some((s) => s !== null && s === a.sha)).length;
}

export interface LoopContext {
  /** `remediation.auto`: the repository declares that the loop runs on every failing PR. */
  readonly auto: boolean;
  readonly attempts: readonly RemediationAttempt[];
  readonly shas: readonly (CommitSha | null)[];
  readonly currentSignature: string;
  readonly maxAttempts: number;
  /** `.specode/remediate.json` exists but could not be parsed. */
  readonly stateCorrupt: boolean;
  /** The PR's card already reports one of `shas` as failing (`in_progress` or `needs_human`). */
  readonly previousFailedSameCommit: boolean;
  /**
   * The loop recorded that nothing it may edit is left for this commit and
   * signature (a halt record, not an attempt). Absent = no such record.
   */
  readonly halted?: boolean;
}

/**
 * `in_progress` withholds a failing card; every other status notifies.
 * `idle` (opt-in off: the loop is not mid-flight), `exhausted` (breaker
 * tripped), `halted` (the loop found nothing it may edit), `corrupt` (state
 * file unreadable), `stalled` (safety valve).
 */
export type LoopStatus = 'in_progress' | 'idle' | 'exhausted' | 'halted' | 'corrupt' | 'stalled';

/**
 * Where the auto-remediation loop stands for the checked commit.
 * - `auto: false`: exactly `remediationInProgress` — `in_progress` or `idle`.
 * - `auto: true`: `in_progress` until the circuit breaker stops (last attempt
 *   `stuck`, cap reached, or the signature repeated), whether or not a state
 *   file or an attempt for this commit exists. A corrupt state file is never
 *   read as "no attempts". Safety valve: when the card already showed this
 *   commit failing and still no attempt is recorded for it, the loop is not
 *   running — `stalled`, so an opt-in without a loop cannot hide a FAIL forever.
 * - `halted` (either mode): the loop itself recorded that no remaining
 *   violation is on a file it may edit, so it is never `in_progress`.
 */
export function loopStatus(c: LoopContext): LoopStatus {
  if (!c.auto) {
    if (c.halted === true) return 'idle';
    return remediationInProgress(c.attempts, c.shas, c.currentSignature, c.maxAttempts) ? 'in_progress' : 'idle';
  }
  if (c.stateCorrupt) return 'corrupt';
  if (c.halted === true) return 'halted';
  const last = c.attempts[c.attempts.length - 1];
  if (last?.outcome === 'stuck' || decideNext(c.attempts, c.currentSignature, c.maxAttempts) === 'stuck') {
    return 'exhausted';
  }
  if (c.previousFailedSameCommit && attemptsForCommit(c.attempts, c.shas) === 0) return 'stalled';
  return 'in_progress';
}

/** Notification state of a freshly computed card. Only `pass` is ready. */
export function classifyCardState(verdict: CardVerdict, loopInProgress: boolean): CardState {
  if (verdict === 'pass') return 'ready';
  if (verdict === 'stuck') return 'needs_human';
  return loopInProgress ? 'in_progress' : 'needs_human';
}

/** Comment plan for moving the PR's card from `previous` to `next`. */
export function planCardComment(previous: PreviousCard, next: CardState): CommentPlan {
  if (next === 'in_progress') return previous === 'none' ? 'suppress' : 'update';
  if (previous === 'none') return 'create';
  return previous === next ? 'update' : 'recreate';
}

const STATE_MARKER_PREFIX = '<!-- specode:card-state:v1';
const CARD_LINE_RE = /^<!-- (?:specode|codespec):decision-card:v1 /;
const STATE_LINE_RE = /^<!-- (?:specode|codespec):card-state:v1 [a-z_]* -->\r?\n/;
/**
 * Anchored at the very start of the body: card marker on line 1, state marker
 * on line 2. Text rendered further down (file paths, LLM output, violation
 * messages) can therefore never be read as the state, whatever it contains.
 * Codespec-era markers keep matching so an upgraded repo reads the state its
 * old card was left in.
 */
const STAMPED_RE =
  /^<!-- (?:specode|codespec):decision-card:v1 sha:[0-9a-fA-F]{40}(?:[0-9a-fA-F]{24})? -->\r?\n<!-- (?:specode|codespec):card-state:v1 (ready|needs_human|in_progress) -->\r?\n/;

/**
 * Put the state marker on the line after the card marker (replacing an
 * earlier one). Text that does not start with a card marker line is returned as is.
 */
export function stampCardState(markdown: string, state: CardState): string {
  const nl = markdown.indexOf('\n');
  if (!CARD_LINE_RE.test(markdown) || nl < 0) return markdown;
  const rest = markdown.slice(nl + 1).replace(STATE_LINE_RE, '');
  return `${markdown.slice(0, nl)}\n${STATE_MARKER_PREFIX} ${state} -->\n${rest}`;
}

/** State recorded in an existing card comment; null when absent or malformed. */
export function readCardState(body: string): CardState | null {
  const word = STAMPED_RE.exec(body)?.[1];
  return CARD_STATES.find((s) => s === word) ?? null;
}
