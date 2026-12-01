# 5. Deep Path (heavy verification)

[Back to the index](./README.md) | Previous: [4. Using GitHub Actions](./github-actions.md) | Next: [6. Configuration reference](./configuration.md)

`specode check` only runs the light checks that finish in under 0.2s (Fast Path).
The heavier verifications and AI-powered features live in separate commands (Deep Path).
Every one of them is **opt-in** — specode works fine without any.

```mermaid
flowchart LR
  subgraph fast["Fast Path (every run, finishes fast)"]
    c1["check"]
  end
  subgraph deep["Deep Path (only when needed)"]
    d1["evidence<br/>recorded test runs"]
    d2["mutate<br/>test strength"]
    d3["audit<br/>second-AI review"]
    d4["remediate<br/>AI auto-fix"]
  end
  d1 -->|evidence.json| c1
  d2 -->|mutation.json| card["Decision Card"]
  d3 -->|audit.json| card
  d4 -->|remediate.json| card
  c1 --> card
```

Deep Path commands save their results into the `.specode/` folder; the Decision Card reads and displays them.

> Messages from these commands also follow the display-language setting.
> The output samples below show the English output.

| Command | What it tells you | AI | Best when |
| --- | --- | --- | --- |
| [evidence](#evidence-recording-proof-tests-ran) | Tests really ran and passed | No | You want "tests passed" proven |
| [mutate](#mutate-measuring-test-strength) | Tests can actually catch bugs | No | You want stronger tests on critical logic |
| [audit](#audit-second-ai-review) | Problems a different AI sees | Optional | Fewer review blind spots |
| [remediate](#remediate-letting-ai-fix-violations) | AI fixes violations | Required | Automate simple violation fixes |
| [learn](#learn-mining-past-failures) | Patterns in past reverts/hotfixes | No | Stop repeating the same failures |
| [describe](#describe-spec-drafts-and-overview-from-code) | What the code does, the spec big-picture | Optional | Understand the current state before proposing changes |
| [impact](#impact-mapping-a-changes-blast-radius) | How far a change reaches (import graph) | No | Know the blast radius of a big change first |
| [gc](#gc-config-housekeeping) | Stale config and lock entries | No | Periodic maintenance |

## evidence: recording proof tests ran

Records "tests ran and passed", together with which commit they ran on.
Prevents an AI claiming "the tests pass" without ever running them.

```bash
specode evidence --kind tests -- npm test   # run npm test and record it
specode evidence                            # list the records
```

`--kind` is a name you choose for the record; everything after `--` is the command to run.

```text
✓ evidence 'tests' @ 2c10c563 — exit 0, 17ms
```

### Making records required

Writing this in `specode.yaml` makes `check` verify that records exist:

```yaml
evidence:
  required: [tests]
  commands:
    tests: [npm, test]   # optional: pin the command a record must use
```

| Situation | Violation reported |
| --- | --- |
| No record | `EVIDENCE_MISSING` |
| Record from an older commit | `EVIDENCE_STALE` |
| Recorded command differs from `commands` | `EVIDENCE_COMMAND_MISMATCH` |
| The recorded test run failed | `EVIDENCE_FAILED` |

### Notes

- **Commit first, then record.** Uncommitted changes or files git does not track are refused
  with `EVIDENCE_DIRTY_WORKTREE` — the record must name exactly the code that ran.
- If your tests write coverage or report files, `.gitignore` them; otherwise the next record is refused.
- For safety, secrets such as `GITHUB_TOKEN` and `SPECODE_LLM_API_KEY` are never passed to the
  test command. Neither are variables whose `_`-separated parts equal `TOKEN`, `SECRET`, `KEY`,
  `PASSWORD`, etc. (like `NPM_TOKEN` or `AWS_SECRET_ACCESS_KEY`), or names ending in `TOKEN`,
  `SECRET`, `PASSWORD`, and so on. A name merely containing `TOKEN` as part of a word — like
  `TOKENIZER_MODE` — is passed through unchanged.
  `GIT_CONFIG_COUNT`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_KEY_<n>`, and `GIT_CONFIG_VALUE_<n>`
  — which inject config into git — are also not passed, since config names or values can carry
  tokens. To pass variables your tests need, name them, e.g.
  `SPECODE_PASS_ENV=GITHUB_TOKEN,NPM_TOKEN`. To pass git config injection, list
  `GIT_CONFIG_COUNT` plus that many `GIT_CONFIG_KEY_<n>`/`GIT_CONFIG_VALUE_<n>` pairs (e.g.
  `SPECODE_PASS_ENV=GIT_CONFIG_COUNT,GIT_CONFIG_KEY_0,GIT_CONFIG_VALUE_0`). A positive
  `GIT_CONFIG_COUNT` without matching keys/values makes git fail with `missing config key`
  (exit 128). `GIT_CONFIG_PARAMETERS` can be listed alone.

## mutate: measuring test strength

**Mutation testing** plants small bugs in the code (say, `>` → `>=`) and checks whether the
tests notice. If they don't, the tests are weak.

specode only targets the `tier2` (highest-risk) source files touched by this change, so it
finishes quickly. Test files and spec files are never mutated.

First write the test command in `specode.yaml` — without it nothing runs.

```yaml
mutation:
  testCommand: [npx, vitest, run]   # command that runs the tests
  minScore: 0.8                     # pass when ≥80% of bugs are caught
```

```bash
specode mutate --base main --dry-run   # just count how many would run
specode mutate --base main             # run it
```

```text
◦ dry-run — 0 mutants would run (configure mutation.testCommand to execute)
```

(That is the output when `testCommand` is not configured.) Results are saved to
`.specode/mutation.json` and shown as "Mutation score" on the Decision Card. The number of
mutants tried and time limits are tunable under
[mutation in the configuration reference](./configuration.md).

### Missed bugs surface as "spec holes"

A bug the tests missed signals behavior the spec does not pin down yet. The Decision Card's
"❓ Spec Holes" section lists them as questions for a human to answer:

```text
- `src/discount.ts:42` `>=` → `>` — should the boundary value itself (both sides equal) be included?
```

Once answered, pin that behavior down in a spec test. If either answer is acceptable, leaving
it is fine. This section is advisory and never changes the card's verdict.

### Judging with locked spec tests only

By default, `testCommand` decides whether a bug is noticed — meaning even a test the AI just
wrote in the same change counts. With `judge: spec`, only human-approved, locked spec tests
decide.

```yaml
mutation:
  judge: spec
  specCommand: [npx, vitest, run, tests/specs]   # command that runs spec tests only
```

Conditions for this judging mode:

- `--base` is required — missing it stops with `MUTATION_BASE_REQUIRED`.
- Run with no uncommitted changes — otherwise it stops with `MUTATION_DIRTY_WORKTREE`.
- If the diff from base includes spec file edits/deletions, unlocked specs, a regenerated lock,
  or a `specode.yaml` change, it stops with `MUTATION_SPEC_UNLOCKED`. Land spec changes in a
  separate PR first.
- When `specCommand` is vitest, jest, or pytest, the run is rewritten to target locked spec
  files only — unlocked tests (e.g. a `*.test.ts` added in the same PR) do not run. The command
  runs as given, but the report's `specScope` becomes `command` and the run is not recorded as
  "judged by locked specs only", in these cases: other commands; locked files containing code
  the runner cannot collect under standard settings (e.g. `.ts` files whose names don't look
  like tests); a vitest filter that would also match an unlocked test with the same path
  suffix; or flags that prevent determining the targets (e.g. specifying a config file).

On the Decision Card this row reads "Mutation score (locked spec only)" — only when the targets
could be narrowed.

## audit: second-AI review

Has a model other than the one that wrote the code review the change — the idea being that an
AI rarely spots its own mistakes.

```bash
export SPECODE_LLM_API_KEY=...   # optional
specode audit --base main
```

```text
◦ audit (deterministic) — 2 findings → .specode/audit.json
```

Without an API key, only the mechanical (non-AI) inspection runs — that is what `deterministic`
means. Findings are advisory; pass/fail is unchanged.

## remediate: letting AI fix violations

Let AI fix the violations `check` found. After each fix it re-checks; violations still
present → try again.

```bash
export SPECODE_LLM_API_KEY=...   # required
specode remediate --base main
```

Safety rails so AI never gets too much rope:

- **At most 3 attempts.** The same violation twice in a row → stop and hand over to a human.
- **Specs never change.** A fix touching test files, `specode.yaml`, the lock file, or workflows
  is always rejected — "pass by rewriting tests" is impossible.
- **No partial application.** The fix applies to all files at once, or to none.
- **No pointless AI calls.** When every remaining violation sits somewhere that must not be
  edited (like a spec file), it stops as `STUCK` without calling AI.

```mermaid
flowchart TD
  start["specode remediate"] --> check{"Any violations?"}
  check -->|No| done["Done"]
  check -->|Yes| edit{"Violations in<br/>editable files?"}
  edit -->|No| stuck["Stop as STUCK<br/>(AI not called)"]
  edit -->|Yes| cap{"3 attempts /<br/>same violation twice?"}
  cap -->|Yes| human["Stop — hand to a human"]
  cap -->|No| llm["Ask AI for a fix"]
  llm --> guard{"Tried to edit specs<br/>or config?"}
  guard -->|Yes| reject["Reject the fix"]
  guard -->|No| apply["Apply to all files at once"]
  apply --> check
  reject --> check
```

Without an API key it changes nothing and explains (consuming no attempts):

```text
⚠ remediate — open (0 attempts, 0 edits applied)
  LLM: not called (missing_api_key) — no attempt consumed. Fix: set SPECODE_LLM_API_KEY and re-run `specode remediate`.
```

Attempts are recorded in `.specode/remediate.json`.

### Running auto-remediation in CI

Adding `--with-remediation` at first init creates
`.github/workflows/specode-remediate.yml`, a workflow that remediates on each PR (on an
already-adopted repo, copy from [src/templates/remediate.yml](../../src/templates/remediate.yml)).

```bash
specode init --greenfield --with-remediation
```

Register two secrets under the repository's **Settings → Secrets and variables → Actions**:

| Secret | Use |
| --- | --- |
| `SPECODE_LLM_API_KEY` | The AI API key |
| `SPECODE_PUSH_TOKEN` | Token to push fixes to the PR (needs `contents: write` on the repo) |

Commits pushed with `GITHUB_TOKEN` trigger no other workflows, so a separate token is needed
to re-run the specode check after a fix. Does not work on fork PRs.

With both registered, set `remediation.auto: true` in `specode.yaml`. The Decision Card then
stays silent while remediation works, notifying only when it reaches "fixed" or "needs a human".

## learn: mining past failures

Searches git history for revert and hotfix commits and drafts proposals to prevent repeats.

```bash
specode learn                  # save proposals to .specode/learn.json
specode learn --open-issues    # file new proposals as GitHub issues (needs GITHUB_TOKEN)
```

```text
◦ learn — 4 commits scanned, 0 incidents, 0 proposals → .specode/learn.json
```

## describe: spec drafts and overview from code

Given a target, produces a document explaining what the code does (Description section) plus
candidates that look ready to pin down as specs (Spec draft section, with `file:line` citations).
With no target, prints an overview of the whole repository.

```bash
specode describe                  # overview: directory tree + spec coverage + riskTier
specode describe .                # every file in detail (not the overview)
specode describe src/domain       # that directory in detail
specode describe src/price.ts     # a single file
specode describe --no-llm src/**  # deterministic skeleton only, no LLM
```

```text
# specode describe

## Overview

- `.` — 210 files · 199 spec · tier2
  - `docs` — 10 files · 0 spec · tier0
  - `src` — 170 files · 0 spec · tier1
    - `src/domain` — 120 files · 0 spec · tier2
```

- Overview mode never reads file contents — it tallies directories and file names only, so it
  stays fast on big repositories.
- The LLM is optional: with an API key it adds one-line summaries per directory; without one
  the same tree prints.
- The output is for review only. For a usable Spec draft, read it, write it as a spec test,
  and lock it with `specode lock` (the emitted document itself is not lockable).

## impact: mapping a change's blast radius

Traces which files import a changed file and reports how far the change ripples. It builds a
repo-wide import graph with the same resolution rules as `check` (extensionless, `.js` → `.ts`,
index / `__init__` files, Python relative imports and submodule imports like
`from pkg import mod`), then reports direct importers plus everything reachable transitively.
npm packages and `node:` builtins are not traced.

```bash
specode impact                  # what uncommitted changes affect
specode impact src/domain/x.ts  # who breaks if this file changes
specode impact --base main      # the whole PR's blast radius
```

```mermaid
flowchart LR
  edit["src/domain/price.ts<br/>(changed file)"]
  edit -->|"imported by"| use1["src/adapters/billing.ts"]
  use1 -->|"imported by"| use2["src/api/checkout.ts"]
  use2 -->|"imported by"| use3["src/cli/bill.ts"]
```

Advisory only — pass/fail is unchanged (a successfully produced report always exits 0).

## gc: config housekeeping

Finds "config garbage" that accumulates over time: globs that no longer match anything, lock
entries for files that no longer exist, and so on.

```bash
specode gc
```

```text
✓ gc — no entropy found
```

In `enforce` mode, findings exit `1` (`observe` exits `0`), so running it periodically in CI
makes drift easy to notice (the [factory workflows](./github-actions.md) can run it weekly).
