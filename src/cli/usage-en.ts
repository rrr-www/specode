/** `specode --help` in English (the Japanese text is in usage-ja.ts). */

export const USAGE = `specode — Code as Spec harness

Usage: specode <command> [options]      (global options may also precede the command)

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
  gc        Entropy sweep: dead globs, stale lock entries, state drift
  stats     What specode delivered: spec lock history (relocks, test totals that went down) + state file counts (read-only, offline)
  hook      Agent-loop hook: \`hook stop\` runs check as a Claude Code Stop hook (exit 2 = keep working)
  help      Show the usage of one command (\`specode help <command>\`)
  completion  Print a shell completion script (bash / zsh / fish)

Global options (before or after the command):
  --json          machine-readable output (errors too: {"ok":false,"code":…})
  --config <p>    path to specode.yaml
  --cwd <p>       working directory (default: process cwd)
  -h, --help      show help
  -v, --version   show version

Command options (a value flag may be given once):
  init   --greenfield | --brownfield | --with-ci | --with-skills | --factory | --with-remediation | --with-hooks | --force
  lock   --reason "<text>"
  check  --base <git-ref> --all --allow-spec-change
  mutate   --base <git-ref> --dry-run
  evidence  --kind <name> [--timeout <sec>] -- <command...>   (or no args to list)
  audit     --base <git-ref>
  remediate --base <git-ref> --allow-spec-change
  resolve-threads --repo <owner/repo> --pr <n>   (token from GITHUB_TOKEN; --token <t> is discouraged: argv is visible to other processes)
  card      --base <git-ref> --no-llm --allow-spec-change -o <file>
  ci        --base <git-ref> --all --no-llm --allow-spec-change   (an explicit --base wins over the event's base SHA)
  learn     --max <n> [--open-issues [--repo <owner/repo>]]   (token from GITHUB_TOKEN)
  gc        (no options)
  stats     [--since <git date>] [--max <n>]   (lock commits to read, default 200)
  hook      stop [--base <git-ref>]   (reads the hook JSON on stdin; never blocks on setup errors)
  help      [command]
  completion  <bash|zsh|fish>

Environment (ci): GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH, GITHUB_STEP_SUMMARY,
  SPECODE_BOT_LOGIN (card comment author, default github-actions[bot]),
  GITHUB_OUTPUT (step outputs ok, tier, verdict, violations, automerge are appended;
  automerge_disarm too when SPECODE_AUTOMERGE_DISARM=on),
  SPECODE_CI_COMMENT=off (no card comment and no PR label read; the
  SPECODE_AUTOMERGE_DISARM check still calls the GitHub API when enabled),
  SPECODE_AUTOMERGE_DISARM=on (disarm a stale tier0 auto-merge reservation for
  this PR head before the diff is inspected; outcome: autoMergeDisarm).
Language: SPECODE_LANG=en|ja, else "language: en|ja" in specode.yaml, else the OS locale
  (LC_ALL / LC_MESSAGES / LANG); English otherwise. --json output is never translated.
Environment (mutate, evidence): SPECODE_PASS_ENV=<NAME,NAME…> lets the test command inherit
  the named secrets. By default it does not inherit GITHUB_TOKEN, GH_TOKEN,
  ACTIONS_RUNTIME_TOKEN, ACTIONS_ID_TOKEN_REQUEST_TOKEN, SPECODE_LLM_API_KEY or any variable
  named like a secret (a TOKEN / SECRET / KEY / PASSWORD / … whole word between underscores,
  or a name ending in TOKEN / SECRET / PASSWORD / …: NPM_TOKEN, AWS_SECRET_ACCESS_KEY;
  TOKENIZER_MODE still passes through). The env-injected git config family
  (GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS, GIT_CONFIG_KEY_<n>, GIT_CONFIG_VALUE_<n>)
  is withheld too — its names and values can carry credentials.
`;
