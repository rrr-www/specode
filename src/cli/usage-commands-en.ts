/**
 * Per-command help topics in English (`specode help <command>`,
 * `specode <command> --help`). The Japanese topics are in usage-commands-ja.ts.
 * Global options (--json, --config, --cwd, -h, -v) apply to every command and
 * are described in the global usage (usage-en.ts).
 */

export const COMMAND_USAGE_EN: Record<string, string> = {
  init: `specode init — create specode.yaml, detecting the project layout

Usage: specode init [--greenfield|--brownfield] [--with-ci] [--with-skills]
                    [--factory] [--with-remediation] [--with-hooks] [--force]

  --greenfield|--brownfield  override the auto-detected project kind
  --with-ci                  also write .github/workflows/specode.yml
  --with-skills              install the specode-* agent skills (default in greenfield)
  --factory                  add merge-queue / auto-merge / maintenance workflows
  --with-remediation         add the bounded auto-remediation workflow
  --with-hooks               merge a Claude Code Stop hook into .claude/settings.json
  --force                    overwrite an existing specode.yaml and lock (asks twice otherwise)

Exit codes: 0 initialized · 2 error (exists without --force, not writable)

Examples:
  specode init                       detect the project and write the defaults
  specode init --brownfield --with-ci  existing repo: observe mode + CI workflow`,

  lock: `specode lock — regenerate .specode.lock.json for the spec files

Usage: specode lock [--reason "<why>"]

  --reason "<why>"   why the spec contract moved — required when the relock
                     changes a locked file's hash; recorded in the manifest
                     and shown by \`specode stats\`

Exit codes: 0 written · 2 error (reason required, nothing matched, not writable)

Examples:
  specode lock                          first lock after \`specode init\`
  specode lock --reason "split tests"   intended spec change: re-lock with an audit trail`,

  check: `specode check — run all checks against a diff (the fast path)

Usage: specode check [--base <git-ref>] [--all] [--allow-spec-change]

  --base <git-ref>      check the commits since the merge base of <git-ref>
                        and HEAD instead of uncommitted changes (pre-PR run)
  --all                 scan all governed files for boundary rules, not only changed ones
  --allow-spec-change   acknowledge an intended spec change for this run
                        (CI derives it from the \`spec-change-approved\` label)

Exit codes: 0 pass (or mode=observe without governance violations) ·
            1 violations found · 2 error (usage / config / git)

Examples:
  specode check                check uncommitted changes before committing
  specode check --base main    check every commit since branching off main`,

  mutate: `specode mutate — diff-scoped mutation testing (deep path)

Usage: specode mutate [--base <git-ref>] [--dry-run]

  --base <git-ref>   mutants for files changed since the merge base
  --dry-run          list the mutants that would run, without running them

Mutates changed tier2 source files only — never spec or test files — and
judges survivors with mutation.testCommand (or mutation.specCommand when
mutation.judge is "spec").

Exit codes: 0 mutation score ≥ mutation.minScore · 1 score below it · 2 error

Examples:
  specode mutate                 weak-test check on uncommitted changes
  specode mutate --base main --dry-run   preview mutants for the whole PR`,

  evidence: `specode evidence — record or list SHA-tied runtime evidence

Usage: specode evidence --kind <name> [--timeout <sec>] -- <command...>
       specode evidence            (no args: list recorded evidence)

  --kind <name>      gate name this run certifies (e.g. tests, build)
  --timeout <sec>    stop the command after this many seconds
  -- <command...>    the command to run; its exit code is recorded

A record certifies the HEAD commit: the worktree must be clean, and if the
tree changes while the command runs nothing is recorded.

Exit codes: 0 command recorded and passed (or listed) · 1 recorded command failed · 2 error

Examples:
  specode evidence --kind tests -- npm test     record the suite for this SHA
  specode evidence                              list every recorded kind`,

  audit: `specode audit — heterogeneous-model review of the diff (advisory)

Usage: specode audit [--base <git-ref>]

  --base <git-ref>   review the commits since the merge base

Writes .specode/audit.json. Uses the configured LLM when an API key is set,
deterministic findings otherwise. Advisory only: it never fails the diff.

Exit codes: 0 always when the report was produced · 2 error

Examples:
  specode audit                second opinion on uncommitted changes
  specode audit --base main    review the whole PR before requesting review`,

  remediate: `specode remediate — bounded auto-remediation loop (deep path)

Usage: specode remediate [--base <git-ref>] [--allow-spec-change]

  --base <git-ref>        remediate violations in the PR diff, not only the worktree
  --allow-spec-change     acknowledge an intended spec change for this run

Retries at most remediation.maxAttempts times, stops early on a repeated
violation signature, and never edits spec files, governance files or
.specode/ state — those always need a human.

Exit codes: 0 clean · 1 open (edits applied) or stuck (human needed) · 2 error

Examples:
  specode remediate                try to fix the reported violations
  specode remediate --base main    remediate the whole PR diff`,

  'resolve-threads': `specode resolve-threads — auto-resolve outdated bot review threads (CI)

Usage: specode resolve-threads --repo <owner/repo> --pr <n>

  --repo <owner/repo>   repository (or GITHUB_REPOSITORY)
  --pr <n>              pull request number to scan
  --token <t>           discouraged: argv is visible; use GITHUB_TOKEN

Resolves review threads a specode card left on lines the latest push rewrote,
so stale bot comments do not pile up. Reads at most the first 20 threads.

Exit codes: 0 done · 2 error (missing repo/pr, API failure)

Examples:
  specode resolve-threads --repo octo/repo --pr 42`,

  card: `specode card — render the Decision Card markdown

Usage: specode card [--base <git-ref>] [--no-llm] [--allow-spec-change] [-o <file>]

  --base <git-ref>      build the card for the PR diff
  --no-llm              deterministic card only (skip the LLM reverse-spec)
  --allow-spec-change   acknowledge an intended spec change
  -o, --output <file>   write the markdown to a file instead of stdout

Exit codes: 0 pass card · 1 violations card · 2 error

Examples:
  specode card --base main              preview the PR comment locally
  specode card --base main -o card.md   save it to review the wording`,

  ci: `specode ci — GitHub Actions entrypoint (check → card → PR comment)

Usage: specode ci [--base <git-ref>] [--all] [--no-llm] [--allow-spec-change]

  --base <git-ref>      diff base instead of the event's base SHA
  --all                 scan all governed files for boundary rules
  --no-llm              deterministic card only
  --allow-spec-change   acknowledge an intended spec change
                        (normally derived from the spec-change-approved label)

Posts at most one Decision Card comment; writes the job summary when no
comment is posted. Environment: GITHUB_TOKEN, GITHUB_REPOSITORY,
GITHUB_EVENT_PATH, GITHUB_STEP_SUMMARY, SPECODE_BOT_LOGIN, GITHUB_OUTPUT,
SPECODE_CI_COMMENT=off.

Exit codes: 0 pass · 1 violations · 2 error

Examples:
  - run: npx -y specode@<version> ci   (inside pull_request workflows)`,

  learn: `specode learn — Harness-Gap Loop: mine reverts and hotfixes

Usage: specode learn [--max <n>] [--open-issues [--repo <owner/repo>]]

  --max <n>             commits to scan (default 200)
  --open-issues         file the proposals as GitHub issues (needs GITHUB_TOKEN)
  --repo <owner/repo>   repository for --open-issues (or GITHUB_REPOSITORY)

Reads the git history for revert / hotfix patterns and writes
.specode/learn.json: proposals like a missing spec file or a promote-to-tier2
suggestion.

Exit codes: 0 done · 2 error

Examples:
  specode learn                    mine the last 200 commits
  specode learn --max 50 --open-issues --repo octo/repo`,

  gc: `specode gc — entropy sweep: dead globs, stale lock entries, drift

Usage: specode gc

Reports harness cruft: specPaths / riskTiers globs that match nothing, spec
files missing from the lock, locked entries outside specPaths, spec-looking
files specPaths does not cover, and .specode/* state bound to old SHAs.
Read-only: it reports the fix, it never deletes anything.

Exit codes: 0 clean or advisory findings only · 1 blocking findings (enforce mode) · 2 error

Examples:
  specode gc          after editing specode.yaml or moving spec files`,

  stats: `specode stats — what specode delivered (read-only, offline)

Usage: specode stats [--since <git date>] [--max <n>]

  --since <git date>   only read lock commits after this date (e.g. "2026-01-01")
  --max <n>            lock commits to read (default 200, max 5000)

Summarizes the .specode.lock.json history (relocks, empty reasons, test
totals that went down) and counts the .specode/ state files.

Exit codes: 0 always · 2 error

Examples:
  specode stats                    whole recorded history
  specode stats --since 2026-01-01 --max 50`,

  hook: `specode hook — agent-loop hook (Claude Code Stop hook)

Usage: specode hook stop [--base <git-ref>]        (reads hook JSON on stdin)

  stop                 run check when the agent tries to stop
  --base <git-ref>     check the PR diff instead of uncommitted changes

Exit codes: 0 let the agent stop · 2 keep the agent working (violations) —
setup errors never block, the agent is always allowed to stop on them.

Examples:
  specode init --with-hooks        install the Stop hook wiring
  specode hook stop                what the hook runs each stop attempt`,

  help: `specode help — show help for one command

Usage: specode help [command]

  [command]   any command name from \`specode --help\`; without one the
              global usage is shown

Exit codes: 0 always · 2 unknown command name

Examples:
  specode help check     everything \`specode check\` accepts and returns
  specode help           same as \`specode --help\``,

  completion: `specode completion — print a shell completion script

Usage: specode completion <bash|zsh|fish>

  <shell>   the script is generated from the command table, so it always
            matches this specode version

Exit codes: 0 script printed · 2 missing or unsupported shell

Examples:
  specode completion bash >> ~/.bashrc
  specode completion zsh > "\${fpath[1]}/_specode" && compinit
  specode completion fish > ~/.config/fish/completions/specode.fish`,
};
