/**
 * Per-command help and shell completion:
 * - `specode help <cmd>` and `specode <cmd> --help` show one topic per command
 *   in the output language; `help` and `completion` take one validated
 *   positional each;
 * - `specode completion <shell>` prints a script generated from the command /
 *   option tables, so it can never drift from the parser.
 */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { COMMAND_OPTIONS, COMMANDS, parseCli, UsageError, USAGE } from '../../src/cli/args.js';
import { commandUsageText } from '../../src/cli/usage-commands-ja.js';
import { COMPLETION_SHELLS, completionScript, isCompletionShell } from '../../src/cli/completion-script.js';
import { cmdCompletion } from '../../src/cli/commands/completion.js';

const JA = /[぀-ヿ一-龯]/;

function usageErrorOf(argv: readonly string[]): UsageError {
  try {
    parseCli(argv);
  } catch (e) {
    if (e instanceof UsageError) return e;
    throw e;
  }
  throw new Error(`expected a UsageError for: ${argv.join(' ')}`);
}

describe('help command parsing', () => {
  it('`help` alone parses with no positional — it shows the global usage', () => {
    expect(parseCli(['help'])).toMatchObject({ command: 'help', positionals: [] });
  });

  it('`help <command>` passes the command name through as a positional', () => {
    for (const c of COMMANDS) {
      expect(parseCli(['help', c]), c).toMatchObject({ command: 'help', positionals: [c] });
    }
  });

  it('a name that is not a command is rejected with a help-specific Fix', () => {
    const e = usageErrorOf(['help', 'bogus']);
    expect(e.code).toBe('UNEXPECTED_ARGUMENT');
    expect(e.command).toBe('help');
    expect(e.fix).toContain('specode help');
  });

  it('a second positional is still a stray argument', () => {
    expect(usageErrorOf(['help', 'check', 'lock']).code).toBe('UNEXPECTED_ARGUMENT');
  });
});

describe('completion command parsing', () => {
  it('a supported shell name is the one positional', () => {
    for (const s of COMPLETION_SHELLS) {
      expect(parseCli(['completion', s]), s).toMatchObject({ command: 'completion', positionals: [s] });
    }
  });

  it('an unsupported shell is rejected with a Fix naming the supported shells', () => {
    const e = usageErrorOf(['completion', 'powershell']);
    expect(e.code).toBe('UNEXPECTED_ARGUMENT');
    expect(e.command).toBe('completion');
    for (const s of COMPLETION_SHELLS) expect(e.fix).toContain(s);
  });
});

describe('per-command help text', () => {
  it('every command has an English and a Japanese topic', () => {
    for (const c of COMMANDS) {
      for (const locale of ['en', 'ja'] as const) {
        const text = commandUsageText(c, locale);
        expect(text.length, `${c}/${locale}`).toBeGreaterThan(0);
        expect(text, `${c}/${locale}`).toContain(`specode ${c}`);
        expect(commandUsageText(c, 'ja'), c).toMatch(JA);
      }
    }
  });

  it('each topic carries usage, options, exit codes and at least one example', () => {
    for (const c of COMMANDS) {
      const text = commandUsageText(c, 'en');
      expect(text, c).toMatch(/Usage:/);
      expect(text, c).toMatch(/Exit code|Exit status/);
      expect(text, c).toMatch(/Example/);
    }
  });

  it('an unknown topic falls back to the global usage, never throws', () => {
    expect(commandUsageText('bogus', 'en')).toBe(USAGE);
    expect(commandUsageText('bogus', 'ja')).toContain('使い方');
  });

  it('help text documents the real exit codes, config names and limits', () => {
    // evidence exits 1 when the recorded command itself failed.
    expect(commandUsageText('evidence', 'en')).toMatch(/Exit codes?:[^\n]*\b1\b[^\n]*fail/i);
    expect(commandUsageText('evidence', 'ja')).toMatch(/終了コード:[^\n]*\b1\b/);
    // The mutation pass gate is mutation.minScore, not a "threshold" key.
    expect(commandUsageText('mutate', 'en')).toContain('mutation.minScore');
    expect(commandUsageText('mutate', 'ja')).toContain('mutation.minScore');
    // The retry cap is remediation.maxAttempts, not an llm.* key.
    expect(commandUsageText('remediate', 'en')).toContain('remediation.maxAttempts');
    expect(commandUsageText('remediate', 'ja')).toContain('remediation.maxAttempts');
    // `stats --max` accepts up to STATS_MAX_LIMIT (5000), not 200.
    expect(commandUsageText('stats', 'en')).toContain('5000');
    expect(commandUsageText('stats', 'ja')).toContain('5000');
  });
});

describe('completion script generation', () => {
  it('is offered exactly for bash, zsh and fish', () => {
    expect(COMPLETION_SHELLS).toEqual(['bash', 'zsh', 'fish']);
    expect(isCompletionShell('bash')).toBe(true);
    expect(isCompletionShell('powershell')).toBe(false);
  });

  it.each(COMPLETION_SHELLS)('%s: every command and the global flags appear', (shell) => {
    const script = completionScript(shell);
    const flag = (name: string): string => (shell === 'fish' ? `-l ${name}` : `--${name}`);
    for (const c of COMMANDS) expect(script, c).toContain(c);
    for (const f of ['json', 'config', 'cwd', 'help', 'version']) expect(script, f).toContain(flag(f));
  });

  it.each(COMPLETION_SHELLS)('%s: per-command flags appear for the right command', (shell) => {
    const script = completionScript(shell);
    const flag = (name: string): string => (shell === 'fish' ? `-l ${name}` : `--${name}`);
    for (const [cmd, opts] of Object.entries(COMMAND_OPTIONS)) {
      for (const o of Object.keys(opts)) expect(script, `${cmd} --${o}`).toContain(flag(o));
    }
  });

  it.each(COMPLETION_SHELLS)('%s: short flags appear next to their long names', (shell) => {
    const script = completionScript(shell);
    // `-h`/`--help` and `-v`/`--version` are global; `card -o`/`--output` is command-scoped.
    if (shell === 'fish') {
      expect(script).toContain('-s h');
      expect(script).toContain('-s v');
      expect(script).toContain('-s o');
    } else {
      expect(script).toMatch(/\s-h\b/);
      expect(script).toMatch(/\s-v\b/);
      expect(script).toMatch(/\s-o\b/);
    }
  });

  it('each shell emits its own completion syntax', () => {
    expect(completionScript('bash')).toContain('complete -F');
    expect(completionScript('zsh')).toContain('#compdef');
    expect(completionScript('fish')).toContain('complete -c specode');
  });
});

const has = (name: string): boolean => {
  try {
    execFileSync(name, ['-c', 'true'], { shell: false });
    return true;
  } catch {
    return false;
  }
};

// COMP_WORDS is 0-based and includes the word being completed at COMP_CWORD.
const bashCompletions = (words: readonly string[]): string[] =>
  execFileSync(
    'bash',
    [
      '-c',
      `${completionScript('bash')}\nCOMP_WORDS=(${words.join(' ')})\nCOMP_CWORD=${words.length - 1}\n_specode\nprintf '%s\\n' "\${COMPREPLY[@]}"`,
    ],
    { shell: false, encoding: 'utf8' },
  )
    .split('\n')
    .filter((l) => l !== '');

// A _describe stub that prints the array named by its last argument lets the
// generated function run non-interactively and expose its candidate list.
// zsh words/CURRENT are 1-based.
const zshCompletions = (words: readonly string[]): string[] =>
  execFileSync(
    'zsh',
    [
      '-c',
      `_describe() { print -rl -- "\${(@P)@[-1]}" }\n${completionScript('zsh')}\nwords=(${words.join(' ')})\nCURRENT=${words.length}\n_specode`,
    ],
    { shell: false, encoding: 'utf8' },
  )
    .split('\n')
    .filter((l) => l !== '');

// Runtime completion tests exist only where both shells are installed —
// conditional registration, so no skip/focus marker is ever needed.
if (has('bash') && has('zsh')) describe('completion at runtime: global flags may precede the command', () => {
  it.each([
    ['bash', bashCompletions],
    ['zsh', zshCompletions],
  ] as const)('%s: a flag before the command still completes that command\'s flags', (_s, complete) => {
    expect(complete(['specode', '--json', 'check', '--b'])).toContain('--base');
  });

  it.each([
    ['bash', bashCompletions],
    ['zsh', zshCompletions],
  ] as const)('%s: a flag value is not mistaken for the command', (_s, complete) => {
    expect(complete(['specode', '--config', 'cfg.yaml', 'check', '--a'])).toContain('--all');
  });

  it.each([
    ['bash', bashCompletions],
    ['zsh', zshCompletions],
  ] as const)('%s: no command yet completes command names', (_s, complete) => {
    expect(complete(['specode', '--json', 'ch'])).toContain('check');
  });

  // Default COMP_WORDBREAKS splits `--cwd=repo` into three words; the parser
  // still treats them as one option-value pair.
  it.each([
    ['bash', bashCompletions],
    ['zsh', zshCompletions],
  ] as const)('%s: a `--flag=value` pair does not hide the real command', (_s, complete) => {
    expect(complete(['specode', '--cwd', '=', 'repo', 'check', '--b'])).toContain('--base');
  });

  it.each([
    ['bash', bashCompletions],
    ['zsh', zshCompletions],
  ] as const)('%s: global flags complete before the command', (_s, complete) => {
    expect(complete(['specode', '--co'])).toContain('--config');
  });
});

describe('cmdCompletion', () => {
  it('returns the script for the named shell', async () => {
    const out = await cmdCompletion({}, ['bash']);
    expect(out.result?.shellName).toBe('bash');
    expect(out.result?.script).toContain('specode');
  });

  it('a missing shell is a coded failure naming the shells, not a silent dump', async () => {
    const out = await cmdCompletion({}, []);
    expect(out.result).toBeUndefined();
    expect(out.failure?.code).toBe('USAGE');
    expect(out.failure?.fix).toContain('specode completion bash');
  });
});

describe('the global usage mentions the new commands', () => {
  it('USAGE lists help and completion and points at `specode help <command>`', () => {
    expect(USAGE).toMatch(/^\s+help\s+/m);
    expect(USAGE).toMatch(/^\s+completion\s+/m);
    expect(USAGE).toContain('specode help <command>');
  });
});
