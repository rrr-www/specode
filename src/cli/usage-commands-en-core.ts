/**
 * Per-command help topics in English for the core flow — the Fast Path
 * (init / lock / check) plus the Decision Card commands (card / ci).
 * Merged with the Deep Path topics in usage-commands-en.ts.
 */

export const USAGE_CORE_EN: Record<string, string> = {
  init: `specode init — create specode.yaml, detecting the project layout

Usage: specode init [--greenfield|--brownfield] [--with-ci] [--with-skills]
                    [--factory] [--with-remediation] [--with-hooks]
                    [--with-instructions] [--force]

  --greenfield|--brownfield  override the auto-detected project kind
  --with-ci                  also write .github/workflows/specode.yml
  --with-skills              install the specode-* agent skills (default in greenfield)
  --no-skills                skip the agent skills even in greenfield / with --with-skills
  --factory                  add merge-queue / auto-merge / maintenance workflows
  --with-remediation         add the bounded auto-remediation workflow
  --with-hooks               merge a Claude Code Stop hook into .claude/settings.json
                             (on an initialized repo, updates only the hook)
  --with-instructions        merge the guardrail block into agent instruction files
                             (on an initialized repo, updates only those files)
                             (AGENTS.md, CLAUDE.md, GEMINI.md, copilot-instructions.md)
  --example                  also write specode-demo/ — a guided five-minute tour
                             of the lock → violate → relock loop (safe to delete)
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

Usage: specode check [--base <git-ref>] [--all] [--allow-spec-change] [--format <fmt>]

  --base <git-ref>      check the commits since the merge base of <git-ref>
                        and HEAD instead of uncommitted changes (pre-PR run)
  --format <fmt>        output format: text (default), json (same as --json),
                        or sarif — SARIF 2.1.0 for code scanning / SARIF viewers
  --all                 scan all governed files for boundary rules, not only changed ones
  --allow-spec-change   acknowledge an intended spec change for this run
                        (CI derives it from the \`spec-change-approved\` label)

Exit codes: 0 pass (or mode=observe without governance violations) ·
            1 violations found · 2 error (usage / config / git)

Examples:
  specode check                check uncommitted changes before committing
  specode check --base main    check every commit since branching off main`,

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
comment is posted.

Environment: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH,
GITHUB_STEP_SUMMARY, SPECODE_BOT_LOGIN (card comment author, default
github-actions[bot]), GITHUB_OUTPUT (step outputs ok, tier, verdict,
violations, automerge are appended; automerge_disarm too when
SPECODE_AUTOMERGE_DISARM=on), SPECODE_CI_COMMENT=off (no card comment and
no PR label read; the SPECODE_AUTOMERGE_DISARM check still calls the
GitHub API when enabled), SPECODE_AUTOMERGE_DISARM=on (disarm a stale
tier0 auto-merge reservation for this PR head before the diff is
inspected; outcome: autoMergeDisarm).

Exit codes: 0 pass · 1 violations · 2 error

Examples:
  - run: npx -y specode@<version> ci   (inside pull_request workflows)`,
};
