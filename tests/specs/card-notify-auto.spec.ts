/**
 * Silence Until Ready with the explicit opt-in `remediation.auto`:
 * `loopStatus` decides whether a failing card is withheld. Without the
 * opt-in the earlier (narrow) rule is kept unchanged; with it, every failing
 * card is withheld until the circuit breaker trips, the state file is
 * corrupt, or the same commit fails twice with no attempt recorded.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  attemptsForCommit,
  classifyCardState,
  loopStatus,
  planCardComment,
  remediationInProgress,
} from '../../src/domain/card-notify.js';
import type { LoopContext, PreviousCard } from '../../src/domain/card-notify.js';
import type { CardVerdict } from '../../src/domain/decision-card.js';
import { decideNext } from '../../src/domain/remediation.js';
import type { RemediationAttempt } from '../../src/domain/remediation.js';
import { parseCommitSha } from '../../src/domain/sha-discipline.js';
import { parseConfig } from '../../src/domain/config.js';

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
  at: 't',
});
const ctx = (over: Partial<LoopContext>): LoopContext => ({
  auto: true,
  attempts: [],
  shas: [A],
  currentSignature: 'now',
  maxAttempts: 3,
  stateCorrupt: false,
  previousFailedSameCommit: false,
  ...over,
});

const outcomeArb = fc.constantFrom<RemediationAttempt['outcome']>('applied', 'no_fix', 'stuck', 'rejected', 'not_applied');
const attemptsArb = fc.array(
  fc.record({
    sha: fc.constantFrom(A as string, B as string),
    signature: fc.constantFrom('s1', 's2', 'now'),
    outcome: outcomeArb,
    at: fc.constant('t'),
  }),
  { maxLength: 6 },
);
const ctxArb = fc.record({
  auto: fc.boolean(),
  attempts: attemptsArb,
  shas: fc.constantFrom([A], [B], [null, A], [null]),
  currentSignature: fc.constantFrom('s1', 's2', 'now'),
  maxAttempts: fc.integer({ min: 1, max: 3 }),
  stateCorrupt: fc.boolean(),
  previousFailedSameCommit: fc.boolean(),
});
const VERDICTS: readonly CardVerdict[] = ['pass', 'observe', 'stale', 'fail', 'stuck'];

describe('config: remediation.auto is optional and off by default', () => {
  const MIN = 'version: 1\nspecPaths: ["tests/**"]\n';
  it('defaults to false (minimal config and a remediation section without it)', () => {
    const min = parseConfig(MIN);
    expect(min.ok && min.value.remediation.auto).toBe(false);
    const partial = parseConfig(`${MIN}remediation:\n  maxAttempts: 2\n`);
    expect(partial.ok && partial.value.remediation).toEqual({ maxAttempts: 2, maxEditsPerRun: 20, auto: false });
  });

  it('accepts true and rejects a non-boolean', () => {
    const on = parseConfig(`${MIN}remediation:\n  auto: true\n`);
    expect(on.ok && on.value.remediation.auto).toBe(true);
    expect(parseConfig(`${MIN}remediation:\n  auto: "yes"\n`).ok).toBe(false);
  });
});

describe('loopStatus — auto: false keeps the earlier rule exactly', () => {
  it('no attempts, attempts for another commit, a corrupt file: idle (the FAIL card notifies)', () => {
    expect(loopStatus(ctx({ auto: false }))).toBe('idle');
    expect(loopStatus(ctx({ auto: false, attempts: [attempt(B, 's1', 'applied')] }))).toBe('idle');
    expect(loopStatus(ctx({ auto: false, stateCorrupt: true }))).toBe('idle');
    expect(loopStatus(ctx({ auto: false, previousFailedSameCommit: true }))).toBe('idle');
  });

  it('last attempt applied to this commit and the breaker allows another: in_progress', () => {
    expect(loopStatus(ctx({ auto: false, attempts: [attempt(A, 's1', 'applied')] }))).toBe('in_progress');
  });

  it('PBT: equals remediationInProgress for every input, whatever the auto-only fields say', () => {
    fc.assert(
      fc.property(ctxArb, (c) => {
        const legacy = remediationInProgress(c.attempts, c.shas, c.currentSignature, c.maxAttempts);
        expect(loopStatus({ ...c, auto: false })).toBe(legacy ? 'in_progress' : 'idle');
      }),
    );
  });
});

describe('loopStatus — auto: true withholds until the breaker trips', () => {
  it('no state file / no attempts yet: in_progress', () => {
    expect(loopStatus(ctx({}))).toBe('in_progress');
  });

  it('attempts recorded for another commit: in_progress', () => {
    expect(loopStatus(ctx({ attempts: [attempt(B, 's1', 'applied')] }))).toBe('in_progress');
    expect(loopStatus(ctx({ attempts: [attempt(B, 's1', 'no_fix')], shas: [null] }))).toBe('in_progress');
  });

  it.each(['applied', 'no_fix', 'rejected', 'not_applied'] as const)('last attempt %s below the cap: in_progress', (o) => {
    expect(loopStatus(ctx({ attempts: [attempt(A, 's1', o)] }))).toBe('in_progress');
  });

  it('cap reached: exhausted', () => {
    const three = [attempt(A, 's1', 'applied'), attempt(A, 's2', 'applied'), attempt(A, 's3', 'applied')];
    expect(loopStatus(ctx({ attempts: three }))).toBe('exhausted');
    expect(loopStatus(ctx({ attempts: three.slice(0, 1), maxAttempts: 1 }))).toBe('exhausted');
  });

  it('same signature as the previous attempt: exhausted', () => {
    expect(loopStatus(ctx({ attempts: [attempt(A, 'now', 'applied')] }))).toBe('exhausted');
  });

  it('last attempt stuck: exhausted', () => {
    expect(loopStatus(ctx({ attempts: [attempt(A, 's1', 'stuck')] }))).toBe('exhausted');
    expect(loopStatus(ctx({ attempts: [attempt(B, 's1', 'stuck')] }))).toBe('exhausted');
  });

  it('corrupt state file: corrupt (never treated as "no attempts")', () => {
    expect(loopStatus(ctx({ stateCorrupt: true }))).toBe('corrupt');
  });

  it('safety valve: the same commit already failed on the card and still has no attempt: stalled', () => {
    expect(loopStatus(ctx({ previousFailedSameCommit: true }))).toBe('stalled');
    expect(loopStatus(ctx({ previousFailedSameCommit: true, attempts: [attempt(B, 's1', 'applied')] }))).toBe('stalled');
  });

  it('safety valve stays closed once an attempt is recorded for the commit', () => {
    expect(loopStatus(ctx({ previousFailedSameCommit: true, attempts: [attempt(A, 's1', 'applied')] }))).toBe('in_progress');
  });

  it('PBT: in_progress iff not corrupt, last not stuck, breaker says fix, and the valve is closed', () => {
    fc.assert(
      fc.property(ctxArb, (c) => {
        const last = c.attempts[c.attempts.length - 1];
        const expected =
          !c.stateCorrupt &&
          last?.outcome !== 'stuck' &&
          decideNext(c.attempts, c.currentSignature, c.maxAttempts) === 'fix' &&
          !(c.previousFailedSameCommit && attemptsForCommit(c.attempts, c.shas) === 0);
        expect(loopStatus({ ...c, auto: true }) === 'in_progress').toBe(expected);
      }),
    );
  });

  it('PBT: never in_progress at or above the cap, and never idle', () => {
    fc.assert(
      fc.property(ctxArb, (c) => {
        const s = loopStatus({ ...c, auto: true });
        expect(s).not.toBe('idle');
        if (c.attempts.length >= c.maxAttempts) expect(s).not.toBe('in_progress');
      }),
    );
  });

  it('PBT: opting in never turns a withheld card into a notifying one unless the breaker tripped, the file is corrupt, or the valve fired', () => {
    fc.assert(
      fc.property(ctxArb, (c) => {
        const off = loopStatus({ ...c, auto: false });
        const on = loopStatus({ ...c, auto: true });
        if (off === 'in_progress') expect(['in_progress', 'corrupt']).toContain(on);
      }),
    );
  });
});

describe('attemptsForCommit', () => {
  it('counts attempts recorded for any of the given commits, ignoring null', () => {
    const list = [attempt(A, 's1', 'applied'), attempt(B, 's2', 'no_fix'), attempt(A, 's3', 'applied')];
    expect(attemptsForCommit(list, [A])).toBe(2);
    expect(attemptsForCommit(list, [null, B])).toBe(1);
    expect(attemptsForCommit(list, [null])).toBe(0);
    expect(attemptsForCommit([], [A])).toBe(0);
  });
});

describe('state classification over loopStatus', () => {
  it('PBT: pass is always ready; a failing card is in_progress only while the loop is in_progress', () => {
    fc.assert(
      fc.property(fc.constantFrom(...VERDICTS), ctxArb, (verdict, c) => {
        const status = loopStatus(c);
        const state = classifyCardState(verdict, status === 'in_progress');
        if (verdict === 'pass') expect(state).toBe('ready');
        else if (verdict === 'stuck') expect(state).toBe('needs_human');
        else expect(state).toBe(status === 'in_progress' ? 'in_progress' : 'needs_human');
      }),
    );
  });
});

describe('transitions with auto: true (ci runs before the loop starts)', () => {
  const step = (previous: PreviousCard, verdict: CardVerdict, c: LoopContext) => {
    const state = classifyCardState(verdict, loopStatus(c) === 'in_progress');
    return { state, plan: planCardComment(previous, state) };
  };

  it('first failing run, loop not started: no comment is created', () => {
    expect(step('none', 'fail', ctx({}))).toEqual({ state: 'in_progress', plan: 'suppress' });
  });

  it('fix applied, still failing: still silent', () => {
    expect(step('none', 'fail', ctx({ attempts: [attempt(A, 's1', 'applied')] }))).toEqual({ state: 'in_progress', plan: 'suppress' });
    expect(step('ready', 'fail', ctx({ attempts: [attempt(A, 's1', 'applied')] }))).toEqual({ state: 'in_progress', plan: 'update' });
  });

  it('fix applied, now passing: one notifying comment', () => {
    expect(step('none', 'pass', ctx({ attempts: [attempt(A, 's1', 'applied')] }))).toEqual({ state: 'ready', plan: 'create' });
    expect(step('in_progress', 'pass', ctx({}))).toEqual({ state: 'ready', plan: 'recreate' });
  });

  it('cap reached while failing: one notifying comment', () => {
    const three = [attempt(A, 's1', 'applied'), attempt(A, 's2', 'applied'), attempt(A, 's3', 'applied')];
    expect(step('none', 'fail', ctx({ attempts: three }))).toEqual({ state: 'needs_human', plan: 'create' });
    expect(step('in_progress', 'fail', ctx({ attempts: three }))).toEqual({ state: 'needs_human', plan: 'recreate' });
  });

  it('valve: second failing run on the same commit without an attempt notifies once, then stays quiet', () => {
    expect(step('in_progress', 'fail', ctx({ previousFailedSameCommit: true }))).toEqual({ state: 'needs_human', plan: 'recreate' });
    expect(step('needs_human', 'fail', ctx({ previousFailedSameCommit: true }))).toEqual({ state: 'needs_human', plan: 'update' });
  });
});
