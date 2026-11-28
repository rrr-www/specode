/**
 * A stray positional is the same mistake before and after `--`, so both
 * carry the machine code UNEXPECTED_ARGUMENT with a Why and one-action Fix.
 */
import { describe, expect, it } from 'vitest';
import { COMMANDS, parseCli, UsageError, USAGE, usageFailure } from '../../src/cli/args.js';

function usageErrorOf(argv: readonly string[]): UsageError {
  try {
    parseCli(argv);
  } catch (e) {
    if (e instanceof UsageError) return e;
    throw e;
  }
  throw new Error(`expected a UsageError for: ${argv.join(' ')}`);
}

describe('stray positionals before `--`', () => {
  it('are UNEXPECTED_ARGUMENT for every command', () => {
    for (const c of COMMANDS) {
      const e = usageErrorOf([c, 'foo', '--json']);
      expect(e.code, c).toBe('UNEXPECTED_ARGUMENT');
      expect(e.command, c).toBe(c);
      expect(e.message, c).toContain('unexpected argument "foo"');
      expect(e.why.length, c).toBeGreaterThan(0);
      expect(e.fix.length, c).toBeGreaterThan(0);
    }
  });

  it('share the code with the after-`--` case', () => {
    expect(usageErrorOf(['check', 'foo', '--json']).code).toBe(usageErrorOf(['check', '--json', '--', 'foo']).code);
  });

  it('name the first stray argument, wherever the flags are', () => {
    expect(usageErrorOf(['check', 'HEAD~1', 'garbage']).message).toContain('"HEAD~1"');
    expect(usageErrorOf(['--json', 'card', '--base', 'main', 'x']).message).toContain('"x"');
  });

  it('evidence is told to put the command after `--`', () => {
    const f = usageFailure(usageErrorOf(['evidence', 'npm', 'test']));
    expect(f.code).toBe('UNEXPECTED_ARGUMENT');
    expect(f.message).toContain('after `--`');
    expect(f.fix).toContain('specode evidence');
    expect(f.fix).toContain('-- <command...>');
  });

  it('other parse errors keep USAGE', () => {
    expect(usageErrorOf(['check', '--nope']).code).toBe('USAGE');
    expect(usageErrorOf(['bogus']).code).toBe('USAGE');
    expect(usageErrorOf(['check', '--base', 'a', '--base', 'b']).code).toBe('USAGE');
  });
});

describe('USAGE — environment variables', () => {
  it('documents the variables of ci, mutate and evidence', () => {
    for (const name of [
      'GITHUB_OUTPUT',
      'SPECODE_CI_COMMENT=off',
      'SPECODE_PASS_ENV',
      'GH_TOKEN',
      'ACTIONS_RUNTIME_TOKEN',
      'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
      'SPECODE_LLM_API_KEY',
    ]) {
      expect(USAGE, name).toContain(name);
    }
  });
});
