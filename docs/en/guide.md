# 3. Usage guide

[Back to the index](./README.md) | Previous: [2. Getting started](./getting-started.md) | Next: [4. Using GitHub Actions](./github-actions.md)

For people who finished the tutorial: how to use specode in a real project.

```mermaid
flowchart LR
  dev["Developer / AI agent"] -->|code change| local["specode check<br/>local, under 0.2s"]
  local -->|pass| pr["Open a PR"]
  local -->|violation| dev
  pr --> ci["specode ci<br/>GitHub Actions"]
  ci --> card["Decision Card<br/>a single PR comment"]
  card -->|ready| merge["Review and merge"]
  card -->|needs work| dev
```

## Contents

- [Choosing how to adopt](#choosing-how-to-adopt)
- [Adding to an existing project](#adding-to-an-existing-project)
- [Using check correctly](#using-check-correctly)
- [When changing a spec](#when-changing-a-spec)
- [Previewing the Decision Card locally](#previewing-the-decision-card-locally)
- [Using with AI agents](#using-with-ai-agents)
- [Command list](#command-list)
- [Pausing and uninstalling](#pausing-and-uninstalling)

## Choosing how to adopt

| Project | Command | Starting mode | Best when |
| --- | --- | --- | --- |
| Starting fresh | `specode init --greenfield` | `enforce` (blocks on violations) | You want the rules enforced from day one |
| Already exists | `specode init --brownfield` | `observe` (report only) | You want to watch first |

A bare `specode init` auto-detects from the folder contents.

After init, consider adding `language: en` (or `ja`) to `specode.yaml` so every teammate's
output and the PR Decision Card use the same language
(see [language in the configuration reference](./configuration.md)).

> Even in `observe` mode, changes to `specode.yaml`, `.specode.lock.json`, `.github/workflows/`,
> `.github/actions/`, `action.yml`, and `CODEOWNERS` are always blocked — the harness contract
> itself must never change silently.
> Only changes visible in the git diff are in scope, so a newly created file is not detected
> as a violation until it is staged (`git add`) or committed.

## Adding to an existing project

For a project already in motion, phase it in instead of blocking from day one.

```bash
specode init --brownfield
specode check
```

`init --brownfield` auto-detects layouts like `src/` and `tests/` and writes the config.
Verify that the generated `specode.yaml`'s `specPaths` (the files to protect) matches your intent.

### Recommended rollout

```mermaid
flowchart LR
  s1["1. Adopt in observe"] --> s2["2. Watch the findings"]
  s2 --> s3["3. Narrow the protected scope"]
  s3 --> s4["4. Switch to enforce"]
  s4 --> s5["5. Widen the scope"]
```

1. **Adopt in observe**: violations are reported but never block, so existing CI is unaffected.
2. **Watch the findings**: open a few PRs and see what gets flagged.
3. **Narrow the protected scope**: start `specPaths` with only your most critical module's tests (e.g. `tests/billing/**`).
4. **Switch to enforce**: set `mode` to `enforce` in `specode.yaml`.
5. **Widen the scope**: run `specode lock` each time you add to `specPaths`.

Escape-hatch detection covers **only lines added in this change**. A hundred existing `any`s are
never flagged; the run only stops when a 101st is added. Old code does not need fixing first.

## Using check correctly

| Command | What it inspects | When to use |
| --- | --- | --- |
| `specode check` | Uncommitted changes (including new files) | Frequently, while working |
| `specode check --base main` | Commits since diverging from `main` | Before a PR |
| `specode check --all` | The above, plus import boundary rules (`boundaries`) applied repo-wide | After adding a rule |

Either way, whether spec files still match the lock is verified every run.

`check` runs in this order:

```mermaid
flowchart LR
  diff["Collect the changes"] --> tier["Compute risk tier"]
  tier --> hatch["Scan for escape hatches<br/>(added lines only)"]
  hatch --> lock["Compare with the lock"]
  lock --> more["Import rules,<br/>runtime evidence (if configured)"]
  more --> sha["Verify the commit"]
  sha --> out{"Violations?"}
  out -->|None| ok["Pass (exit 0)"]
  out -->|Any| ng["Fail (exit 1)<br/>observe: 0"]
```

### Exit codes

Scripts and CI can branch on the exit code.

| Exit code | Meaning |
| --- | --- |
| `0` | Pass (or `observe` mode) |
| `1` | Violations found |
| `2` | Usage, config, or git error |

### Machine-readable output (`--json`)

`--json` prints the result as JSON — handy for AI agents and your own scripts.

```bash
specode check --base main --json
```

Errors come back in the same shape, so `code` (what happened), `why`, and `fix` tell you the
next action. `--json` output stays English regardless of language settings, so scripts and
agents parse it reliably.

### SARIF output (`--format sarif`)

`--format sarif` emits the result as SARIF 2.1.0, ready for GitHub code scanning or any SARIF viewer.

```bash
specode check --base main --format sarif > results.sarif
```

Each violation maps to one SARIF result: `ruleId` is the specode error code; acknowledged
violations are demoted to `warning`, the rest stay `error`. `--format json` is the same output
as `--json`, and an explicit `--format` always wins over `--json`.

```json
{
  "version": 1,
  "command": "check",
  "ok": false,
  "violations": [],
  "error": "git diff failed: fatal: ambiguous argument 'main...HEAD': ...",
  "code": "REF_NOT_FOUND",
  "why": "The base ref to diff against does not exist in this clone.",
  "fix": "Pass an existing ref with --base (e.g. `--base origin/main`); in CI fetch full history with `fetch-depth: 0`."
}
```

## When changing a spec

The procedure for fixing a test or updating a spec:

1. Edit the spec files (tests, types).
2. Regenerate the lock. Write a concrete reason for whoever reads it later.

   ```bash
   specode lock --reason "payment deadline changed from 30 to 45 days"
   ```

3. Commit and open a PR.
4. A reviewer confirms the change and adds the `spec-change-approved` label to the PR.

To preview the "approved" result locally, pass `--allow-spec-change`:

```bash
specode check --base main --allow-spec-change
```

```mermaid
sequenceDiagram
  actor Dev as Developer
  participant Repo as Repository
  participant CI as specode ci
  actor Rev as Reviewer
  Dev->>Repo: Edit spec files
  Dev->>Repo: specode lock --reason "why"
  Dev->>CI: Push the PR
  CI-->>Rev: Spec changes shown on the card
  Rev->>CI: Apply the spec-change-approved label
  CI-->>Rev: Re-judged as acknowledged — pass
```

Acknowledged violations do not disappear — they are shown as "acknowledged", so what changed
stays visible afterwards.

> Lock newly added test files too with `specode lock`.
> Until a file is in the lock, its edits and deletion are not detected. Merely adding a new
> file is not a violation, so this is easy to forget.

## Previewing the Decision Card locally

You can render the same card that gets posted to the PR, locally.

```bash
specode card --base main --no-llm         # print to the terminal
specode card --base main -o card.md       # write to a file
```

The card contains:

- Files whose specs changed
- Added or changed functions
- Spots a human should review (high-risk files, violations)
- "Worth noticing" changes such as branches no test covers or removed public functions (advisory — never violations)
- The list of mechanically verified checks

`--no-llm` builds the card without AI. Without an API key configured, omitting it gives the same result.

## Using with AI agents

`specode init --with-skills` (automatic in `--greenfield`; opt out with `--no-skills`) installs four playbooks for AI agents
under `.agents/skills/`. Agents that support the `SKILL.md` format — Claude Code, Devin, Codex,
and others — read these while working.

| Skill | Role |
| --- | --- |
| `specode-frame` | Frame the change and estimate its risk tier |
| `specode-spec` | Write spec tests first, then run `specode lock` |
| `specode-impl` | Implement until `specode check --json` passes |
| `specode-audit` | Scrutinize the change from an independent viewpoint |

Point agents at `--json` output — the concrete `fix` instructions let them repair in one pass.

### Checking every time work ends (the Claude Code Stop hook)

`check` is offline and fast, so it can run not just before a PR but every time the agent tries
to finish. `specode init --with-hooks` adds this Stop hook to `.claude/settings.json`:

```json
{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "npx --no-install specode hook stop || { code=$?; [ \"$code\" -eq 2 ] && exit 2; echo 'specode hook: specode is not installed or failed to run — install it (npm i -D specode or npm i -g specode)' >&2; exit \"$code\"; }" } ] } ] } }
```

- Existing settings and other hooks are preserved; re-running never duplicates the hook.
- On machines without specode, the hook fails loudly with install instructions instead of silently (agent work is not blocked).
- On a project that already has specode config, `init --with-hooks` (without `--force`) updates only `.claude/settings.json`; `specode.yaml` and the lock stay untouched. An older plain `npx --no-install specode hook stop` entry is replaced with the above form by the same command.
- If `.claude/settings.json` does not parse as JSON, it is never overwritten — even with `--force` (a `CLAUDE_SETTINGS_INVALID` warning is emitted).
- `npx --no-install` uses the project's installed specode — nothing is downloaded on each agent stop.
- When `.claude` is a symlink or a non-directory file, the link is not followed; a warning is emitted and nothing is written.

What `specode hook stop` does:

| Situation | Exit code | stderr |
| --- | --- | --- |
| No violations | 0 | (silent) |
| Violations `check` would fail (enforce mode, or a governance violation) | 2 (the agent keeps working) | Per-violation code, `path:line`, Why, Fix, plus the rule: never edit spec files, `.specode.lock.json`, or `specode.yaml` to pass |
| `mode: observe` with no governance violation | 0 | The same report (non-blocking) |
| `stop_hook_active` was true when it should have blocked | 0 | A single line escalating to the human (circuit breaker — only one automatic retry) |
| Setup errors (no `specode.yaml`, not a git repo, etc.) | 0 | A single line with a code (setup problems never block the agent) |
| Wrong or missing hook name | 2 | `UNEXPECTED_ARGUMENT` / `HOOK_NAME_MISSING` with Why and Fix |

The hook reads the JSON Claude Code passes on stdin (empty or invalid JSON is treated as `{}`).
Without `--cwd`, the JSON's `cwd` is inspected.
Without `--base`, uncommitted changes are checked — same as `check`.
With `--base <ref>`, changes since divergence are checked whether committed or not.
`specode hook stop` accepts the global `--json` flag, but results are returned through the exit
code and stderr, not stdout (the Stop hook's notification channel is stderr). stdout stays empty.
How a notification that returns only exit code 0 and stderr (watchdog reports, human escalation)
reaches the user's screen depends on the calling environment and is outside E2E test coverage.

### Guarding hook-less agents too (instruction files)

Agents without a hook mechanism — Devin, Cursor, Codex, Gemini, Copilot — read repository
instruction files. `specode init --with-instructions` appends a guardrail block to them.

- Appends only to files that exist: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`.
- If none exists, a new `AGENTS.md` is created (the shared convention across agents).
- The block is wrapped in `<!-- specode:agent-instructions:v1 -->` markers, so re-runs never duplicate it; stale blocks are updated in place.
- Symlinks, unreadable files, and files with unbalanced markers are left alone with a warning (`AGENT_INSTRUCTIONS_REFUSED` / `AGENT_INSTRUCTIONS_INVALID`).

## Command list

| Command | In one line | Details |
| --- | --- | --- |
| `specode init` | Create the config file | this page |
| `specode lock` | Regenerate the spec lock | this page |
| `specode check` | Check changes | this page |
| `specode card` | Render the Decision Card | this page |
| `specode ci` | Run everything in CI and comment on the PR (job summary when no comment is posted) | [4. GitHub Actions](./github-actions.md) |
| `specode resolve-threads` | Resolve outdated bot review threads | [4. GitHub Actions](./github-actions.md) |
| `specode evidence` | Record a test run as evidence | [5. Deep Path](./deep-path.md) |
| `specode mutate` | Measure test strength on changed tier2 source files (never spec/test files) | [5. Deep Path](./deep-path.md) |
| `specode audit` | Have another AI model review | [5. Deep Path](./deep-path.md) |
| `specode remediate` | Let AI auto-fix violations | [5. Deep Path](./deep-path.md) |
| `specode learn` | Mine past reverts/hotfixes for prevention proposals | [5. Deep Path](./deep-path.md) |
| `specode describe` | Build spec drafts and a repo overview from code | [5. Deep Path](./deep-path.md) |
| `specode impact` | List who imports a changed file | [5. Deep Path](./deep-path.md) |
| `specode gc` | Find unused config and stale lock entries | [5. Deep Path](./deep-path.md) |
| `specode stats` | Summarize what specode delivered (relock count, relocks that lowered test totals, state file counts) | [specode stats](#specode-stats) |
| `specode hook stop` | Check as a Claude Code Stop hook | this page |
| `specode help <command>` | Options and examples for one command (suggests the closest name on typos) | `specode --help` |
| `specode completion` | Print a shell completion script (bash / zsh / fish) | [specode completion](#specode-completion) |

Global options (work before or after the command):

| Option | Meaning |
| --- | --- |
| `--json` | Output as JSON (exception: `specode hook stop` never uses stdout by design, so stdout stays empty even with this flag) |
| `--config <path>` | Where `specode.yaml` lives; its folder becomes the working directory |
| `--cwd <path>` | Working directory |
| `--help` / `--version` | Help and version |

### specode stats

Summarizes what specode did in this repository from git history and `.specode/` state files.
Read-only; touches neither network nor AI.

```bash
specode stats                       # summarize the last 200 lock changes
specode stats --since "4 weeks ago" # restrict to the last 4 weeks
specode stats --max 50 --json       # JSON output
```

- Reads commits that changed `.specode.lock.json`, following first parents only from HEAD.
- `--since` filters on git committer dates; displayed dates are author dates. After rebasing old commits, results can list dates earlier than the cutoff.
- Per commit: the lock reason, file count, test count (total `testCount`), and the delta from the previous version.
- All reads use local objects only (`GIT_NO_LAZY_FETCH=1`). In a partial clone without blobs, missing versions are counted as "not fetched" — no remote is contacted.
- Relocks that decreased the test total are listed separately — review them.
- Relocks with an empty reason, unreadable versions, and deleted versions are counted too.
- State files for remediation, learn, evidence, mutation, and audit are summarized as counts; "none" when absent.

### specode completion

Prints a shell completion script. Generated from the command table, so it always matches your specode version.

```bash
specode completion bash >> ~/.bashrc
specode completion zsh > "${fpath[1]}/_specode" && compinit
specode completion fish > ~/.config/fish/completions/specode.fish
```

## Pausing and uninstalling

- **Pause temporarily**: set `mode` to `observe` in `specode.yaml`. It keeps reporting but stops blocking.
- **Remove completely**: delete the following. specode leaves nothing else behind.
  - `specode.yaml`
  - `.specode.lock.json`
  - `.specode/`
  - `.github/workflows/specode*.yml`
  - `.agents/skills/specode-*`
