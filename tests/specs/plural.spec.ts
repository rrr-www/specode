/**
 * `src/domain/plural.ts`: English count agreement for user-facing text.
 * `noun` picks the form for a count, `plural` renders `<n> <form>`.
 * Singular is used only for exactly 1 — zero, negatives, and every other
 * count take the plural form; an explicit `many` overrides the `s` suffix.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { noun, plural } from '../../src/domain/plural.js';

describe('noun: form selection', () => {
  it('returns the singular form for exactly 1', () => {
    expect(noun(1, 'file')).toBe('file');
    expect(noun(1, 'branch', 'branches')).toBe('branch');
  });
  it('returns the plural form for 0 and every count other than 1', () => {
    expect(noun(0, 'file')).toBe('files');
    expect(noun(2, 'file')).toBe('files');
    expect(noun(-1, 'file')).toBe('files');
  });
  it('uses an explicit plural form when given', () => {
    expect(noun(0, 'branch', 'branches')).toBe('branches');
    expect(noun(2, 'spec-looking file')).toBe('spec-looking files');
  });
  it('defaults the plural form to the singular plus s', () => {
    expect(noun(7, 'violation')).toBe('violations');
  });
});

describe('plural: rendered counts', () => {
  it('renders `<n> <singular>` for 1 and `<n> <plural>` otherwise', () => {
    expect(plural(1, 'violation')).toBe('1 violation');
    expect(plural(0, 'violation')).toBe('0 violations');
    expect(plural(3, 'spec file')).toBe('3 spec files');
    expect(plural(1, 'branch', 'branches')).toBe('1 branch');
    expect(plural(2, 'branch', 'branches')).toBe('2 branches');
  });
  it('renders the count before the noun for arbitrary integers', () => {
    fc.assert(
      fc.property(fc.integer(), (n) => {
        const out = plural(n, 'file');
        expect(out.startsWith(`${n} `)).toBe(true);
        expect(out).toBe(`${n} ${noun(n, 'file')}`);
      }),
    );
  });
  it('is singular exactly when n is 1', () => {
    fc.assert(
      fc.property(fc.integer(), (n) => {
        expect(plural(n, 'file').endsWith('file')).toBe(n === 1);
      }),
    );
  });
});
