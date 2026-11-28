import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  cardStaleness,
  parseCommitSha,
  shortSha,
  verifyShaDiscipline,
} from '../../src/domain/sha-discipline.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';

const shaArb = fc
  .array(fc.constantFrom(...'0123456789abcdef'.split('')), { minLength: 40, maxLength: 40 })
  .map((cs) => cs.join('') as CommitSha);

const A = 'a'.repeat(40) as CommitSha;
const B = 'b'.repeat(40) as CommitSha;
const C = 'c'.repeat(40) as CommitSha;
const S256 = 'd'.repeat(64) as CommitSha;

describe('parseCommitSha', () => {
  it('accepts 40 lowercase hex', () => {
    expect(parseCommitSha(A)).toBe(A);
    expect(parseCommitSha('0123456789abcdef'.repeat(2) + '01234567')).toBeTruthy();
  });
  it('accepts 64-hex SHA-256 object ids (git --object-format=sha256)', () => {
    expect(parseCommitSha(S256)).toBe(S256);
    expect(parseCommitSha('D'.repeat(64))).toBe(S256);
  });
  it('rejects short/long/uppercase/non-hex', () => {
    expect(parseCommitSha('abc123')).toBeNull();
    expect(parseCommitSha(A + 'f')).toBeNull();
    expect(parseCommitSha('G'.repeat(40))).toBeNull();
    expect(parseCommitSha('')).toBeNull();
    expect(parseCommitSha('d'.repeat(63))).toBeNull();
    expect(parseCommitSha('d'.repeat(65))).toBeNull();
  });
  it('trims whitespace and lowercases', () => {
    expect(parseCommitSha(`  ${A}\n`)).toBe(A);
    expect(parseCommitSha('A'.repeat(40))).toBe(A);
  });
  it('shortSha returns 7 chars', () => {
    expect(shortSha(A)).toBe('aaaaaaa');
  });
});

describe('verifyShaDiscipline', () => {
  it('verified when the checked sha is the certified sha', () => {
    const r = verifyShaDiscipline({ headSha: A, certifiedSha: A, existingCardSha: null });
    expect(r.status).toBe('verified');
    expect(r.violations).toHaveLength(0);
  });
  it('mismatch when certified sha differs from the checked sha', () => {
    const r = verifyShaDiscipline({ headSha: A, certifiedSha: B, existingCardSha: null });
    expect(r.status).toBe('mismatch');
    expect(r.violations[0]?.code).toBe('SHA_MISMATCH');
  });
  it('the mismatch message says the checked commit is not the one under review and nothing is certified', () => {
    const v = verifyShaDiscipline({ headSha: A, certifiedSha: B, existingCardSha: null }).violations[0];
    expect(v?.message).toBe('Checked commit aaaaaaa is not the commit under review (bbbbbbb); nothing is certified');
    expect(v?.message).not.toContain('certifies');
    expect(v?.why).toContain('nothing');
    expect(v?.fix).toContain('re-run `specode ci`');
  });
  it('a null certified sha is unverified, never verified', () => {
    const r = verifyShaDiscipline({ headSha: A, certifiedSha: null, existingCardSha: null });
    expect(r.status).toBe('unverified');
    expect(r.violations).toHaveLength(0);
  });
  it('a fresh card for the current head is not stale even when an older card exists', () => {
    const r = verifyShaDiscipline({ headSha: A, certifiedSha: A, existingCardSha: B });
    expect(r.status).toBe('verified');
    expect(r.violations).toHaveLength(0);
    expect(r.supersedes).toBe(B);
  });
  it('does not report supersedes when the prior card already certifies this sha', () => {
    const r = verifyShaDiscipline({ headSha: A, certifiedSha: A, existingCardSha: A });
    expect(r.supersedes).toBeUndefined();
  });
  it('mismatch takes precedence over a prior card', () => {
    const r = verifyShaDiscipline({ headSha: A, certifiedSha: B, existingCardSha: B });
    expect(r.status).toBe('mismatch');
  });
  it('merge-ref checkout: verified when the checked merge commit has the certified sha as a non-first parent', () => {
    const r = verifyShaDiscipline({ headSha: C, certifiedSha: B, existingCardSha: null, headParents: [A, B] });
    expect(r.status).toBe('verified');
    expect(r.viaMergeCommit).toBe(true);
  });
  it('a non-merge commit on top of the certified sha is still a mismatch', () => {
    const r = verifyShaDiscipline({ headSha: C, certifiedSha: B, existingCardSha: null, headParents: [B] });
    expect(r.status).toBe('mismatch');
  });
  it('a merge whose first (base-side) parent is the certified sha is a mismatch', () => {
    const r = verifyShaDiscipline({ headSha: C, certifiedSha: A, existingCardSha: null, headParents: [A, B] });
    expect(r.status).toBe('mismatch');
  });
  it('PBT: verified iff the certified sha is the checked sha (no merge parents)', () => {
    fc.assert(
      fc.property(shaArb, fc.option(shaArb), fc.option(shaArb), (head, cert, card) => {
        const r = verifyShaDiscipline({
          headSha: head,
          certifiedSha: cert ?? null,
          existingCardSha: card ?? null,
        });
        if (cert === null) return r.status === 'unverified' && r.violations.length === 0;
        if (cert !== head) return r.status === 'mismatch' && r.violations.length === 1;
        // a freshly computed result for the certified head is never stale
        return r.status === 'verified' && r.violations.length === 0;
      }),
    );
  });
});

describe('cardStaleness', () => {
  it('flags an existing card whose sha differs from the current head', () => {
    expect(cardStaleness(B, A)).toEqual({ previousSha: B, currentSha: A });
  });
  it('is null for a card that certifies the current head or no card', () => {
    expect(cardStaleness(A, A)).toBeNull();
    expect(cardStaleness(null, A)).toBeNull();
  });
});
