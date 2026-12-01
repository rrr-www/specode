/** `specode --help` in English (the Japanese text is in usage-ja.ts). */

export const USAGE = `specode — Code as Spec harness

Usage: specode <command> [options]      (global options may also precede the command)

Quick start:
  specode init             set up specode.yaml in this repository
  specode check            check uncommitted changes
  specode help <command>   options and examples for one command

Commands:
  init      Create specode.yaml (auto-detects greenfield vs brownfield)
  lock      (Re)generate .specode.lock.json for spec files
  check     Run all checks against a diff (exit 0 pass / 1 violation / 2 error)
  mutate    Diff-scoped mutation testing on changed tier2 source files, never spec or test files (deep path)
  evidence  Record/list SHA-tied runtime evidence (.specode/evidence.json)
  audit     Heterogeneous-model review → .specode/audit.json (advisory)
  remediate Bounded auto-remediation loop (max attempts, spec files frozen)
  resolve-threads  Auto-resolve outdated bot review threads (CI)
  card      Render the Decision Card markdown
  ci        GitHub Actions entrypoint: check → card → PR comment (job summary when no comment is posted)
  learn     Harness-Gap Loop: mine reverts/hotfixes → .specode/learn.json
  describe  Code → spec document for named files/dirs/globs (Description + Spec draft; agent-facing, advisory)
  impact    Deterministic blast radius: who pulls a changed file in, transitively (deep path, advisory)
  gc        Entropy sweep: dead globs, stale lock entries, state drift
  stats     What specode delivered: spec lock history (relocks, test totals that went down) + state file counts (read-only, offline)
  hook      Agent-loop hook: \`hook stop\` runs check as a Claude Code Stop hook (exit 2 = keep working)
  help      Show the usage of one command (\`specode help <command>\`)
  completion  Print a shell completion script (bash / zsh / fish)
  schema    Print the JSON Schema for a specode document (config / lock / json)

Global options (before or after the command):
  --json          machine-readable output (errors too: {"ok":false,"code":…})
  --no-color      no ANSI colors (NO_COLOR is honored too)
  --config <p>    path to specode.yaml
  --cwd <p>       working directory (default: process cwd)
  -h, --help      show help
  -v, --version   show version

Command options (a value flag may be given once):
  init   --greenfield | --brownfield | --with-ci | --with-skills | --factory | --with-remediation | --with-hooks | --example | --force
  lock   --reason "<text>"
  check  --base <git-ref> --all --allow-spec-change --format <text|json|sarif>
  mutate   --base <git-ref> --dry-run
  evidence  --kind <name> [--timeout <sec>] -- <command...>   (or no args to list)
  audit     --base <git-ref>
  remediate --base <git-ref> --allow-spec-change
  resolve-threads --repo <owner/repo> --pr <n>   (token from GITHUB_TOKEN; --token <t> is discouraged: argv is visible to other processes)
  card      --base <git-ref> --no-llm --allow-spec-change -o <file>
  ci        --base <git-ref> --all --no-llm --allow-spec-change   (an explicit --base wins over the event's base SHA)
  learn     --max <n> [--open-issues [--repo <owner/repo>]]   (token from GITHUB_TOKEN)
  impact    [<target...>] [--base <git-ref>]   (no target: trace the diff)
  gc        (no options)
  stats     [--since <git date>] [--max <n>]   (lock commits to read, default 200)
  hook      stop [--base <git-ref>]   (reads the hook JSON on stdin; never blocks on setup errors)
  help      [command]
  completion  <bash|zsh|fish>
  schema    <config|lock|json>

Environment: SPECODE_LANG=en|ja selects the output language ("language: en|ja" in
  specode.yaml, else the OS locale; English otherwise) — --json is never translated.
  \`specode help <command>\` lists the variables each command reads: CI tokens and
  event files for \`ci\`, SPECODE_PASS_ENV secret pass-through for \`mutate\` / \`evidence\`.
`;
