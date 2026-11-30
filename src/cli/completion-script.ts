/**
 * Shell completion scripts for `specode completion <shell>`, generated from
 * the COMMANDS / COMMAND_OPTIONS tables so the script can never drift from
 * the parser. `help` completes command names; `completion` completes shells.
 */

import { COMMAND_OPTIONS, COMPLETION_SHELLS, COMMANDS } from './args.js';
import type { CompletionShell } from './args.js';
import { HOOK_NAMES } from '../domain/agent-hook.js';

export { COMPLETION_SHELLS, isCompletionShell } from './args.js';
export type { CompletionShell } from './args.js';

const GLOBAL_FLAGS = ['--json', '--config', '--cwd', '--help', '--version'];

/** Flags whose value is a file path — completed by filename, not a word list. */
const FILE_FLAGS = ['--config', '--cwd'];

/** Positional candidates per command; everything else completes its flags. */
const POSITIONALS: Partial<Record<string, readonly string[]>> = {
  help: COMMANDS,
  completion: COMPLETION_SHELLS,
  hook: HOOK_NAMES,
};

const flagsFor = (cmd: string): string[] =>
  [...GLOBAL_FLAGS, ...Object.keys(COMMAND_OPTIONS[cmd] ?? {}).map((o) => `--${o}`)];

const wordList = (cmd: string): string => [...(POSITIONALS[cmd] ?? []), ...flagsFor(cmd)].join(' ');

function bashScript(): string {
  const cases = COMMANDS.map((c) => `    ${c}) COMPREPLY=( $(compgen -W "${wordList(c)}" -- "$cur") ) ;;`).join('\n');
  return `# specode completion for bash — install: specode completion bash >> ~/.bashrc
_specode() {
  local cur cmd i w prev
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  cmd=""
  # Global flags may precede the command: the command is the first word that
  # is not a flag and not a flag's value.
  for (( i = 1; i < COMP_CWORD; i++ )); do
    w="\${COMP_WORDS[i]}"
    case "$w" in
      --config|--cwd) (( i++ )) ;;
      -*) ;;
      *) cmd="$w"; break ;;
    esac
  done
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  if [[ "$prev" == "--config" || "$prev" == "--cwd" ]]; then
    COMPREPLY=( $(compgen -f -- "$cur") )
    return 0
  fi
  if [[ -z "$cmd" ]]; then
    COMPREPLY=( $(compgen -W "${COMMANDS.join(' ')} ${GLOBAL_FLAGS.join(' ')}" -- "$cur") )
    return 0
  fi
  case "$cmd" in
${cases}
    *) COMPREPLY=( $(compgen -W "${GLOBAL_FLAGS.join(' ')}" -- "$cur") ) ;;
  esac
  return 0
}
complete -F _specode specode
`;
}

function zshScript(): string {
  const cases = COMMANDS.map((c) => `        ${c}) opts=(${wordList(c)}) ;;`).join('\n');
  return `#compdef specode
# specode completion for zsh — install: specode completion zsh > "\${fpath[1]}/_specode" && autoload -Uz compinit && compinit
_specode() {
  local -a commands opts
  local i cmd=""
  commands=(${COMMANDS.join(' ')})
  # Global flags may precede the command: the command is the first word that
  # is not a flag and not a flag's value.
  for (( i = 2; i < CURRENT; i++ )); do
    case "\${words[i]}" in
      --config|--cwd) (( i++ )) ;;
      -*) ;;
      *) cmd="\${words[i]}"; break ;;
    esac
  done
  if [[ "\${words[CURRENT-1]}" == "--config" || "\${words[CURRENT-1]}" == "--cwd" ]]; then
    _files
    return
  fi
  if [[ -z "$cmd" ]]; then
    _describe -t commands 'specode command' commands
    return
  fi
  case "$cmd" in
${cases}
  esac
  opts+=(${GLOBAL_FLAGS.join(' ')})
  _describe -t options 'specode option' opts
}
_specode "$@"
`;
}

function fishScript(): string {
  const lines = [
    `# specode completion for fish — install: specode completion fish > ~/.config/fish/completions/specode.fish`,
    `complete -c specode -n '__fish_use_subcommand' -a '${COMMANDS.join(' ')}'`,
  ];
  for (const f of GLOBAL_FLAGS) {
    // -r marks a required option value; with no -a, fish falls back to
    // filename completion for it.
    lines.push(`complete -c specode -l ${f.slice(2)}${FILE_FLAGS.includes(f) ? ' -r' : ''}`);
  }
  for (const c of COMMANDS) {
    if (c === 'help' || c === 'completion') continue;
    for (const o of Object.keys(COMMAND_OPTIONS[c] ?? {})) {
      lines.push(`complete -c specode -n '__fish_seen_subcommand_from ${c}' -l ${o}`);
    }
  }
  lines.push(`complete -c specode -n '__fish_seen_subcommand_from help' -a '${COMMANDS.join(' ')}'`);
  lines.push(`complete -c specode -n '__fish_seen_subcommand_from completion' -a '${COMPLETION_SHELLS.join(' ')}'`);
  lines.push(`complete -c specode -n '__fish_seen_subcommand_from hook' -a '${HOOK_NAMES.join(' ')}'`);
  return `${lines.join('\n')}\n`;
}

const SCRIPTS: Record<CompletionShell, () => string> = { bash: bashScript, zsh: zshScript, fish: fishScript };

/** The completion script for a supported shell, generated from the live command table. */
export function completionScript(name: CompletionShell): string {
  return SCRIPTS[name]();
}
