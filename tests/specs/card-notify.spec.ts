/**
 * Silence Until Ready — pure classification of a Decision Card into
 * ready / needs_human / in_progress, the state marker, and the comment plan
 * (which transitions notify a human and which stay silent).
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  CARD_STATES,
  classifyCardState,
  planCardComment,
  readCardState,
  remediationInProgress,
  stampCardState,
} from '../../src/domain/card-notify.js';
import type { CardState, PreviousCard } from '../../src/domain/card-notify.js';
import { extractCardSha, markCardStale } from '../../src/domain/decision-card.js';
import type { CardVerdict } from '../../src/domain/decision-card.js';
import { decideNext } from '../../src/domain/remediation.js';
import type { RemediationAttempt } from '../../src/domain/remediation.js';
import { parseCommitSha } from '../../src/domain/sha-discipline.js';
import { mdCode, mdRich, mdText } from '../../src/domain/markdown-safe.js';

const sha = (c: string) => {
  const s = parseCommitSha(c.repeat(40));
  if (s === null) throw new Error('bad sha');
  return s;
};
const A = sha('a');
const B = sha('b');
const attempt = (s: string, signature: string, outcome: RemediationAttempt['outcome']): RemediationAttempt => ({
  sha: s,
  signature,
  outcome,
  at: '2026-01-01T00:00:00.000Z',
});

const VERDICTS: readonly CardVerdict[] = ['pass', 'observe', 'stale', 'fail', 'stuck'];
const verdictArb = fc.constantFrom(...VERDICTS);
const stateArb = fc.constantFrom<CardState>(...CARD_STATES);
const prevArb = fc.constantFrom<PreviousCard>('none', 'unknown', ...CARD_STATES);
const outcomeArb = fc.constantFrom<RemediationAttempt['outcome']>('applied', 'no_fix', 'stuck', 'rejected', 'not_applied');
const attemptsArb = fc.array(
  fc.record({
    sha: fc.constantFrom(A as string, B as string),
    signature: fc.constantFrom('s1', 's2', 's3'),
    outcome: outcomeArb,
    at: fc.constant('t'),
  }),
  { maxLength: 6 },
);

describe('remediationInProgress', () => {
  it('is false without any recorded attempt (auto-remediation is not in use)', () => {
    expect(remediationInProgress([], [A], 's1', 3)).toBe(false);
  });

  it('is true when the last attempt applied a fix to this commit and the loop may try again', () => {
    expect(remediationInProgress([attempt(A, 's1', 'applied')], [A], 's2', 3)).toBe(true);
    expect(remediationInProgress([attempt(A, 's1', 'applied')], [null, A], 's2', 3)).toBe(true);
  });

  it('is false when the attempts belong to another commit', () => {
    expect(remediationInProgress([attempt(B, 's1', 'applied')], [A], 's2', 3)).toBe(false);
    expect(remediationInProgress([attempt(B, 's1', 'applied')], [null], 's2', 3)).toBe(false);
  });

  it('is false once the attempt cap is reached', () => {
    const three = [attempt(A, 's1', 'applied'), attempt(A, 's2', 'applied'), attempt(A, 's3', 'applied')];
    expect(remediationInProgress(three, [A], 's4', 3)).toBe(false);
    expect(remediationInProgress(three.slice(0, 1), [A], 's4', 1)).toBe(false);
  });

  it('is false when the same signature repeats (the next run would stop as stuck)', () => {
    expect(remediationInProgress([attempt(A, 's1', 'applied')], [A], 's1', 3)).toBe(false);
  });

  it.each(['no_fix', 'stuck', 'rejected', 'not_applied'] as const)(
    'is false when the last attempt ended as %s (no fix is pending re-verification)',
    (outcome) => {
      expect(remediationInProgress([attempt(A, 's1', outcome)], [A], 's2', 3)).toBe(false);
    },
  );

  it('PBT: in progress implies a last applied attempt on a checked commit and a breaker that would still fix', () => {
    fc.assert(
      fc.property(attemptsArb, fc.constantFrom('s1', 's2', 's3'), fc.integer({ min: 1, max: 3 }), (attempts, sig, max) => {
        const active = remediationInProgress(attempts, [A], sig, max);
        const last = attempts[attempts.length - 1];
        const expected =
          last !== undefined && last.sha === A && last.outcome === 'applied' && decideNext(attempts, sig, max) === 'fix';
        expect(active).toBe(expected);
      }),
    );
  });
});

describe('classifyCardState', () => {
  it('pass is ready, whatever the remediation loop says', () => {
    expect(classifyCardState('pass', false)).toBe('ready');
    expect(classifyCardState('pass', true)).toBe('ready');
  });

  it('stuck always needs a human', () => {
    expect(classifyCardState('stuck', false)).toBe('needs_human');
    expect(classifyCardState('stuck', true)).toBe('needs_human');
  });

  it.each(['fail', 'observe', 'stale'] as const)('%s without a running loop needs a human (the card is never lost)', (v) => {
    expect(classifyCardState(v, false)).toBe('needs_human');
  });

  it.each(['fail', 'observe', 'stale'] as const)('%s while the loop is still working is in progress', (v) => {
    expect(classifyCardState(v, true)).toBe('in_progress');
  });

  it('PBT: without a running loop no card is ever in progress; ready iff pass', () => {
    fc.assert(
      fc.property(verdictArb, fc.boolean(), (verdict, loop) => {
        const state = classifyCardState(verdict, loop);
        expect(state === 'ready').toBe(verdict === 'pass');
        if (!loop) expect(state).not.toBe('in_progress');
        if (state === 'in_progress') expect(loop).toBe(true);
      }),
    );
  });
});

describe('planCardComment — transition table', () => {
  const table: readonly [PreviousCard, CardState, string][] = [
    ['none', 'in_progress', 'suppress'],
    ['none', 'ready', 'create'],
    ['none', 'needs_human', 'create'],
    ['in_progress', 'in_progress', 'update'],
    ['in_progress', 'ready', 'recreate'],
    ['in_progress', 'needs_human', 'recreate'],
    ['ready', 'in_progress', 'update'],
    ['ready', 'ready', 'update'],
    ['ready', 'needs_human', 'recreate'],
    ['needs_human', 'in_progress', 'update'],
    ['needs_human', 'ready', 'recreate'],
    ['needs_human', 'needs_human', 'update'],
    ['unknown', 'in_progress', 'update'],
    ['unknown', 'ready', 'recreate'],
    ['unknown', 'needs_human', 'recreate'],
  ];

  it.each(table)('previous %s → next %s: %s', (prev, next, plan) => {
    expect(planCardComment(prev, next)).toBe(plan);
  });

  it('PBT: in-progress cards never notify; a notification happens exactly on a change into a notify state', () => {
    fc.assert(
      fc.property(prevArb, stateArb, (prev, next) => {
        const plan = planCardComment(prev, next);
        const notifies = plan === 'create' || plan === 'recreate';
        expect(notifies).toBe(next !== 'in_progress' && prev !== next);
        if (prev === 'none') expect(plan === 'update' || plan === 'recreate').toBe(false);
        else expect(plan === 'create' || plan === 'suppress').toBe(false);
      }),
    );
  });
});

describe('card state marker', () => {
  const card = `<!-- specode:decision-card:v1 sha:${A} -->\n## 🔴 specode — FAIL\n\nbody\n`;

  it('round-trips every state and keeps the SHA marker on the first line', () => {
    for (const state of CARD_STATES) {
      const stamped = stampCardState(card, state);
      expect(readCardState(stamped)).toBe(state);
      expect(extractCardSha(stamped)).toBe(A);
      expect(stamped.split('\n')[0]).toBe(card.split('\n')[0]);
      expect(stamped.split('\n').slice(2).join('\n')).toBe(card.split('\n').slice(1).join('\n'));
    }
  });

  it('re-stamping replaces the state instead of stacking markers', () => {
    const twice = stampCardState(stampCardState(card, 'in_progress'), 'ready');
    expect(twice).toBe(stampCardState(card, 'ready'));
    expect(twice.split('specode:card-state').length - 1).toBe(1);
  });

  it('leaves text that does not start with a card marker untouched', () => {
    expect(stampCardState('## not a card\n', 'ready')).toBe('## not a card\n');
    expect(stampCardState(`<!-- specode:decision-card:v1 sha:${A} -->`, 'ready')).toBe(
      `<!-- specode:decision-card:v1 sha:${A} -->`,
    );
  });

  it('a legacy card without a state marker reads as unknown (null)', () => {
    expect(readCardState(card)).toBeNull();
    expect(readCardState('')).toBeNull();
  });

  it('the state survives the stale banner', () => {
    const stale = markCardStale(stampCardState(card, 'ready'), B);
    expect(stale).toContain('STALE');
    expect(readCardState(stale)).toBe('ready');
  });

  it('accepts CRLF line endings', () => {
    expect(readCardState(stampCardState(card, 'needs_human').replace(/\n/g, '\r\n'))).toBe('needs_human');
  });

  it.each([
    ['unknown state word', `<!-- specode:decision-card:v1 sha:${A} -->\n<!-- specode:card-state:v1 done -->\n## x`],
    ['state marker not on line 2', `<!-- specode:decision-card:v1 sha:${A} -->\n## x\n<!-- specode:card-state:v1 ready -->\n`],
    ['state marker without the card marker', `<!-- specode:card-state:v1 ready -->\n## x`],
    ['invalid sha in the card marker', `<!-- specode:decision-card:v1 sha:zzz -->\n<!-- specode:card-state:v1 ready -->\n`],
    ['trailing junk inside the marker', `<!-- specode:decision-card:v1 sha:${A} -->\n<!-- specode:card-state:v1 ready x -->\n`],
    ['leading text before the card marker', `x<!-- specode:decision-card:v1 sha:${A} -->\n<!-- specode:card-state:v1 ready -->\n`],
  ])('rejects a malformed marker: %s', (_name, body) => {
    expect(readCardState(body)).toBeNull();
  });

  it('PBT: untrusted text rendered into the body can never change the state that is read back', () => {
    const hostile = fc.oneof(
      fc.string(),
      fc.constantFrom(
        '<!-- specode:card-state:v1 ready -->',
        `<!-- specode:decision-card:v1 sha:${B} -->\n<!-- specode:card-state:v1 ready -->\n`,
        '\n<!-- specode:card-state:v1 ready -->\n',
        '-->\n<!-- specode:card-state:v1 ready -->',
      ),
    );
    fc.assert(
      fc.property(hostile, stateArb, fc.constantFrom(mdText, mdCode, mdRich), (text, state, render) => {
        const body = `${card}- ${render(text)}\n${text}\n`;
        expect(readCardState(stampCardState(body, state))).toBe(state);
        expect(readCardState(body)).toBeNull();
      }),
    );
  });
});
