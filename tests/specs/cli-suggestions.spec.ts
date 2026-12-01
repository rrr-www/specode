/**
 * Did-you-mean suggestions: a mistyped command, flag or named positional names
 * the closest valid spelling instead of dumping the whole list, so a newcomer
 * can fix the typo in one try. The matcher itself is a pure domain function —
 * deterministic, bounded, and case-insensitive.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { COMMANDS, parseCli, UsageError, usageFailure } from '../../src/cli/args.js';
import { suggestName } from '../../src/domain/suggest.js';

function usageErrorOf(argv: readonly string[]): UsageError {
  try {
    parseCli(argv);
  } catch (e) {
    if (e instanceof UsageError) return e;
    throw e;
  }
  throw new Error(`expected a UsageError for: ${argv.join(' ')}`);
}

describe('suggestName — the pure matcher', () => {
  it('returns the input itself when it is a candidate', () => {
    expect(suggestName('check', COMMANDS)).toBe('check');
    // an exact match under a different case still names the real spelling
    expect(suggestName('CHECK', COMMANDS)).toBe('check');
  });

  it('returns the closest candidate within two edits', () => {
    expect(suggestName('chek', COMMANDS)).toBe('check');
    expect(suggestName('statsz', COMMANDS)).toBe('stats');
    expect(suggestName('look', COMMANDS)).toBe('lock');
  });

  it('returns undefined when nothing is close enough', () => {
    expect(suggestName('bogus', COMMANDS)).toBeUndefined();
    expect(suggestName('xyzzy-plugh', COMMANDS)).toBeUndefined();
  });

  it('empty input or no candidates never suggests', () => {
    expect(suggestName('', COMMANDS)).toBeUndefined();
    expect(suggestName('   ', COMMANDS)).toBeUndefined();
    expect(suggestName('check', [])).toBeUndefined();
  });

  it('resolves a tie to the first candidate in the given order', () => {
    // 'c' is one edit away from both 'gc' and 'ci'; the answer is fixed.
    expect(suggestName('c', ['gc', 'ci'])).toBe('gc');
    expect(suggestName('c', ['ci', 'gc'])).toBe('ci');
  });

  it('PBT: the result is always a candidate or undefined — never invented', () => {
    fc.assert(
      fc.property(fc.string(), fc.array(fc.constantFrom(...COMMANDS)), (input, candidates) => {
        const s = suggestName(input, candidates);
        if (s !== undefined) expect(candidates).toContain(s);
      }),
    );
  });

  it('PBT: any candidate typed correctly (any case) is returned unchanged', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...COMMANDS),
        fc.array(fc.constantFrom(...COMMANDS), { minLength: 1 }),
        (name, candidates) => {
          const s = suggestName(name.toUpperCase(), candidates.includes(name) ? candidates : [name, ...candidates]);
          expect(s).toBe(name);
        },
      ),
    );
  });
});

describe('an unknown command names the closest one', () => {
  it('a close typo gets a suggestion and a Fix pointing at that command', () => {
    const e = usageErrorOf(['chek']);
    expect(e.code).toBe('USAGE');
    expect(e.message).toContain('did you mean "check"');
    expect(e.fix).toContain('specode help check');
  });

  it('suggestions are case-insensitive', () => {
    expect(usageErrorOf(['CHEK']).message).toContain('did you mean "check"');
  });

  it('nothing close keeps the full list, no suggestion', () => {
    const e = usageErrorOf(['bogus']);
    expect(e.message).toContain('expected one of');
    expect(e.message).not.toContain('did you mean');
  });
});

describe('an unknown flag names the closest option', () => {
  it('a command-option typo suggests that option and points at its topic', () => {
    const e = usageErrorOf(['check', '--baze', 'x']);
    expect(e.command).toBe('check');
    expect(e.message).toContain('did you mean "--base"');
    expect(e.fix).toContain('specode help check');
  });

  it('a global-flag suggestion points at `specode --help`, which lists it', () => {
    // `specode help check` documents only check's own options — sending a
    // newcomer there for --json would dead-end the hint.
    for (const argv of [['check', '--josn'], ['--josn', 'check']]) {
      const e = usageErrorOf(argv);
      expect(e.message, argv.join(' ')).toContain('did you mean "--json"');
      expect(e.fix, argv.join(' ')).toContain('specode --help');
      expect(e.fix, argv.join(' ')).not.toContain('specode help check');
    }
  });

  it('a value flag that swallowed a typo of a command names it', () => {
    const e = usageErrorOf(['--config', 'chek']);
    expect(e.code).toBe('COMMAND_MISSING');
    expect(e.message).toContain('did you mean "check"');
    expect(e.fix).toContain('specode check --config <path>');
  });

  it('a swallowed value that looks like a path gets the generic Fix', () => {
    // '/x' is two edits from 'gc' — but it is a path, not a command typo.
    for (const e of [usageErrorOf(['--cwd', '/x']), usageErrorOf(['--config', 'cfg.yaml'])]) {
      expect(e.code).toBe('COMMAND_MISSING');
      expect(e.message).not.toContain('did you mean');
    }
  });

  it('a second positional that is itself a typo still gets a suggestion', () => {
    expect(usageErrorOf(['help', 'check', 'lokc']).message).toContain('did you mean "lock"');
  });

  it('a short option typo does not suggest a long name', () => {
    expect(usageErrorOf(['check', '-z']).message).not.toContain('did you mean "--');
  });

  it('a far flag keeps the repaired node message without a suggestion', () => {
    const e = usageErrorOf(['check', '--nope']);
    expect(e.message).toContain(`'-- "--nope"'`);
    expect(e.message).not.toContain('did you mean');
    expect(e.fix).toContain('specode --help');
  });
});

describe('named positionals suggest their own value list', () => {
  it('`help` suggests a command', () => {
    const e = usageErrorOf(['help', 'chek']);
    expect(e.code).toBe('UNEXPECTED_ARGUMENT');
    expect(e.message).toContain('did you mean "check"');
  });

  it('`completion` suggests a shell', () => {
    const e = usageErrorOf(['completion', 'zhs']);
    expect(e.message).toContain('did you mean "zsh"');
  });

  it('`hook` suggests the hook name', () => {
    const e = usageErrorOf(['hook', 'stp']);
    expect(e.message).toContain('did you mean "stop"');
  });

  it('a far positional keeps the plain error', () => {
    expect(usageErrorOf(['help', 'bogus']).message).not.toContain('did you mean');
    expect(usageErrorOf(['completion', 'powershell']).message).not.toContain('did you mean');
  });
});

describe('the suggestion rides the normal failure contract', () => {
  it('usageFailure still carries code + Why + a single-action Fix', () => {
    const f = usageFailure(usageErrorOf(['chek']));
    expect(f.code).toBe('USAGE');
    expect(f.message).toContain('did you mean "check"');
    expect(f.why.length).toBeGreaterThan(0);
    expect(f.fix.length).toBeGreaterThan(0);
  });
});
