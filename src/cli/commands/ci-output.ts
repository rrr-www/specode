/**
 * `specode ci` extras: step outputs for `$GITHUB_OUTPUT`, the coded warnings
 * for what happened to the Decision Card comment, and the ones that keep a
 * withheld card visible (Silence Until Ready with `remediation.auto`).
 */

import { promises as fs } from 'node:fs';
import type { LoopStatus } from '../../domain/card-notify.js';
import type { PublishNote, PublishResult } from '../../adapters/github-card.js';
import type { UnsafeStateFile } from '../pipeline.js';
import type { Warnings } from './ci-env.js';
import { unsafeStateWarning } from './state-store.js';

type Env = Record<string, string | undefined>;
const STATE_FILE = '.specode/remediate.json';

/** Step outputs, in the order they are written. Names are stable; values are single-line. */
export interface CiOutputs {
  readonly ok: boolean;
  readonly tier: string;
  readonly verdict: string;
  readonly violations: number;
  readonly automerge: boolean;
  /** SPECODE_AUTOMERGE_DISARM=on: the disarm outcome the workflow confirms. */
  readonly automerge_disarm?: string;
}

/** Append `name=value` lines to `$GITHUB_OUTPUT`; a failure degrades to a warning. */
export async function writeOutputs(env: Env, outputs: CiOutputs, warnings: Warnings): Promise<void> {
  const p = env['GITHUB_OUTPUT'];
  if (p === undefined || p === '') return;
  const lines = Object.entries(outputs).map(([k, v]) => `${k}=${String(v).replace(/[\r\n]+/g, ' ')}\n`);
  try {
    await fs.appendFile(p, lines.join(''), 'utf8');
  } catch (e) {
    warnings.add(
      'OUTPUT_WRITE_FAILED',
      `could not write the step outputs to ${p}: ${e instanceof Error ? e.message : String(e)}`,
      'Without the outputs a workflow gate (for example Tier-0 auto-merge) reads them as empty and stays closed.',
      'Leave GITHUB_OUTPUT to GitHub Actions (or unset it when running locally).',
    );
  }
}

/**
 * Warn about a failing card when `remediation.auto` changes who is notified.
 * `attemptsForHead` = attempts recorded for the checked commit.
 */
export function warnAutoRemediation(status: LoopStatus, attemptsForHead: number, w: Warnings): void {
  if (status === 'in_progress' && attemptsForHead === 0) {
    w.add(
      'REMEDIATION_NOT_STARTED',
      'the failing Decision Card is withheld, but no remediation attempt is recorded for this commit',
      '`remediation.auto: true` keeps a failing card silent until the auto-remediation loop finishes; if no loop runs, nobody is notified.',
      'Run `specode remediate` for failing PRs in the workflow, or set `remediation.auto: false` in specode.yaml.',
    );
  } else if (status === 'stalled') {
    w.add(
      'REMEDIATION_STALLED',
      'this commit failed again with no remediation attempt recorded, so the Decision Card was posted',
      'With `remediation.auto: true` a second failing run on the same commit without an attempt means the loop is not running.',
      'Run `specode remediate` for failing PRs in the workflow, or set `remediation.auto: false` in specode.yaml.',
    );
  } else if (status === 'corrupt') {
    w.add(
      'REMEDIATION_STATE_INVALID',
      `${STATE_FILE} is not a valid remediation state file, so the Decision Card was posted`,
      'The state file is the circuit breaker’s memory; an unreadable one is never treated as "no attempts yet".',
      `Delete ${STATE_FILE} and re-run \`specode remediate\`.`,
    );
  }
}

/** A refused `.specode` state file (symlink, special file) is handled as invalid — say which one and why. */
export function warnUnsafeState(files: readonly UnsafeStateFile[], w: Warnings): void {
  for (const u of files.map(unsafeStateWarning)) w.add(u.code, u.message, u.why, u.fix);
}

const cards = (n: number): string => `${n} outdated Decision Card${n === 1 ? '' : 's'}`;

function warnNote(n: PublishNote, w: Warnings): void {
  if (n.code === 'delete_failed') {
    w.add(
      'CARD_DELETE_FAILED',
      `the previous Decision Card could not be deleted (${n.message}), so it was overwritten in place`,
      'A card that changes state is deleted and re-created so GitHub notifies; the card on the PR now shows the new result, but GitHub sent no notification for it.',
      'Open the PR and read the updated Decision Card.',
    );
  } else if (n.code === 'duplicates_left') {
    w.add(
      'CARD_DUPLICATE_REMAINS',
      `${cards(n.count)} could not be removed from the PR`,
      'A PR carries one Decision Card; the newest result is on the card that was updated, the older duplicates could not be deleted.',
      'Delete the older specode Decision Card comments on the PR.',
    );
  } else {
    w.add(
      'BOT_LOGIN_MISMATCH',
      `the Decision Card was posted as \`${n.actual}\`, but specode looks for its cards by \`${n.expected}\``,
      'A card is recognised by its author; with another identity the next run does not find this card and posts one more.',
      `Set \`SPECODE_BOT_LOGIN: ${n.actual}\` in the env of the \`specode ci\` step.`,
    );
  }
}

/** Coded warnings for the outcome of publishing the card (nothing for a clean create / update). */
export function warnPublish(r: PublishResult, w: Warnings): void {
  if (r.status === 'created' || r.status === 'updated' || r.status === 'recreated') {
    for (const n of r.notes ?? []) warnNote(n, w);
  } else if (r.status === 'recreate_failed') {
    const state =
      r.remaining === 0
        ? 'the PR has no card now'
        : `${cards(r.remaining)} remain${r.remaining === 1 ? 's' : ''} on the PR and the new result is on none of them`;
    const what =
      r.step === 'create'
        ? 'the previous Decision Card was deleted but the new one could not be posted'
        : 'a previous Decision Card was deleted, but another could be neither deleted nor overwritten';
    w.add('CARD_RECREATE_FAILED', `${what} (${r.message})`, `A card that changes state is deleted and re-created so GitHub notifies; that did not complete, so ${state}.`, 'Read the card in the job summary and re-run the job to post it.');
  } else if (r.status === 'forbidden') {
    w.add('COMMENT_FORBIDDEN', 'GitHub refused the Decision Card comment (403)', 'Fork PRs get a read-only GITHUB_TOKEN.', 'Read the card in the job summary; for same-repo PRs grant `issues: write`.');
  } else if (r.status === 'rate_limited') {
    w.add('COMMENT_RATE_LIMITED', 'GitHub API rate limit exhausted', 'The token has no remaining requests in this window.', 'Re-run the job after the rate-limit window resets.');
  } else if (r.status === 'skipped') {
    w.add('CARD_SCAN_INCOMPLETE', 'too many PR comments to find the existing card safely', 'Posting could create a duplicate Decision Card.', 'Delete stale specode cards on the PR, or read the card in the job summary.');
  }
}
