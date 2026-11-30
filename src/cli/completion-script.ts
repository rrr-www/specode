/**
 * Shell completion scripts for `specode completion <shell>`, generated from
 * the COMMANDS / COMMAND_OPTIONS tables so the script can never drift from
 * the parser. `help` completes command names; `completion` completes shells.
 */

import { COMMAND_OPTIONS, COMPLETION_SHELLS, COMMANDS, GLOBAL_OPTIONS } from './args.js';
import type { CompletionShell, OptionSpec } from './args.js';

export { COMPLETION_SHELLS, isCompletionShell } from './args.js';
export type { CompletionShell } from './args.js';

// Long and short names from the same spec the parser uses (`short` fields).
const flagNames = (opts: Record<string, OptionSpec>): string[] =>
  Object.entries(opts).flatMap(([n, s]) => (s.short !== undefined ? [`--${n}`, `-${s.short}`] : [`--${n}`]));

const GLOBAL_FLAGS = flagNames(GLOBAL_OPTIONS);

const flagsFor = (cmd: string): string[] => [...GLOBAL_FLAGS, ...flagNames(COMMAND_OPTIONS[cmd] ?? {})];

const wordList = (cmd: string): string => (cmd === 'help' ? [...COMMANDS] : cmd === 'completion' ? [...COMPLETION_SHELLS] : flagsFor(cmd)).join(' ');

function bashScript(): string {
  const cases = COMMANDS.map((c) => `    ${c}) COMPREPLY=( $(compgen -W "${wordList(c)}" -- "$cur") ) ;;`).join('\n');
  return `# specode completion for bash — install: specode completion bash >> ~/.bashrc
_specode() {
  local cur cmd i w
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  cmd=""
  # Global flags may precede the command: the command is the first word that
  # is not a flag and not a flag's value.
  for (( i = 1; i < COMP_CWORD; i++ )); do
    w="\${COMP_WORDS[i]}"
    case "$w" in
      # With \`=\` in COMP_WORDBREAKS \`--cwd=repo\` arrives as three words
      # (--cwd, =, repo): skip the \`=\` and the value that follows it.
      --config|--cwd) (( i++ )); [[ "\${COMP_WORDS[i]-}" == "=" ]] && (( i++ )) ;;
      -*) ;;
      *) cmd="$w"; break ;;
    esac
  done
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
      --config|--cwd) (( i++ )); [[ "\${words[i]-}" == "=" ]] && (( i++ )) ;;
      -*) ;;
      *) cmd="\${words[i]}"; break ;;
    esac
  done
  if [[ -z "$cmd" ]]; then
    _describe -t commands 'specode command' commands
    opts=(${GLOBAL_FLAGS.join(' ')})
    _describe -t options 'specode option' opts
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
  for (const [name, spec] of Object.entries(GLOBAL_OPTIONS)) {
    lines.push(`complete -c specode${spec.short !== undefined ? ` -s ${spec.short}` : ''} -l ${name}`);
  }
  for (const c of COMMANDS) {
    if (c === 'help' || c === 'completion') continue;
    for (const [o, spec] of Object.entries(COMMAND_OPTIONS[c] ?? {})) {
      lines.push(`complete -c specode -n '__fish_seen_subcommand_from ${c}'${spec.short !== undefined ? ` -s ${spec.short}` : ''} -l ${o}`);
    }
  }
  lines.push(`complete -c specode -n '__fish_seen_subcommand_from help' -a '${COMMANDS.join(' ')}'`);
  lines.push(`complete -c specode -n '__fish_seen_subcommand_from completion' -a '${COMPLETION_SHELLS.join(' ')}'`);
  return `${lines.join('\n')}\n`;
}

const SCRIPTS: Record<CompletionShell, () => string> = { bash: bashScript, zsh: zshScript, fish: fishScript };

/** The completion script for a supported shell, generated from the live command table. */
export function completionScript(name: CompletionShell): string {
  return SCRIPTS[name]();
}
