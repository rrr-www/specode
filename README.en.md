# specode

English | [日本語](./README.md)

> Stop maintaining dead specs. Lock specs in code, auto-generate spec diffs on every PR.

`specode` is a lightweight, deterministic **Code as Spec** harness: a CLI and GitHub Action
that treats your spec files (types, invariants, executable spec tests) as locked artifacts.
Every PR is checked against the lock — spec changes become visible, intentional events,
and every PR gets a **Decision Card**: a 30-second review summary with machine-verified
evidence, not vibes.

## Why

AI agents (and humans) silently weaken specs: a `type: ignore` here, a deleted test case
there, a spec file edited to match buggy code. `specode` makes that impossible to hide:

- **Spec Lock** — SHA-256 manifest over your spec files. Any modification, deletion, or
  *test-count decrease* is a `SPEC_LOCK_VIOLATION`. Test counts are compared only for a
  file whose content changed: when a newer specode counts tests differently (hooks such
  as `test.beforeEach`, `test.describe` suites, `fixme` / `runIf` tests are not live
  tests), an unchanged locked file is not a violation and needs no re-lock.
- **Escape Hatch detection** — scans *added diff lines only* for `: any`, `as unknown as`,
  `@ts-ignore`, `eslint-disable`, `# noqa`, `.skip(`, `pytest.skip(`, a tautological
  `assert True` and friends —
  string/comment-aware so `"do not use : any"` does not false-positive. Where TS/JS
  syntax is ambiguous (`/` as division or regex, JSX text) every reading is followed and
  only what all of them hide is hidden; an added line too complex to follow is itself
  reported (`ESCAPE_HATCH`, Fix: split the line) rather than passed unchecked.
- **SHA Discipline** — every check and card is bound to an exact commit SHA. In CI the
  card certifies the PR head SHA from the event and `SHA_MISMATCH` fires when the
  checked commit is neither that SHA nor GitHub's merge commit of it; when a new commit
  is pushed, the previous card is relabelled STALE until the fresh card replaces it.
- **Decision Cards** — deterministic Markdown summaries posted to each PR as *one*
  canonical comment (never more than one). It notifies only when the PR is ready or
  needs a human; while auto-remediation is still working it is updated silently.
  Optional LLM reverse-spec with citation verification; falls back gracefully to
  deterministic output when no API key is set. The deterministic part also lists the
  functions declared on added lines, *untested branches* (an added `if` / `else` /
  `case` / `catch` in a source file that no spec or test changed — not deleted — in
  the PR refers to) and *breaking-change candidates* (a public export removed and not
  exported again in the same file or a new one, destructive SQL such as `DROP COLUMN`) —
  advisory, never a violation —
  and the finding count of the last `specode audit` for the commit.
- **Risk Tiers** — `tier2` > `tier1` > `tier0` classification per changed file, driven by
  your own glob config.

```mermaid
flowchart LR
  dev["Developer / AI agent"] -->|code change| local["specode check<br/>local, under 0.2s"]
  local -->|pass| pr["Open a PR"]
  local -->|violation| dev
  pr --> ci["specode ci<br/>in CI"]
  ci --> card["Decision Card<br/>comment on the PR"]
  card -->|clean| merge["Review and merge"]
  card -->|action needed| dev
```

The same loop, split by cost: `check` is the fast path (offline, deterministic,
runs on every change). Everything heavy — mutation testing, a second-opinion
audit, auto-remediation — is a separate deep-path command whose report the
Decision Card picks up.

```mermaid
flowchart LR
  subgraph fast["Fast path — every change, < 0.2s, offline"]
    check["check / ci"]
  end
  subgraph deep["Deep path — opt-in commands"]
    ev["evidence<br/>test-run receipts"]
    mu["mutate<br/>test strength"]
    au["audit<br/>second-opinion AI"]
    re["remediate<br/>auto-fix loop"]
  end
  ev -->|"evidence.json"| check
  mu -->|"mutation.json"| card2["Decision Card"]
  au -->|"audit.json"| card2
  re -->|"remediate.json"| card2
  check --> card2
```

## Contents

- [Why](#why)
- [Documentation](#documentation)
- [Quickstart](#quickstart)
- [Commands](#commands)
- [Example Decision Card](#example-decision-card)
- [Agent skills](#agent-skills)
- [Agent loop: Claude Code Stop hook](#agent-loop-claude-code-stop-hook)
- [Agent loop: instruction files (other agents)](#agent-loop-instruction-files-other-agents)
- [Other agents and forges](#other-agents-and-forges)
- [GitHub Action](#github-action)
- [Benchmarks](#benchmarks)
- [Design constraints](#design-constraints)
- [Configuration](#configuration) — [Spec strength](#spec-strength) ·
  [Boundaries](#boundaries) · [Output language](#output-language) ·
  [Environment variables](#environment-variables)
- [Disabling / uninstalling](#disabling--uninstalling)
- [License](#license)

## Documentation

| Document | Contents |
| --- | --- |
| [1. Concepts and terms](./docs/en/concepts.md) | What specode protects, and what the terms mean |
| [2. Getting started](./docs/en/getting-started.md) | A hands-on tutorial: build a sample, catch a violation, fix it |
| [3. Usage guide](./docs/en/guide.md) | Adopting into an existing project, daily use, changing a spec |
| [4. Using GitHub Actions](./docs/en/github-actions.md) | Per-PR checks and the Decision Card comment |
| [5. Deep Path](./docs/en/deep-path.md) | Test strength, second-AI review, auto-remediation |
| [6. Configuration reference](./docs/en/configuration.md) | Every `specode.yaml` key |
| [7. Troubleshooting](./docs/en/troubleshooting.md) | Error fixes and FAQ |
| [8. Using alongside other tools](./docs/en/integrations.md) | Agents, linters, SDD tools, non-GitHub CI |

## Quickstart

Requires Node 22+ and git. `check` diffs against git history — run inside a
git repository (`git init` first in a brand-new project).

```bash
# Install (the bin is `specode`, the npm package is `specode`)
npm i -g specode
# or without installing:
npx -y specode --help
```

```bash
# Greenfield — new project, enforce from day one
specode init --greenfield
specode lock
specode check
```

```bash
# Brownfield — existing repo, observe-only until you're ready
specode init --brownfield   # auto-detects src/tests layout, mode: observe
specode lock
specode check               # observe mode: reports violations and exits 0 —
                             # except governance edits (specode.yaml, the lock
                             # file, workflows), which exit 1 in any mode
```

## Commands

| Command | Purpose |
| --- | --- |
| `specode init [--greenfield\|--brownfield] [--with-ci] [--with-skills] [--factory] [--with-remediation] [--with-hooks] [--with-instructions]` | Generate `specode.yaml`, optionally CI workflow + agent skills + merge-queue/auto-merge/weekly-maintenance templates + the auto-remediation workflow + the Claude Code Stop hook + the agent-instruction guardrail block |
| `specode lock [--reason "..."]` | (Re)generate `.specode.lock.json` — an intentional spec change |
| `specode check [--base <ref>] [--all] [--allow-spec-change] [--json]` | Diff → risk tier → escape hatches → spec lock → SHA verify |
| `specode mutate` | Diff-scoped mutation testing on changed tier2 source files, never spec or test files (deep path) |
| `specode evidence [--kind <name>] [--timeout <sec>] -- <cmd...>` | Record/list SHA-tied runtime evidence (`.specode/evidence.json`): `--kind` plus a command records, no arguments lists; one without the other is an error |
| `specode audit` | Heterogeneous-model second opinion → `.specode/audit.json` (advisory) |
| `specode remediate` | Bounded auto-remediation loop (max attempts; spec files, the config and its presets, the lock file and workflows are frozen) |
| `specode resolve-threads [--repo <owner/repo>] [--pr <n>]` | Auto-resolve outdated bot review threads (CI; token from `GITHUB_TOKEN`) |
| `specode card [--base <ref>] [--no-llm] [--allow-spec-change] [-o <file>] [--json]` | Render the Decision Card Markdown |
| `specode ci [--base <ref>] [--no-llm] [--allow-spec-change] [--json]` | One-shot GitHub Actions flow: check → card → single PR comment (created only when the card is ready or needs a human), or the job summary when no comment is posted (an explicit `--base` wins over the event's base SHA) |
| `specode learn [--max <n>] [--open-issues [--repo <owner/repo>]] [--json]` | Harness-Gap Loop: mine reverts/hotfixes → prevention proposals (`.specode/learn.json`); `--open-issues` files each new one as a GitHub issue |
| `specode describe [--no-llm] [target...] [--json]` | Code → spec document for named files/dirs/globs, or a repo overview when no target is given (directory tree + spec coverage + risk tiers); writes nothing (advisory) |
| `specode impact [<target...>] [--base <ref>] [--json]` | Deterministic blast radius: builds the repo's import graph and reports who pulls each changed (or named) file in — direct importers plus the transitive dependents (advisory) |
| `specode gc [--json]` | Entropy sweep: dead globs, stale lock entries, `.specode` state drift |
| `specode stats [--since <git date>] [--max <n>] [--json]` | What specode delivered, read-only and offline: spec-lock history (relocks, empty reasons, relocks whose test total went down, net test growth) plus `.specode/*.json` state counts |
| `specode hook stop [--base <ref>]` | Claude Code Stop hook: runs `check` on every agent turn; exit 2 sends the violations back to the agent |
| `specode help <command>` | Options and worked examples for one command — a mistyped command or flag names the closest match |
| `specode completion <bash\|zsh\|fish>` | Print a shell completion script, generated from this version's command table |

All commands support `--json` for machine-readable output; global flags (`--json`,
`--config`, `--cwd`) may come before or after the command. Every `--json` document is
validated against a Zod schema before it is printed (`src/cli/json-schema.ts`) — errors
too: `{"ok": false, "code": "CONFIG_INVALID", "error": …, "why": …, "fix": …, "issues": […]}`.

With `--config <subdir>/specode.yaml`, the directory of the config file is the specode
root for every command: `.specode/` state, the lock file and reports are read and
written there, and the test commands of `mutate` and `evidence` run there.

`.specode/*.json` state and report files are never read or written through a symlink:
the file must be a regular file and `.specode` a real directory below the specode
root. `audit`, `mutate`, `evidence` and `learn` stop with `STATE_FILE_UNSAFE`
(`STATE_FILE_UNWRITABLE` for an I/O failure while writing) and `remediate` refuses to
run its loop. `check`, `card` and `ci` keep going but fail closed — a refused evidence
file counts as missing evidence, a refused `remediate.json` as an invalid state file —
and warn with `STATE_FILE_UNSAFE`; `gc` lists each refused file as a finding.

`specode evidence` records a run only for a tree that equals `HEAD`. Apart from
specode's own state files (`.specode/{evidence,remediate,audit,learn,mutation}.json`
below the specode root), any modified, staged, renamed or untracked file refuses the
recording (`EVIDENCE_DIRTY_WORKTREE`), and the tree is checked again after the command
ran (`EVIDENCE_TREE_CHANGED` when a tracked file changed meanwhile). Test output that
is written inside the repository (coverage, reports, caches) must therefore be
git-ignored: an untracked file left behind by one run refuses the next recording.

`specode remediate --base <ref>` re-checks the working tree after each patch (merge
base → working tree, uncommitted and untracked files included), so the loop sees the
fixes it applied; `check --base <ref>` compares commits only (`<ref>...HEAD`). A patch
is applied to all of its files or to none (`REMEDIATION_APPLY_FAILED` after a rollback),
only files that were sent to the model may be edited, and when every remaining
violation is on a file the loop may not edit it stops as `STUCK` without calling the
LLM or consuming an attempt.
Files that are not valid UTF-8 are neither sent nor edited. For a PR whose spec change
is approved (`spec-change-approved`), pass `--allow-spec-change` so the loop ignores
the same acknowledged Spec Lock and governance violations `ci` does.

**Spec weakening signals (advisory).** Whenever a spec file changes — approved or
not — `check` and the Decision Card also look for edits that keep the test count but
check less: fewer assertions in a file (`assertions_removed`), a weaker matcher on the
same subject (`matcher_weakened`, e.g. `toEqual` → `toBeDefined`, `==` → truthiness,
`pytest.raises(ValueError, match=…)` → `pytest.raises(Exception)`), or only the expected
literal rewritten (`expected_value_changed`, e.g. `toBe(4)` → `toBe(5)`). Comments and
strings are ignored, and moved or re-indented lines are not signals. They are never
violations and never change the exit code: `check` prints them after the result,
`check --json` adds the optional field `specWeakening`, and the card shows a
`🔬 Spec Weakening Signals` section, so a legitimate-looking relock stays reviewable.

Exit codes: `0` pass (or `mode: observe`), `1` violations (`mode: enforce`, or any
unacknowledged governance violation), `2` usage/config/git/execution error — for every
command. Running `specode` without a command is a usage error (`COMMAND_MISSING`,
exit `2`); only `--help` and `--version` work without one. A stray positional argument
is `UNEXPECTED_ARGUMENT`; arguments after `--` are accepted by `evidence` only. A
numeric flag outside its range is `INVALID_FLAG_VALUE` (`evidence --timeout`: a
positive number of seconds, at most 86400; `learn --max`: an integer from 1 to 5000).

## Example Decision Card

```markdown
<!-- specode:decision-card:v1 sha:d3adb33f… -->
## 🔴 specode — FAIL

**Risk tier:** `tier2` · **Certified SHA:** `d3adb33f` · **Mode:** `enforce`

### ⚠️ Violations
- **ESCAPE_HATCH** `src/auth.ts:42` — Escape hatch `as any` added
  - Why: It weakens the type system and hides defects the spec cannot see.
  - Fix: Give the value a precise type (or `unknown` + narrowing) instead.

<details><summary>Machine verification</summary>
| Check | Result |
| Spec lock | clean |
| Escape hatches | 1 found |
| Reverse-spec | deterministic (no LLM) |
| Duration | 61ms |
</details>
```

## Agent skills

`specode init --with-skills` (default in greenfield; opt out with
`--no-skills`) installs four
[`SKILL.md`](https://agentskills.io)-format skills under `.agents/skills/` for
Claude Code, Devin, Codex and compatible agents:

- `specode-frame` — frame the change, assign risk tier
- `specode-spec` — write spec tests first, then `specode lock`
- `specode-impl` — implement until `specode check --json` passes
- `specode-audit` — independent adversarial audit of the diff

## Agent loop: Claude Code Stop hook

`check` is offline and fast, so it can run every time the agent tries to
finish a turn instead of only after a PR. `specode init --with-hooks` merges
this into `.claude/settings.json` (existing settings and hooks are kept; a
re-run is a no-op; a file that is not valid JSON is never overwritten, not
even with `--force` — init warns `CLAUDE_SETTINGS_INVALID` and leaves it):

```json
{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "npx --no-install specode hook stop || { code=$?; [ \"$code\" -eq 2 ] && exit 2; echo 'specode hook: specode is not installed or failed to run — install it (npm i -D specode or npm i -g specode)' >&2; exit \"$code\"; }" } ] } ] } }
```

`npx --no-install` runs the locally installed `specode` (add it as a
devDependency) and never downloads on an agent turn. The guard makes a
missing or broken CLI fail visibly (a non-blocking hook error with the
install hint) instead of silently losing the guardrail; exit 0 and the
blocking exit 2 pass through. On an existing setup, `init --with-hooks`
(without `--force`) updates only `.claude/settings.json` and leaves
`specode.yaml` and the lock untouched; a hook written by an older release as
a bare `npx --no-install specode hook stop` is upgraded to the guarded form
by the same command.

## Agent loop: instruction files (other agents)

Agents without a hook API — Devin, Cursor, Codex, Gemini, Copilot — read the
repository's instruction files. `specode init --with-instructions` merges a
marker-delimited guardrail block into whichever of `AGENTS.md`, `CLAUDE.md`,
`GEMINI.md` and `.github/copilot-instructions.md` exist (creating `AGENTS.md`
when none does). The merge is idempotent, updates a stale block in place,
and refuses files that are not regular in-repo files or have unbalanced
markers.

| Situation | Exit | stderr |
| --- | --- | --- |
| no active violation | 0 | nothing |
| violations `check` would fail on (enforce, or any governance violation) | 2 — the agent keeps working | each violation's code, `path:line`, Why and Fix, plus “never edit spec files, `.specode.lock.json` or `specode.yaml` to make it pass” |
| `mode: observe`, no governance violation | 0 | the same report (not blocking) |
| `stop_hook_active: true` and it would block | 0 | one line: escalating to the human (circuit breaker — one automatic retry, never a loop) |
| setup error (no `specode.yaml`, not a git repo, …) | 0 | one line with the code — a broken setup never wedges the agent |
| unknown / missing hook name | 2 | `UNEXPECTED_ARGUMENT` / `HOOK_NAME_MISSING` with Why / Fix |

The hook reads Claude Code's JSON payload on stdin (empty or invalid JSON is
treated as `{}`) and checks the payload's `cwd` unless `--cwd` is given.
Without `--base` it checks uncommitted changes, like `check`; with
`--base <ref>` it checks everything since the merge base, committed or not.
Output follows the output language (English / Japanese).

## Other agents and forges

- **Other agents**: `specode init --with-instructions` merges the guardrail
  block into `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` /
  `.github/copilot-instructions.md` (see *Agent loop: instruction files*).
- **Other forges**: set `forge: none` in `specode.yaml` (or
  `SPECODE_FORGE=none`) and `specode ci` runs the same checks with no GitHub
  API call — the Decision Card goes to stdout and the exit code still gates,
  so GitLab CI, Bitbucket Pipelines, Jenkins, etc. can run
  `specode ci --base "origin/$TARGET_BRANCH"`. GitHub-only commands
  (`resolve-threads`, `learn --open-issues`) refuse with `FORGE_UNSUPPORTED`.
- **Spec-writing tools** (GitHub Spec Kit, OpenSpec, Kiro): complementary —
  specode enforces specs rather than writing them. Add the tool's spec
  directory (e.g. `openspec/specs/**`, `.kiro/specs/**`) to `specPaths` and
  their decay is detected like any spec change.
- **Linters / SAST** (ESLint, Semgrep): separate concerns — specode only
  inspects added lines for escape hatches and guards spec files, never
  rescanning existing code. `specode check` finishes in under 0.2s offline,
  so it can run inside pre-commit hooks or Danger rules too.
- **Mutation testing** (Stryker, PITest): `specode mutate` is a lightweight,
  language-agnostic variant that runs any test command with no extra
  dependency; reach for the dedicated tools when you need their deeper
  mutant sets and reports.
- **LLM providers**: OpenAI-compatible (`/chat/completions`) and Anthropic
  (`/v1/messages`) endpoints — switch via `SPECODE_LLM_BASE_URL` /
  `SPECODE_LLM_PROVIDER` (Ollama, LiteLLM, vLLM, …). Every LLM feature falls
  back to deterministic output when the key is missing, the call times out,
  or the JSON is malformed.

## GitHub Action

`specode init --with-ci` writes `.github/workflows/specode.yml` (template:
`src/templates/specode.yml`). It runs `specode ci` on `pull_request` (including
`labeled`/`unlabeled`, so adding `spec-change-approved` re-runs it), keeps the
Decision Card as a single comment, and cancels stale runs via `concurrency`.
Checkout must use `fetch-depth: 0` so the PR base commit is in the clone. Required
permissions: `contents: read`, `issues: write` (labels + the card comment),
`pull-requests: write`. Every generated workflow checks out with
`persist-credentials: false`: no step pushes or fetches afterwards, so the token is
not left in `.git/config`.

`specode ci` also writes step outputs to `$GITHUB_OUTPUT` (the generated step has
`id: specode`): `ok` (exit code 0), `tier` (`tier0` | `tier1` | `tier2`), `verdict`,
`violations` (every reported violation, acknowledged ones included) and `automerge`
(see *Tier-0 auto-merge* below). `ci --json` reports the same gate as the optional
fields `riskTier` and `autoMerge`. Set `SPECODE_CI_COMMENT=off` to run `ci` for its
verdict and outputs only — no GitHub API call and no card comment. That run does not
read PR labels either, so it does not see `spec-change-approved`.

The card comment is identified by its marker on the first line of the comment body
**and** its author (`github-actions[bot]` by default; set `SPECODE_BOT_LOGIN` when
posting with another token — `BOT_LOGIN_MISMATCH` warns when the card was posted by a
different login). A comment that only quotes the marker is never edited or deleted.
Comment posting never changes the verdict: forked PRs (403), rate limits (including a
secondary rate limit that answers 403 without `retry-after`), API or network errors
degrade to the job summary plus a coded warning (`COMMENT_FORBIDDEN`,
`COMMENT_RATE_LIMITED`, `COMMENT_POST_FAILED`, `CARD_RECREATE_FAILED`, …).

**Silence Until Ready.** GitHub notifies on a new comment and never on an edit, so
`specode ci` chooses between the two. Each card is classified and the state is
recorded on the second line of the comment body
(`<!-- specode:card-state:v1 <state> -->`):

| State | When | Comment |
| --- | --- | --- |
| `ready` | the card passes | created, or deleted and re-created when the previous card was in another state (notifies); edited in place when it was already `ready` |
| `needs_human` | the card fails and nothing automatic is left to try | same as `ready` |
| `in_progress` | the card fails while `specode remediate` is still working | an existing card is edited in place; no comment is created — the card goes to the job summary only |

```mermaid
stateDiagram-v2
  [*] --> in_progress: failing, remediation still running
  [*] --> needs_human: failing, nothing left to try
  [*] --> ready: passing
  in_progress --> in_progress: edit in place (no notify)
  in_progress --> ready: recreate (notify)
  in_progress --> needs_human: recreate (notify)
  needs_human --> ready: recreate (notify)
  ready --> needs_human: recreate (notify)
  ready --> ready: edit in place (no notify)
  needs_human --> needs_human: edit in place (no notify)
  ready --> in_progress: edit in place (no notify)
  needs_human --> in_progress: edit in place (no notify)
```

`in_progress` is deliberately narrow: the last attempt in `.specode/remediate.json`
must be `applied`, recorded for the certified PR head SHA (or the checked commit), and
the circuit breaker must still allow another attempt (cap not reached, violation
signature not repeated). Every other failing card — including any repository that
does not run the loop — is `needs_human` and notifies. A card left by an older
version has no state marker, so the first `ready` / `needs_human` run after upgrading
re-creates it once. If an old card was deleted but the new result could not be posted,
the warning is `CARD_RECREATE_FAILED` (it says how many outdated cards remain on the
PR) and the card is in the job summary. When the delete itself fails (403, 5xx or a
network error) the old card is overwritten in place instead, so no second card is
posted; `CARD_DELETE_FAILED` then says the card is current but GitHub sent no
notification. Duplicate cards are removed on every update, and
`CARD_DUPLICATE_REMAINS` reports the ones that could not be. `ci --json` reports the
optional fields `cardState` and `commentAction` (`created` | `updated` | `recreated` |
`suppressed`).

**Opting in: `remediation.auto: true`.** The narrow rule above notifies when `ci`
runs before the loop has recorded anything — the usual order when a failing check is
what starts the loop. A repository that runs `specode remediate` for every failing
PR can declare it with `remediation.auto: true` (default `false`). A failing card is
then `in_progress` until the circuit breaker stops, including when
`.specode/remediate.json` does not exist yet or only holds attempts for another
commit. It turns `needs_human` (and notifies) when the last attempt is `stuck`, the
recorded attempts reach `remediation.maxAttempts`, the violation signature equals the
previous attempt's, or the state file exists but cannot be parsed
(`REMEDIATION_STATE_INVALID`). It also turns `needs_human` when the loop stopped
without calling the LLM because no remaining violation is on a file it may edit (a
locked spec, the config, a workflow): `remediate` then writes a `halt` record into
`.specode/remediate.json`, bound to the commit and the violation signature. The
record is not an attempt, so it uses none of `remediation.maxAttempts`; `specode ci`
honors it for the same violations on that commit or a descendant of it (the generated
remediation workflow pushes the state file on top of the commit it ran on).

The opt-in cannot verify that a loop really runs, so three things keep a withheld
FAIL visible: the exit code and the required check are unaffected; the card is
written to the job summary with the warning `REMEDIATION_NOT_STARTED` whenever it is
withheld with no attempt recorded for the checked commit; and when the PR's card
already shows the same commit failing and there is still no attempt for it, the card
is posted as `needs_human` with `REMEDIATION_STALLED`. That last check reads the
existing card, so it only fires on a PR that already has one — a PR that never had a
card and whose loop never runs stays silent on the PR page (the check is red and the
warning is in the job log).

**Tier-0 auto-merge.** `specode init --factory` writes
`.github/workflows/specode-tier0-automerge.yml`. Its gate is the single `automerge`
output of `specode ci`, which is `true` only when all of these hold: the run is for
a pull request and the checked commit is certified against its head SHA; the diff is
non-empty and `tier0`; the verdict is `pass` with zero violations (so `mode: observe`
does not let a violating docs PR through); the pull request changes nothing outside
the specode root (with a `specode.yaml` in a monorepo package, only that package is
verified, while auto-merge would merge the whole pull request); and
`factory.tier0AutoMerge` is `true` in `specode.yaml`. The workflow cannot
tell an auto-merge it armed from one a person enabled by hand, so with this
workflow installed, merge non-tier0 PRs yourself instead of arming auto-merge
on them. Setting `factory.tier0AutoMerge: false` stops new reservations — a
stale one is still disarmed, since the disarm flag is independent of that
config gate.
The workflow runs one at a time per PR (`concurrency`) and arms auto-merge with
`--match-head-commit <checked head SHA>`, so a commit pushed after the gate ran is not
merged on the strength of the earlier check. GitHub keeps an armed auto-merge when
someone with write access pushes, so the same `specode ci` run also clears it
(`SPECODE_AUTOMERGE_DISARM=on` in the generated step): the reservation state is
read through a validated API call and disabled only when it is stale — the PR
head still matches the head the run was started for *and* the reservation
predates the event — so re-running an old run cannot clear a reservation a
newer one armed. The disarm happens once, inside `specode ci` before the diff
is inspected — not as a separate before-checkout step; the required check is
what makes that ordering hold, since the job must finish before any merge can
land — and it runs on every event, whatever the gate's outcome. The result is
the `automerge_disarm` step output (and `autoMergeDisarm` in `ci --json`); a
follow-up step fails this required check unless a same-repository PR reaches
a confirmed state (`disarmed`, `unarmed`, `head_moved`, `fresh`), so a crashed
run or a refused API call can never let a merge land on a stale reservation.

```mermaid
sequenceDiagram
  actor Dev as PR author
  participant CI as specode ci
  participant AM as specode-tier0-automerge
  participant GH as GitHub
  Dev->>GH: push commit A
  CI->>GH: disarm stale reservation (SPECODE_AUTOMERGE_DISARM)
  CI->>GH: verify A → automerge=true (tier0, clean)
  AM->>GH: arm auto-merge --match-head-commit A
  Dev->>GH: push commit B
  CI->>GH: disarm the reservation for A (stale)
  Note over GH: B is never merged on A's check
```

**Prerequisite:** mark both
checks required in branch protection — `specode` (the job of the `specode` workflow,
or `specode/verify` with `ci.commitStatus: true`) *and* `specode-tier0-automerge`
(the generated job's `name:` reports exactly that check name). The `specode`
check is independent of this job and passes on non-tier0 diffs, so a
green `specode` alone would let the merge fire while a stale reservation still
stands; only a required `specode-tier0-automerge` waits for the disarm.
On a fork pull request the `GITHUB_TOKEN` is read-only: the run makes no
auto-merge API call there (the `automerge_disarm` output is `fork`), the
enable step and the disarm confirmation are skipped, so the required
check stays green and never blocks a manual merge. The discriminator is
`head.repo.full_name` against the workflow repository, so a pull request
inside a repository that is itself a fork is still treated as writable. With a
merge queue neither job runs on the queued commit (`merge_group` events are served
by the `specode-merge-queue` workflow): make `specode/verify` the required context
instead — it is posted on pull-request heads and on queue commits alike, with
`ci.commitStatus: true` and `statuses: write` in both workflow files (the next
paragraph describes the setup). `specode/verify` does not wait for the disarm
job either, so on a queue confirm an updated pull request cannot be enqueued —
or merged — before the `specode-tier0-automerge` run for its head has cleared
the reservation. A workflow generated by an older version
does not have this: copy the template from `src/templates/tier0-automerge.yml`. Avoid
`specode init --factory --force` for an upgrade: `--force` also rewrites
`specode.yaml` (with `factory.tier0AutoMerge: true`, whatever it was before), the
other generated files and the lock file.

**Commit status `specode/verify` (opt-in).** With `ci.commitStatus: true` in
`specode.yaml`, `specode ci` also posts the commit status `specode/verify` on the
PR head SHA: `success` only when the exit code is `0` *and* the checked commit is
certified against that head, `failure` otherwise (a link points to the run). Mark it
required in branch protection: a commit pushed after the run has no status yet, so
the merge stays blocked until that commit is verified. Every workflow that runs
`specode ci` needs `statuses: write` (add it to `permissions:` — the generated
workflows do not grant it): the PR workflow and, with a merge queue, the merge-queue
workflow too. Add it to both before you mark the check required. A refused call is the warning `STATUS_FORBIDDEN`, any other failure
`STATUS_POST_FAILED`; neither changes the verdict. `SPECODE_CI_STATUS=off` (or
`SPECODE_CI_COMMENT=off`) skips it, and `ci --json` reports `commitStatus`
(`posted` | `forbidden` | `failed` | `skipped`). A run that stops before a verdict
(git or execution error, exit `2`) posts `error`; when `specode.yaml` itself is
invalid it cannot tell whether it opted in, so the status stays pending — the merge
is blocked either way. With a merge queue, GitHub also requires the context on the
queue commit: `specode ci` handles the `merge_group` event (it certifies
`merge_group.head_sha`, diffs against `merge_group.base_sha` and posts no comment),
and the generated `specode-merge-queue.yml` runs `specode ci --all` with
`GITHUB_TOKEN` in its env. Add `statuses: write` to that workflow's `permissions:`
when `ci.commitStatus` is on (the template does not grant it). A queue run without
`GITHUB_TOKEN` / `GITHUB_REPOSITORY` warns `STATUS_SKIPPED`. Without that setup, do
not mark `specode/verify` required while the merge queue is on.

**Upgrading from `codespec`.** While `codespec.yaml`, `.codespec.lock.json` or
`.codespec/` state still exists in the checkout, `specode ci` posts the legacy
`codespec/verify` status alongside `specode/verify`, so a required check of
either name keeps receiving it. If `codespec/verify` is required in branch
protection, remove that requirement *before* merging the PR that deletes the
legacy files — once they are gone the old context is no longer posted, and a
still-required `codespec/verify` would stay `pending` and block the merge.

**Approved spec changes in the merge queue.** A queue run has no pull request of its
own, but `spec-change-approved` is a label on one pull request. GitHub names each merge
group `gh-readonly-queue/<base>/pr-<n>-<sha>` — pull request `<n>` on top of
`merge_group.base_sha` — so `specode ci` reads the labels of that one pull request
(the workflow needs `pull-requests: read`) and applies the approval to the diff
`base_sha...head_sha`, which is that pull request alone. With several entries queued,
each is judged by its own label: an approved entry never covers an unapproved one.
No label is applied when the diff can hold more than that pull request (`--base` set
to anything but the merge group's base SHA), when the group ref does not match, or
when the labels cannot be read; the change then stays unapproved and the warning
`QUEUE_APPROVAL_UNREAD` says why. A workflow that runs the offline `specode check`
in the queue cannot see labels and rejects every approved lock, config or workflow
change. To upgrade it, edit only `.github/workflows/specode-merge-queue.yml`:

1. add `pull-requests: read` under `permissions:`;
2. replace the specode step (older templates run `npx -y specode@latest check --all`
   without a base) with the step of the current template:

   ```yaml
         - name: specode ci (full tree)
           env:
             GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
             BASE_SHA: ${{ github.event.merge_group.base_sha }}
           run: npx -y specode@latest ci --no-llm --all --base "${BASE_SHA}"
   ```

   `BASE_SHA` must come from `merge_group.base_sha`: an empty `--base` is refused, and
   any other base can include other pull requests, so the approval label is not applied.

Do not re-generate it with `specode init --factory --force`: `--force` also
rewrites `specode.yaml` (turning `factory.tier0AutoMerge` on), the other generated
workflows and the lock file.

**Weekly maintenance.** `specode init --factory` also writes
`.github/workflows/specode-maintenance.yml` (Monday 03:17 UTC, and on demand via
`workflow_dispatch`): `specode gc` sweeps entropy — a failing job is the signal —
and `specode learn --open-issues` then files each new prevention proposal as one
issue labelled `specode-learn`. An issue is found again by the marker on the first
line of its body, open or closed, so a proposal is filed once; one run opens at most
10 and leaves the rest for the next. When more issues carry the label than one
listing reads (5,000), nothing is opened (`LEARN_ISSUES_SCAN_INCOMPLETE`): an
unread older issue could already hold the proposal (keep the label on every issue:
removing it gets the proposal filed again). `--repo` without `--open-issues` is
refused (`LEARN_REPO_WITHOUT_OPEN_ISSUES`). An issue GitHub opens without
the label (it drops labels the token may not set) stops the run with
`LEARN_ISSUE_LABEL_DROPPED`, since the next run could not find it; a failure part-way
says how many issues were already opened. Permissions: `contents: read`,
`issues: write`.

**Auto-remediation workflow.** `specode init --with-remediation` writes
`.github/workflows/specode-remediate.yml` (plus the main workflow). It runs `specode remediate --base <PR base>` on every push to a PR from a branch of
the same repository — never for a fork — and commits the fix together with
`.specode/remediate.json`, so the circuit breaker counts attempts across runs. A
state-only change is pushed too: a new attempt, a halt record (how `ci` learns that
the loop cannot go further) or the reset written once no violation is left, which
restores the attempt budget; an empty state file that was never committed is not
pushed. This also works when `.specode/` is git-ignored. The workflow also runs on
`labeled` / `unlabeled` for `spec-change-approved` and then passes
`--allow-spec-change`, so remediate counts the same violations as `ci`; spec,
config, lock and workflow files stay frozen either way. An existing workflow picks
these changes up by copying the template from `src/templates/remediate.yml`
(`init --with-remediation --force` would also rewrite `specode.yaml` and the lock). The push uses the secret
`SPECODE_PUSH_TOKEN` (a fine-grained token or GitHub App token with
`contents: write` on the repository): a commit pushed with `GITHUB_TOKEN` would not
start the `specode` workflow again. Without that secret nothing is pushed, and
without `SPECODE_LLM_API_KEY` remediate does not run; both cases are job warnings.
Once both secrets exist, set `remediation.auto: true` so a failing card waits for the
loop (Silence Until Ready) — init does not set it, because with it a loop that cannot
run would keep a failing PR's card silent. The workflow's own `GITHUB_TOKEN` only reads, and a commit that would change
`.github/`, `specode.yaml`, `.specode.lock.json`, any file the lock pins or a new
file under `specPaths` is refused before the push.
When `.specode/audit.json` holds an LLM audit for the checked commit, its `warn` /
`error` findings on files the loop may edit are sent with the violations as
advisory context (without a line number once the file differs from that commit);
they never widen what may be edited and never change when the loop stops.

Approve a spec change deliberately with the PR label `spec-change-approved`
(or `--allow-spec-change` locally) — violations become *acknowledged*, still reported.

## Benchmarks

Numbers depend on the machine, so they are measured rather than quoted here:

| Metric | How to measure | Budget |
| --- | --- | --- |
| `specode check` latency (p50 / p95) | `npm run bench` — synthetic repo, 100 changed files / ~10,000 added lines, 40 runs after a warm-up, nearest-rank percentiles | p95 < 200ms |
| `dist/cli.js` bundle size | `npm run build` (prints the size; fails above the budget) | < 640KB |
| `src/domain/` line / branch coverage | `npm run test:coverage` (fails below the threshold) | ≥ 95% |
| Adversarial scenarios detected | `npm run benchmark` (exits non-zero on any miss) | 13/13 |

See [docs/benchmarks.md](./docs/benchmarks.md) for the scenarios and a recorded run.

## Design constraints

- **3 runtime dependencies only:** `zod`, `yaml`, `picomatch`. Everything else is
  Node 22 built-ins (`fetch`, `execFile`, `parseArgs`, `node:crypto`).
- **Pure domain core** (`src/domain/`): no I/O, no `Date.now()`, no `Math.random()` —
  enforced by `tests/arch/boundary.test.ts`.
- **No escape hatches in itself:** `tests/arch/security.test.ts` scans the source for
  `eval(`, `new Function`, `shell: true`, `: any`, `@ts-ignore`, non-`execFile` `exec(`.
- `git` is only ever invoked via `execFile('git', args, { shell: false })`.

See [AGENTS.md](./AGENTS.md) for the full engineering constitution.

## Configuration

`specode.yaml`:

```yaml
version: 1
mode: enforce            # observe | enforce
language: ja             # optional: en | ja (terminal output and Decision Card)
presets: [node-service]  # optional: builtin (node-service | python-lib |
                         # github-action) or a ./preset.yaml file; merged
                         # under this config (arrays union, scalars user-wins)
specPaths:               # files protected by Spec Lock
  - tests/**
  - "**/*.spec.ts"
specSeparation: tier2    # optional: spec + tier2 code in one PR → SPEC_IMPL_COUPLED
riskTiers:               # globs, evaluated tier2 > tier1 > tier0
  tier2: [src/domain/**]
  tier1: [src/**]
  tier0: ["**"]
escapeHatches:
  languages: [typescript, python]   # or `auto`
  rules: [type_bypass, lint_bypass, test_skip]
slop:                              # optional: non-behavioral AI-slop scan on added lines
  languages: auto                  # or [typescript, python]
  rules: []                        # opt-in: debug_leftover, commented_out_code,
                                   #   swallowed_error, duplicate_added_block
decisionCard:
  llm: true
  maxFilesForLlm: 20
remediation:
  maxAttempts: 3         # 1–3: circuit-breaker cap for `specode remediate`
  maxEditsPerRun: 20
  auto: false            # true: a failing Decision Card stays silent until the
                         # loop passes or the breaker stops (see Silence Until Ready)
factory:
  tier0AutoMerge: false  # true: `specode ci` may set the `automerge` output for
                         # a clean tier0 PR (see Tier-0 auto-merge)
ci:
  commitStatus: false    # true: `specode ci` posts the `specode/verify` commit
                         # status (needs `statuses: write`)
mutation:
  testCommand: [npm, test]
  judge: spec            # optional: suite (default, testCommand) | spec
  specCommand: [npx, vitest, run, tests/specs]  # locked spec tests only
```

LLM output and every other untrusted string (file names, test names, violation text)
is escaped before it is rendered into the card, and the card is capped below GitHub's
65,536-character comment limit (lists are truncated before the violations list).

### Spec strength

Spec Lock proves a spec was not edited; it cannot prove the spec is right.
Three optional checks narrow the gap between "the spec passes" and "the logic
is right" by pointing a human at what the spec leaves open:

- **Spec gaps on the Decision Card.** Every mutant that survives
  `specode mutate` is behaviour no test pins down. The card lists each one
  under `### ❓ Spec Gaps` as a question (`total >= 1000` → `>`: *Should the
  boundary value itself be included?*). Advisory: the verdict is unchanged.
  Mutants now also swap arithmetic operators (`+`↔`-`, `*`↔`/`, `%`→`*`).
- **`mutation.judge: spec`.** Mutants are judged by `mutation.specCommand`
  (the locked spec tests only), not by tests the same change just wrote. It
  needs `--base` (else `MUTATION_BASE_REQUIRED`) and a clean working tree
  (else `MUTATION_DIRTY_WORKTREE`; specode's own state files aside), and
  checks `base...HEAD`: an edited, deleted or unlocked spec file, a re-lock or
  an edited `specode.yaml` stops `mutate` with `MUTATION_SPEC_UNLOCKED` before
  anything runs. Land such changes in their own PR first. Recognised runners
  (vitest, jest, pytest — including pathed forms like `.venv/bin/python -m
  pytest` or `/usr/bin/node <path>/jest.js`) are restricted to the locked spec
  files they collect under default discovery; a command is left unchanged
  (and recorded as `specScope: command`, never "locked specs only") when it
  is any other command, when a locked code file cannot be collected, when a
  vitest filter would also match an unlocked same-suffixed test, or when an
  unrecognised flag (e.g. a config file) is present. The card row reads
  `Mutation score (locked specs)` only for the restricted form.
  Arithmetic mutants only fill the `maxMutantsPerPr` budget left after the
  other kinds. Setting `specCommand` without `judge: spec` has no effect,
  and `mutate` warns about it.
- **`specSeparation: tier2`.** A change that edits a spec file and tier2
  implementation together is one `SPEC_IMPL_COUPLED` violation (anchored at the
  first spec file): the two can be fitted to each other, and the lock would pin
  whatever the code already does. Merge the spec first, then the code — or have
  a human review the spec and apply `spec-change-approved`. It follows `mode`
  (observe reports, enforce blocks).

All three keys are optional; without them specode behaves as before.

### Boundaries

```yaml
boundaries:
  - name: domain-is-pure
    from: [src/domain/**]
    forbidImports: [src/adapters/**, node:fs, prisma]   # path globs or package names
```

For TypeScript / JavaScript a path glob is matched against relative imports and
against root-relative bare specifiers (`import x from 'src/adapters/git'`). Besides
`import` and `require(…)`, the loaders `process.getBuiltinModule('…')`,
`module.require('…')`, `require.main.require('…')`, `require?.('…')` and
`createRequire(…)('…')` count as imports. Limitations:

- Aliases (`@/x`, `~/x`, `#x`), tsconfig `paths` and a `baseUrl` other than the
  specode root are not resolved, so a path glob does not see imports written that way.
- A glob that starts with `**/` can also match an npm subpath (`pkg/internal/x`
  matches `**/internal/**`). Anchor path globs at a top-level directory (`src/internal/**`).

### Output language

Terminal output and the Decision Card can be shown in English or Japanese. The language
is `SPECODE_LANG` (`en` | `ja`) when set, else `language: en | ja` in `specode.yaml`,
else the OS locale (`LC_ALL`, then `LC_MESSAGES`, then `LANG`; `ja_JP.*` selects Japanese),
else English. GitHub-hosted runners use `C.UTF-8`, so set `language: ja` in
`specode.yaml` for a Japanese PR card. Machine codes (`ESCAPE_HATCH`, …), paths and
the `--json` output are never translated. Japanese covers `init`, `lock`, `check`,
`card`, `ci`, `--help`, the `check` violations, the config, git and usage errors, and
the deep-path command messages.

### Environment variables

Optional LLM reverse-spec env vars: `SPECODE_LLM_API_KEY`, `SPECODE_LLM_MODEL`,
`SPECODE_LLM_BASE_URL` (OpenAI-compatible or Anthropic). Always degrades to
deterministic output on missing key, HTTP error, timeout (15s), or malformed JSON.

Each reverse-spec item's test reference is checked mechanically, not trusted: a
`testRef` such as `tests/specs/x.spec.ts:18` or `tests/test_x.py::test_name` must name
an existing spec or test file (and a line inside it), or a test added in the PR, to get
`[✅ test found]`. An unresolvable reference gets `[⚠️ test not found]`, an item with
no test gets `[🧪 no test]`, and *Requires Human Review* shows
"Spec changes not backed by a test: N".

`SPECODE_PASS_ENV` — the test command run by `mutate` and `evidence` does not inherit
specode's own secrets (`GITHUB_TOKEN`, `GH_TOKEN`, `ACTIONS_RUNTIME_TOKEN`,
`ACTIONS_ID_TOKEN_REQUEST_TOKEN`, `SPECODE_LLM_API_KEY`) nor any variable named like a
secret: a `_`-separated part `TOKEN`, `SECRET`, `KEY`, `APIKEY`, `PASSWORD`, `PASSWD`,
`PASSPHRASE`, `CREDENTIAL(S)`, `AUTH` or `PAT` (`NPM_TOKEN`, `AWS_SECRET_ACCESS_KEY`,
`DB_PASSWORD`, `NPM_CONFIG__AUTH`, …), or a name ending in `TOKEN`, `SECRET`,
`PASSWORD`, `PASSWD`, `APIKEY`, `ACCESSKEY` or `PRIVATEKEY`. The env-injected
git config family — `GIT_CONFIG_COUNT`, `GIT_CONFIG_PARAMETERS`,
`GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>` — is withheld too: a config name
can embed a credentialed URL and a value can carry the `http.*.extraheader`
token. Every other variable is passed on. Name the ones a suite needs,
comma-separated: `SPECODE_PASS_ENV=GITHUB_TOKEN,NPM_TOKEN`. To re-allow
env-injected git config, list the count and every pair it numbers —
a positive `GIT_CONFIG_COUNT` without the
`GIT_CONFIG_KEY_<n>` / `GIT_CONFIG_VALUE_<n>` pairs it numbers makes git look
for keys it never gets and die with `missing config key` (exit 128), so pass
`SPECODE_PASS_ENV=GIT_CONFIG_COUNT,GIT_CONFIG_KEY_0,GIT_CONFIG_VALUE_0`
(or `GIT_CONFIG_PARAMETERS` alone).
The test command runs in its own process group; when specode is interrupted
(SIGINT/SIGTERM/SIGHUP) or exits, every group it is still running is killed.

LLM calls are bounded by the optional `llm` section of `specode.yaml`
(`maxInputTokensPerCall`, `maxOutputTokensPerCall`, `maxFilesPerCall`, …). The diff
is truncated to fit `llm.maxInputTokensPerCall`. `remediate` and `audit` send whole
files — those the violations cite first — as many as fit `llm.maxInputTokensPerCall`
and `llm.maxFilesPerCall`; a file that does not fit is left out and cannot be edited
in that call, and when not even one fits the call is refused (`input_cap_exceeded`).
A file longer than 20,000 characters is sent cut off with a `[truncated]` marker, and
`audit` keeps an LLM finding only when it cites a line inside the part that was sent.
A reply cut off at `llm.maxOutputTokensPerCall` is reported as `output_truncated`
and counts as a remediation attempt; raise that limit to let the reply finish.

## Disabling / uninstalling

`specode` leaves no runtime footprint — it is a CLI plus generated files.
To pause enforcement without uninstalling, set `mode: observe` in
`specode.yaml` (violations are still reported and exit 0, except governance edits). To remove
entirely, delete `specode.yaml`, `.specode.lock.json`, `.specode/` and
the generated `.github/workflows/specode*.yml` / `.agents/skills/` files.

## License

MIT — see [LICENSE](./LICENSE).
