import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { normalizeAuthorLogin, selectThreadsToResolve } from '../../src/domain/bot-threads.js';
import type { ReviewThread } from '../../src/domain/bot-threads.js';

const thread = (authorLogin: string | null): ReviewThread => ({ id: 'T', isResolved: false, isOutdated: true, authorLogin });
const BOTS = ['github-actions[bot]'];

describe('normalizeAuthorLogin (GraphQL actor → REST-style login)', () => {
  it('appends `[bot]` to a Bot actor exactly once', () => {
    expect(normalizeAuthorLogin('Bot', 'github-actions')).toBe('github-actions[bot]');
    expect(normalizeAuthorLogin('Bot', 'github-actions[bot]')).toBe('github-actions[bot]');
  });

  it('leaves every other actor type untouched', () => {
    expect(normalizeAuthorLogin('User', 'github-actions')).toBe('github-actions');
    expect(normalizeAuthorLogin('Mannequin', 'm')).toBe('m');
    expect(normalizeAuthorLogin(undefined, 'legacy[bot]')).toBe('legacy[bot]');
  });

  it('a missing or empty login stays null', () => {
    expect(normalizeAuthorLogin('Bot', undefined)).toBeNull();
    expect(normalizeAuthorLogin('Bot', null)).toBeNull();
    expect(normalizeAuthorLogin('Bot', '')).toBeNull();
    expect(normalizeAuthorLogin('User', undefined)).toBeNull();
  });

  it('PBT: idempotent, and only a Bot actor ever gains the suffix', () => {
    const login = fc.stringMatching(/^[A-Za-z0-9-]{1,20}$/);
    const type = fc.constantFrom('Bot', 'User', 'Organization', 'Mannequin', 'EnterpriseUserAccount', undefined);
    fc.assert(
      fc.property(type, login, (t, l) => {
        const once = normalizeAuthorLogin(t, l);
        expect(normalizeAuthorLogin(t, once)).toBe(once);
        expect(once).toBe(t === 'Bot' ? `${l}[bot]` : l);
      }),
    );
  });
});

describe('selectThreadsToResolve keeps its contract after normalization', () => {
  it('a normalized Bot login is selected; the same login from a User is not', () => {
    expect(selectThreadsToResolve([thread(normalizeAuthorLogin('Bot', 'github-actions'))], BOTS)).toHaveLength(1);
    expect(selectThreadsToResolve([thread(normalizeAuthorLogin('User', 'github-actions'))], BOTS)).toHaveLength(0);
  });

  it('a human login listed in botLogins is still never selected', () => {
    expect(selectThreadsToResolve([thread('alice')], ['alice'])).toHaveLength(0);
  });
});
