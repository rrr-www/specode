/**
 * Per-command help topics in English for the Deep Path and utility
 * commands. Merged with the core topics in usage-commands-en.ts.
 */

/** Secret pass-through for commands that spawn a user test command. */
const RUNNER_ENV_EN = `Environment: SPECODE_PASS_ENV=<NAME,NAME…> lets the spawned command
inherit the named secrets. By default it does not inherit GITHUB_TOKEN,
GH_TOKEN, ACTIONS_RUNTIME_TOKEN, ACTIONS_ID_TOKEN_REQUEST_TOKEN,
SPECODE_LLM_API_KEY or any variable named like a secret (a TOKEN / SECRET /
KEY / PASSWORD / … whole word between underscores, or a name ending in
TOKEN / SECRET / PASSWORD / …: NPM_TOKEN, AWS_SECRET_ACCESS_KEY;
TOKENIZER_MODE still passes through). The env-injected git config family
(GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS, GIT_CONFIG_KEY_<n>,
GIT_CONFIG_VALUE_<n>) is withheld too — its names and values can carry
credentials.`;

export const USAGE_DEEP_EN: Record<string, string> = {
  mutate: `specode mutate — diff-scoped mutation testing (deep path)

Usage: specode mutate [--base <git-ref>] [--dry-run]

  --base <git-ref>   mutants for files changed since the merge base
  --dry-run          list the mutants that would run, without running them

Mutates changed tier2 source files only — never spec or test files — and
judges survivors with mutation.testCommand (or mutation.specCommand when
mutation.judge is "spec").

${RUNNER_ENV_EN}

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

${RUNNER_ENV_EN}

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

  describe: `specode describe — code → spec document / repo overview (advisory)

Usage: specode describe [--no-llm] [target...]

  [target...]   files, directories or globs relative to the specode root;
                omit for an overview: a directory tree with file counts,
                specPaths coverage and the highest riskTier per directory
  --no-llm      skip the LLM pass; emit the deterministic outline only

With targets, renders a Description section (exported declarations and
decision points) plus a Spec draft section of candidate spec statements
with verified file:line citations. With no target, renders the Overview —
file contents are never read, and the LLM sees directory + file names
only. Writes nothing.

Exit codes: 0 document rendered · 2 error (DESCRIBE_NO_TARGET, config)

Examples:
  specode describe                         repo overview: tree + coverage + tiers
  specode describe .                       every file, in detail
  specode describe src/price.ts            one file
  specode describe "src/**" --json         all of src/, machine-readable`,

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

  impact: `specode impact — deterministic blast radius (deep path)

Usage: specode impact [--base <git-ref>] [<target...>]

  <target...>        files to trace, relative to the specode root; without
                     them the diff decides which files to trace
  --base <git-ref>   diff against the merge base with this ref

Builds the repo's import graph with the same resolution rules as check
(extensionless, .js→.ts, index/ init files; Python member submodules) and
reports who pulls each changed file in — direct importers and the full
transitive dependents. Packages and node: builtins add no edges.
Advisory only: it never fails the diff.

Exit codes: 0 always when the report was produced · 2 error

Examples:
  specode impact                 dependents of the uncommitted changes
  specode impact src/a.ts        who breaks if src/a.ts changes
  specode impact --base main     blast radius of the whole PR`,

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

  schema: `specode schema — print the JSON Schema for a specode document

Usage: specode schema <config|lock|json>

  config    specode.yaml — point your editor at it for validation/completion
  lock      .specode.lock.json — the spec manifest format
  json      the shared --json envelope every command emits

The schema is generated from specode's own zod contracts, so it always
matches this version. Output is the JSON document itself in every mode.

Exit codes: 0 schema printed · 2 missing or unsupported document name

Examples:
  specode schema config > specode.schema.json
  specode schema json | jq .properties`,
};

