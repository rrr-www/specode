/**
 * CLI usage contract: a missing command is a coded error (never silent help),
 * arguments after `--` are rejected except for `evidence`, and the USAGE /
 * README command summaries describe what the commands actually do.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMANDS, parseCli, UsageError, USAGE, usageFailure, wantsJson } from '../../src/cli/args.js';
import { usageText } from '../../src/cli/usage-ja.js';

function usageErrorOf(argv: readonly string[]): UsageError {
  try {
    parseCli(argv);
  } catch (e) {
    if (e instanceof UsageError) return e;
    throw e;
  }
  throw new Error(`expected a UsageError for: ${argv.join(' ')}`);
}

describe('a missing command is an error, not help', () => {
  it('no arguments at all → COMMAND_MISSING', () => {
    expect(usageErrorOf([]).code).toBe('COMMAND_MISSING');
  });

  it('only global flags (no --help / --version) → COMMAND_MISSING', () => {
    expect(usageErrorOf(['--json']).code).toBe('COMMAND_MISSING');
    expect(usageErrorOf(['--cwd', '/x']).code).toBe('COMMAND_MISSING');
    expect(usageErrorOf(['--']).code).toBe('COMMAND_MISSING');
    expect(usageErrorOf(['--', 'check']).code).toBe('COMMAND_MISSING');
  });

  it('a value flag that swallowed the command name says so in the Fix', () => {
    const e = usageErrorOf(['--config', 'check']);
    expect(e.code).toBe('COMMAND_MISSING');
    expect(e.message).toContain('--config');
    expect(e.message).toContain('"check"');
    expect(e.fix).toContain('specode check --config <path>');
    expect(usageErrorOf(['--json', '--cwd', 'lock']).fix).toContain('specode lock --cwd <path>');
  });

  it('every command name is recognised as a swallowed command', () => {
    for (const c of COMMANDS) expect(usageErrorOf(['--config', c]).fix).toContain(`specode ${c} --config <path>`);
  });

  it('a value that is not a command name gets the generic Fix', () => {
    const e = usageErrorOf(['--config', 'c.yaml']);
    expect(e.code).toBe('COMMAND_MISSING');
    expect(e.fix).not.toContain('c.yaml');
    expect(e.fix).toContain('specode check');
  });

  it('--help and --version without a command are still not errors', () => {
    expect(parseCli(['--help'])).toMatchObject({ command: null, options: { help: true } });
    expect(parseCli(['-h', '--json'])).toMatchObject({ command: null, options: { help: true, json: true } });
    expect(parseCli(['--version'])).toMatchObject({ command: null, options: { version: true } });
    expect(parseCli(['--config', 'check', '--help']).options['help']).toBe(true);
  });

  it('a command given after the flag value still parses', () => {
    expect(parseCli(['--config', 'check', 'lock'])).toMatchObject({ command: 'lock', options: { config: 'check' } });
  });
});

describe('Object.prototype names are not commands', () => {
  const names = ['toString', 'constructor', 'hasOwnProperty', '__proto__', 'valueOf'];

  it.each(names)('`%s` is an unknown command, exactly like `bogus`', (name) => {
    const e = usageErrorOf([name, '--json']);
    const bogus = usageErrorOf(['bogus', '--json']);
    expect(e.code).toBe('USAGE');
    expect(e.command).toBeNull();
    expect(e.message).toBe(bogus.message.replace('"bogus"', `"${name}"`));
  });

  it.each(names)('`--config %s` without a command gets the generic Fix', (name) => {
    const e = usageErrorOf(['--config', name]);
    expect(e.code).toBe('COMMAND_MISSING');
    expect(e.fix).not.toContain(`specode ${name}`);
  });
});

describe('arguments after `--`', () => {
  it('are rejected for every command except evidence', () => {
    for (const c of COMMANDS.filter((x) => x !== 'evidence')) {
      const e = usageErrorOf([c, '--', 'foo']);
      expect(e.code, c).toBe('UNEXPECTED_ARGUMENT');
      expect(e.command, c).toBe(c);
      expect(e.message, c).toContain('"foo"');
      expect(e.fix, c).toContain('--');
    }
  });

  it('are rejected even when flags precede the separator', () => {
    expect(usageErrorOf(['check', '--base', 'main', '--', '--all']).code).toBe('UNEXPECTED_ARGUMENT');
    expect(usageErrorOf(['--json', 'card', '--', 'x', 'y']).message).toContain('"x"');
  });

  it('a bare trailing `--` carries no arguments and is accepted', () => {
    expect(parseCli(['check', '--'])).toMatchObject({ command: 'check', positionals: [] });
  });

  it('evidence still receives everything after the first `--`', () => {
    expect(parseCli(['evidence', '--', 'npm', 'test', '--', '--json']).positionals).toEqual(['npm', 'test', '--', '--json']);
  });
});

describe('usageFailure — code + Why + single-action Fix', () => {
  it('carries the specific code, Why and Fix of the usage error', () => {
    const f = usageFailure(usageErrorOf(['--config', 'check']));
    expect(f.code).toBe('COMMAND_MISSING');
    expect(f.message).toContain('--config');
    expect(f.why.length).toBeGreaterThan(0);
    expect(f.fix).toContain('specode check --config <path>');
  });

  it("repairs the unclosed quote in node's unknown-option message", () => {
    // node's parseArgs ends its hint with `as in '-- "--x"` — the opening single
    // quote of the example is never closed. Showing broken punctuation erodes
    // trust in every other message, so specode repairs it.
    const e = usageErrorOf(['check', '--nope']);
    expect(e.message).toContain(`'-- "--nope"'`);
    expect(e.message).not.toMatch(/as in '-- "[^']+"$/);
  });

  it('plain parse errors keep the stable USAGE code', () => {
    const f = usageFailure(usageErrorOf(['check', '--nope']));
    expect(f.code).toBe('USAGE');
    expect(f.fix).toContain('specode --help');
    expect(usageFailure(usageErrorOf(['bogus'])).code).toBe('USAGE');
    // a stray positional is UNEXPECTED_ARGUMENT, the same code it gets after `--`
    expect(usageFailure(usageErrorOf(['check', 'HEAD~1'])).code).toBe('UNEXPECTED_ARGUMENT');
  });
});

describe('wantsJson — is --json a flag of specode itself?', () => {
  it('is true before or after the command', () => {
    expect(wantsJson(['--json'])).toBe(true);
    expect(wantsJson(['check', '--nope', '--json'])).toBe(true);
    expect(wantsJson(['check', '--json', '--', 'foo'])).toBe(true);
  });
  it('ignores a --json that belongs to the recorded command after `--`', () => {
    expect(wantsJson(['evidence', 'oops', '--', 'npm', 'test', '--json'])).toBe(false);
    expect(wantsJson(['check'])).toBe(false);
  });
});

describe('command summaries match the implementation', () => {
  const readme = readFileSync(join(import.meta.dirname, '..', '..', 'README.en.md'), 'utf8');
  const line = (text: string, re: RegExp): string => text.split('\n').find((l) => re.test(l)) ?? '';

  it('mutate: changed tier2 source files — never spec or test files', () => {
    for (const l of [line(USAGE, /^\s+mutate\s+Diff/), line(readme, /^\| `specode mutate/)]) {
      expect(l).not.toBe('');
      expect(l).not.toMatch(/spec\/tier2/);
      expect(l).toMatch(/tier2 source files/);
      expect(l).toMatch(/never spec or test files/);
    }
  });

  it('ci: the job summary is the fallback when no comment is posted, not an unconditional step', () => {
    for (const l of [line(USAGE, /^\s+ci\s+GitHub Actions/), line(readme, /^\| `specode ci /)]) {
      expect(l).not.toBe('');
      expect(l).not.toMatch(/comment → job summary/);
      expect(l).toMatch(/PR comment/);
      expect(l).toMatch(/job summary when no comment is posted/);
    }
  });
});

describe('the global usage opens with a quick start', () => {
  it('USAGE names the three first commands a newcomer needs', () => {
    expect(USAGE).toMatch(/^Quick start:/m);
    const block = USAGE.slice(USAGE.indexOf('Quick start'));
    for (const s of ['specode init', 'specode check', 'specode help <command>']) {
      expect(block).toContain(s);
    }
  });

  it('the Japanese usage carries the same block', () => {
    const ja = usageText('ja');
    expect(ja).toMatch(/^はじめかた:/m);
    const block = ja.slice(ja.indexOf('はじめかた'));
    for (const s of ['specode init', 'specode check', 'specode help']) {
      expect(block).toContain(s);
    }
  });

  it('both READMEs point newcomers at `specode help <command>`', () => {
    for (const name of ['README.md', 'README.en.md']) {
      const readme = readFileSync(join(import.meta.dirname, '..', '..', name), 'utf8');
      expect(readme, name).toContain('specode help <command>');
    }
  });
});
