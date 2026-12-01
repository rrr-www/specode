/**
 * A stray positional is the same mistake before and after `--`, so both
 * carry the machine code UNEXPECTED_ARGUMENT with a Why and one-action Fix.
 */
import { describe, expect, it } from 'vitest';
import { COMMANDS, parseCli, UsageError, USAGE, usageFailure } from '../../src/cli/args.js';
import { commandUsageText } from '../../src/cli/usage-commands-ja.js';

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
  it('are UNEXPECTED_ARGUMENT for commands that take no positionals', () => {
    // `describe` and `impact` take positional file targets, like `evidence`
    // takes the recorded command after `--`; extra positionals are not strays.
    for (const c of COMMANDS.filter((x) => x !== 'describe' && x !== 'impact')) {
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

describe('environment variable documentation', () => {
  it('the global usage stays an index: language selection plus a pointer to per-command help', () => {
    // The variable lists live with the commands that read them; the global
    // help only names the global one and says where the details went.
    expect(USAGE).toContain('SPECODE_LANG');
    expect(USAGE).toContain('specode help <command>');
  });

  it('`help ci` documents the variables ci reads', () => {
    const topic = commandUsageText('ci', 'en');
    for (const name of [
      'GITHUB_TOKEN',
      'GITHUB_OUTPUT',
      'SPECODE_CI_COMMENT=off',
      'SPECODE_AUTOMERGE_DISARM',
      'GITHUB_EVENT_PATH',
      'GITHUB_STEP_SUMMARY',
      'SPECODE_BOT_LOGIN',
    ]) {
      expect(topic, name).toContain(name);
    }
  });

  it('`help mutate` and `help evidence` document the secret pass-through variables', () => {
    for (const command of ['mutate', 'evidence']) {
      const topic = commandUsageText(command, 'en');
      for (const name of [
        'SPECODE_PASS_ENV',
        'GH_TOKEN',
        'ACTIONS_RUNTIME_TOKEN',
        'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
        'SPECODE_LLM_API_KEY',
        'GIT_CONFIG_PARAMETERS',
      ]) {
        expect(topic, `${command}:${name}`).toContain(name);
      }
    }
  });
});
