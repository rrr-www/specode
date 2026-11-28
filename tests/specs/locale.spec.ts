/**
 * Spec: output language resolution.
 * Precedence: SPECODE_LANG → specode.yaml `language` → POSIX locale
 * (LC_ALL, then LC_MESSAGES, then LANG) → English. Pure and total.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseLocaleTag, resolveLocale } from '../../src/domain/locale.js';

describe('parseLocaleTag', () => {
  it.each([
    ['ja', 'ja'],
    ['ja_JP.UTF-8', 'ja'],
    ['ja-JP', 'ja'],
    ['JA', 'ja'],
    ['en', 'en'],
    ['en_US.UTF-8', 'en'],
    ['C', 'en'],
    ['C.UTF-8', 'en'],
    ['POSIX', 'en'],
  ] as const)('%s → %s', (raw, want) => {
    expect(parseLocaleTag(raw)).toBe(want);
  });

  it.each([undefined, '', '   ', 'fr_FR.UTF-8', 'jav', 'english'])('%s is not a supported tag', (raw) => {
    expect(parseLocaleTag(raw)).toBeNull();
  });
});

describe('resolveLocale', () => {
  it('defaults to English with no hint at all', () => {
    expect(resolveLocale({})).toBe('en');
  });

  it('SPECODE_LANG wins over the config and the OS locale', () => {
    expect(resolveLocale({ SPECODE_LANG: 'en', LANG: 'ja_JP.UTF-8' }, 'ja')).toBe('en');
    expect(resolveLocale({ SPECODE_LANG: 'ja', LANG: 'C.UTF-8' }, 'en')).toBe('ja');
  });

  it('an unsupported SPECODE_LANG is ignored, not an error', () => {
    expect(resolveLocale({ SPECODE_LANG: 'fr', LANG: 'ja_JP.UTF-8' })).toBe('ja');
    expect(resolveLocale({ SPECODE_LANG: 'fr' }, 'ja')).toBe('ja');
  });

  it('the config language wins over the OS locale', () => {
    expect(resolveLocale({ LANG: 'ja_JP.UTF-8' }, 'en')).toBe('en');
    expect(resolveLocale({ LANG: 'en_US.UTF-8' }, 'ja')).toBe('ja');
  });

  it('follows POSIX precedence: LC_ALL, then LC_MESSAGES, then LANG', () => {
    expect(resolveLocale({ LANG: 'ja_JP.UTF-8' })).toBe('ja');
    expect(resolveLocale({ LC_MESSAGES: 'ja_JP.UTF-8', LANG: 'en_US.UTF-8' })).toBe('ja');
    expect(resolveLocale({ LC_ALL: 'C', LC_MESSAGES: 'ja_JP.UTF-8', LANG: 'ja_JP.UTF-8' })).toBe('en');
    expect(resolveLocale({ LC_ALL: '', LANG: 'ja_JP.UTF-8' })).toBe('ja');
  });

  it('an OS locale specode does not speak falls back to English', () => {
    expect(resolveLocale({ LANG: 'fr_FR.UTF-8' })).toBe('en');
  });

  it('is total and deterministic for any environment (PBT)', () => {
    const val = fc.option(fc.string(), { nil: undefined });
    fc.assert(
      fc.property(
        fc.record({ SPECODE_LANG: val, LC_ALL: val, LC_MESSAGES: val, LANG: val }),
        fc.option(fc.constantFrom('en' as const, 'ja' as const), { nil: undefined }),
        (env, configured) => {
          const a = resolveLocale(env, configured);
          expect(['en', 'ja']).toContain(a);
          expect(resolveLocale(env, configured)).toBe(a);
          if (parseLocaleTag(env.SPECODE_LANG) === null && configured !== undefined) expect(a).toBe(configured);
        },
      ),
    );
  });
});
