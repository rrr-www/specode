/**
 * Did-you-mean suggestions: a mistyped command, option or hook name that is
 * one or two edits from a real one names the closest candidate in the usage
 * error. Anything further away gets no hint (a wrong guess is worse than
 * none), the error contract (code, Why, Fix) is unchanged, and the hint is
 * translated with the rest of the message.
 */

import { describe, expect, it } from 'vitest';
import { parseCli, UsageError, usageFailure } from '../../src/cli/args.js';
import { suggestName } from '../../src/domain/suggest.js';
import { formatFailure } from '../../src/cli/errors.js';

function usageErrorOf(argv: readonly string[]): UsageError {
  try {
    parseCli(argv);
  } catch (e) {
    if (e instanceof UsageError) return e;
    throw e;
  }
  throw new Error(`expected a UsageError for: ${argv.join(' ')}`);
}

describe('suggestName — closest candidate within a small edit distance', () => {
  it('returns the closest candidate at distance ≤ 2', () => {
    expect(suggestName('chek', ['init', 'check', 'lock'])).toBe('check');
    expect(suggestName('stat', ['init', 'check', 'stats'])).toBe('stats');
    expect(suggestName('resolv-threads', ['resolve-threads', 'check'])).toBe('resolve-threads');
    expect(suggestName('dryrun', ['dry-run', 'base'])).toBe('dry-run');
  });

  it('breaks distance ties lexicographically, so the hint never depends on candidate order', () => {
    const both = ['gc', 'ci', 'card']; // 'c' → 'ci' and 'c' → 'gc' are both distance 1
    expect(suggestName('c', both)).toBe('ci');
    expect(suggestName('c', [...both].reverse())).toBe('ci');
  });

  it('returns null when nothing is close — a wrong guess is worse than none', () => {
    expect(suggestName('bogus', ['init', 'check', 'lock'])).toBeNull();
    expect(suggestName('zzz', ['json', 'cwd'])).toBeNull();
  });

  it('never suggests when the distance is no shorter than the longer word', () => {
    // 'a' → 'ci' is distance 2, but with two characters in play that is a
    // guess, not a typo correction.
    expect(suggestName('a', ['ci', 'gc'])).toBeNull();
    expect(suggestName('', ['ci'])).toBeNull();
  });
});

describe('unknown command — did you mean', () => {
  it('a near-miss command names the closest real command', () => {
    expect(usageErrorOf(['chek']).message).toContain('did you mean "check"');
    expect(usageErrorOf(['resolv-threads']).message).toContain('did you mean "resolve-threads"');
    expect(usageErrorOf(['stat']).message).toContain('did you mean "stats"');
  });

  it('a far-off command gets no hint', () => {
    expect(usageErrorOf(['bogus']).message).not.toContain('did you mean');
    expect(usageErrorOf(['toString']).message).not.toContain('did you mean');
  });

  it('the error contract is unchanged: USAGE code, same Why and Fix', () => {
    const f = usageFailure(usageErrorOf(['chek']));
    expect(f.code).toBe('USAGE');
    expect(f.why).toBe('The command line could not be parsed.');
    expect(f.fix).toContain('specode --help');
  });
});

describe('unknown option — did you mean', () => {
  it('a near-miss option names the closest option valid for that command', () => {
    expect(usageErrorOf(['check', '--bas', 'main']).message).toContain("did you mean '--base'");
    expect(usageErrorOf(['check', '--al']).message).toContain("did you mean '--all'");
  });

  it('global options are candidates on every command', () => {
    expect(usageErrorOf(['check', '--jso']).message).toContain("did you mean '--json'");
  });

  it('an option that belongs to another command is not suggested from afar', () => {
    // --reason is a `lock` option: suggesting it for `check` would be wrong.
    expect(usageErrorOf(['check', '--reason', 'x']).message).not.toContain('did you mean');
  });

  it('a far-off option gets no hint', () => {
    expect(usageErrorOf(['check', '--zzzz']).message).not.toContain('did you mean');
  });
});

describe('hook positional — did you mean', () => {
  it('a mistyped hook name points at the real one', () => {
    expect(usageErrorOf(['hook', 'stpo']).message).toContain('did you mean "stop"');
  });
});

describe('Japanese output', () => {
  it('translates the suggestion with the rest of the usage error', () => {
    const out = formatFailure(usageFailure(usageErrorOf(['chek'])), false, 'ja');
    expect(out).toContain('もしかして');
    expect(out).toContain('"check"');
  });
});
