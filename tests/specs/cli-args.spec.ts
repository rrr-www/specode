import { describe, expect, it } from 'vitest';
import { parseCli, UsageError, USAGE } from '../../src/cli/args.js';

describe('parseCli', () => {
  it('accepts global flags before the command', () => {
    const c = parseCli(['--json', '--cwd', '/x', 'check', '--base', 'main']);
    expect(c.command).toBe('check');
    expect(c.options['json']).toBe(true);
    expect(c.options['cwd']).toBe('/x');
    expect(c.options['base']).toBe('main');
  });
  it('accepts --config=value form before the command', () => {
    expect(parseCli(['--config=c.yaml', 'lock']).options['config']).toBe('c.yaml');
  });
  it('-v / --version work anywhere', () => {
    expect(parseCli(['-v']).options['version']).toBe(true);
    expect(parseCli(['check', '-v']).options['version']).toBe(true);
    expect(parseCli(['--json', '--version']).options['version']).toBe(true);
  });
  it('no command is a usage error unless help is asked for', () => {
    expect(parseCli(['--help'])).toMatchObject({ command: null, options: { help: true } });
    expect(parseCli(['--json', '-h']).options['help']).toBe(true);
    expect(() => parseCli([])).toThrow(UsageError);
    expect(() => parseCli(['--json'])).toThrow(/no command given/);
  });
  it('rejects stray positionals', () => {
    expect(() => parseCli(['check', 'HEAD~1', 'garbage'])).toThrow(/unexpected argument "HEAD~1"/);
    expect(() => parseCli(['evidence', 'npm', 'test'])).toThrow(/after `--`/);
  });
  it('passes the command after -- to evidence only', () => {
    expect(parseCli(['evidence', '--kind', 'tests', '--', 'npm', 'test', '--', 'x']).positionals).toEqual(['npm', 'test', '--', 'x']);
  });
  it('rejects a repeated single-value flag', () => {
    expect(() => parseCli(['check', '--base', 'a', '--base', 'b'])).toThrow(/--base given more than once/);
  });
  it('card accepts --allow-spec-change', () => {
    expect(parseCli(['card', '--allow-spec-change']).options['allow-spec-change']).toBe(true);
  });
  it('accepts --no-color as a global flag before or after the command', () => {
    expect(parseCli(['--no-color', 'check']).options['no-color']).toBe(true);
    expect(parseCli(['check', '--no-color']).options['no-color']).toBe(true);
    expect(parseCli(['check']).options['no-color']).toBe(false);
  });
  it('unknown command / flag errors carry the command when known', () => {
    expect(() => parseCli(['bogus'])).toThrow(UsageError);
    try {
      parseCli(['check', '--nope']);
    } catch (e) {
      expect(e).toBeInstanceOf(UsageError);
      expect((e as UsageError).command).toBe('check');
    }
    expect(() => parseCli(['--nope', 'check'])).toThrow(/--nope/);
  });
  it('USAGE documents ci, evidence --timeout, resolve-threads --token and check --all', () => {
    for (const s of ['ci ', 'evidence  --kind <name> [--timeout <sec>]', '--token', 'check  --base <git-ref> --all']) {
      expect(USAGE).toContain(s);
    }
  });
});
