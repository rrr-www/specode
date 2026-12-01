# 4. Using GitHub Actions

[Back to the index](./README.md) | Previous: [3. Usage guide](./guide.md) | Next: [5. Deep Path](./deep-path.md)

Run specode automatically on every PR and post the result as a **Decision Card** comment.
GitHub Actions is GitHub's built-in automation.

```mermaid
flowchart LR
  push["PR opened / updated"] --> gha["GitHub Actions starts"]
  gha --> ci["specode ci"]
  ci --> check["Checks"]
  check --> card["Decision Card built"]
  card --> comment["Comment on the PR<br/>(always just one)"]
  check --> status["Check result<br/>(green / red)"]
```

## Basic setup (3 steps)

### Step 1: Create the workflow file

Add `--with-ci` when you first init.

```bash
specode init --greenfield --with-ci    # existing project: --brownfield --with-ci
```

`.github/workflows/specode.yml` is created alongside `specode.yaml` and friends.

If you already ran `specode init`, running it again stops with `CONFIG_EXISTS` (it never
overwrites a config silently). In that case, save the example under
[Writing the workflow yourself](#writing-the-workflow-yourself) as `.github/workflows/specode.yml`.
Passing `--force` also rewrites your config and lock, so it is not recommended.

### Step 2: Commit and push

```bash
git add .github/workflows/specode.yml
git commit -m "ci: add specode workflow"
git push
```

### Step 3: Open a PR and confirm

Opening a PR runs the "specode" check; when it finishes, a Decision Card is commented on the PR.

> Adding a workflow file is a governance change. This very PR will be reported as a violation —
> review it, then apply the `spec-change-approved` label.

## Writing the workflow yourself

If you write it instead of using the generated file, keep these three points:

| Item | Setting | Why |
| --- | --- | --- |
| History | `fetch-depth: 0` on `actions/checkout` | The base commit to diff against must be present |
| Permissions | `contents: read`, `issues: write`, `pull-requests: write` | To read labels and post the card |
| Triggers | `pull_request` types `opened`, `synchronize`, `reopened`, `labeled`, `unlabeled` | To re-judge when labels change |

Minimal example:

```yaml
name: specode
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]
permissions:
  contents: read
  issues: write
  pull-requests: write
jobs:
  specode:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: specode ci
        id: specode
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: npx -y specode@latest ci
```

## Card language

GitHub Actions runners are English-configured, so the Decision Card is posted in English by
default. Add one line to `specode.yaml` to switch it:

```yaml
language: ja
```

A `specode.yaml` change is a governance change — that PR needs the `spec-change-approved` label.

## Adding AI explanations (optional)

With an API key configured, the Decision Card gains an AI-written description of the code
changes. The card is produced fine without it.

1. In the GitHub repository, open **Settings → Secrets and variables → Actions**.
2. Add `SPECODE_LLM_API_KEY` under **Secrets**.
3. Optionally add `SPECODE_LLM_MODEL` (model name) and `SPECODE_LLM_BASE_URL` (API URL) under **Variables**.

OpenAI-compatible and Anthropic APIs are supported. On any error or timeout (15s), the card
falls back to the no-AI version automatically — CI never stalls. Usage caps are set under
[llm in the configuration reference](./configuration.md).

For each spec change the AI lists, specode mechanically verifies that a matching test actually
exists. When the test it cites (`tests/specs/x.spec.ts:18` or `tests/test_x.py::test_name`
format) really exists as a spec/test file and the line number is in range, it gets a
`[✅ test found]` badge. Otherwise `[⚠️ test not found]`; when no test is cited at all,
`[🧪 no test]` — and "Requires Human Review" reports "spec changes not backed by a test: N".

## When the Decision Card notifies

There is always exactly one card on the PR. GitHub notifies on **new comments** but not on
**edits** — specode uses that to notify only when it truly matters.

| State | When | Comment handling |
| --- | --- | --- |
| `ready` | Checks passed | On a state change, the old card is deleted and a new one posted (notifies) |
| `needs_human` | Failing, no longer auto-fixable | Same as above |
| `in_progress` | Failing, auto-remediation still working | The existing card is only edited (no notification) |

While the state stays the same, the card is merely edited — no notification arrives.

```mermaid
stateDiagram-v2
  [*] --> in_progress: failing, remediation working
  [*] --> needs_human: failing, not auto-fixable
  [*] --> ready: passing
  in_progress --> in_progress: edit only (no notification)
  in_progress --> ready: repost (notifies)
  in_progress --> needs_human: repost (notifies)
  needs_human --> ready: repost (notifies)
  ready --> needs_human: repost (notifies)
  ready --> ready: edit only (no notification)
  needs_human --> needs_human: edit only (no notification)
  ready --> in_progress: edit only (no notification)
  needs_human --> in_progress: edit only (no notification)
```

Without auto-remediation ([5. Deep Path](./deep-path.md)), every failure is reported as `needs_human`.

### When commenting is impossible

PRs from forks may lack permission to comment. The pass/fail result is unchanged; the card
appears on the Actions run page (job summary) instead.

## Using the result in later steps

`specode ci` emits step outputs you can reference as `steps.specode.outputs.<name>`:

| Name | Content |
| --- | --- |
| `ok` | `true` when passing |
| `tier` | Risk tier (`tier0` / `tier1` / `tier2`) |
| `verdict` | `pass` / `observe` / `stale` / `fail` / `stuck` |
| `violations` | Violation count (acknowledged included) |
| `automerge` | `true` when the tier0 auto-merge conditions hold |

Example: request extra review when `tier2` files changed.

```yaml
      - name: request extra review
        if: steps.specode.outputs.tier == 'tier2'
        run: echo "critical files changed"
```

## Going further (optional)

Set these up once you are comfortable operating specode.

### Making it a required merge gate

Adding this to `specode.yaml` posts a `specode/verify` status on the commit:

```yaml
ci:
  commitStatus: true
```

Add `statuses: write` to the workflow's `permissions:` (the generated workflow does not include
it). Then make `specode/verify` required in branch protection and unverified commits cannot merge.

> **Migrating from `codespec`.** While `codespec.yaml`, `.codespec.lock.json`, or `.codespec/`
> remain in the checkout, `specode ci` also posts the legacy `codespec/verify` status, so a
> required check under either name receives a result. If branch protection still requires
> `codespec/verify`, first remove that requirement, then merge the PR deleting the old files.
> Once they are gone, the legacy context is no longer posted — leaving it required would hang
> merges on `pending`.

### Installing the automation set (factory)

```bash
specode init --greenfield --factory
```

Adds three workflows. Like `--with-ci`, it is an option for the first `init`. On a repo that
already has specode, copy the `.yml` files from [src/templates/](../../src/templates).

| File | Role |
| --- | --- |
| `specode-merge-queue.yml` | Checks commits in the merge queue when one is used |
| `specode-tier0-automerge.yml` | Auto-merges clean `tier0` PRs (docs-only changes, etc.) |
| `specode-maintenance.yml` | Every Monday, runs config housekeeping (`gc`) and prevention mining (`learn`) |

`--factory` writes `factory.tier0AutoMerge: true` to `specode.yaml`. Auto-merge is only
reserved when every change is `tier0` and violations are zero. Because a reservation made by
this workflow is indistinguishable from a manual one, merge non-tier0 PRs by hand without
reserving auto-merge. Setting `factory.tier0AutoMerge: false` only stops new reservations —
disarming old ones continues.

```mermaid
sequenceDiagram
  actor Dev as PR author
  participant CI as specode ci
  participant AM as specode-tier0-automerge
  participant GH as GitHub
  Dev->>GH: Push commit A
  CI->>GH: Disarm stale reservations
  CI->>GH: Check A → tier0, zero violations
  AM->>GH: Reserve auto-merge for SHA A only
  Dev->>GH: Push commit B
  CI->>GH: Disarm A's reservation (now stale)
  Note over GH: B is not merged by A's check
```

A push by someone with write access does not clear a reserved auto-merge on GitHub, so the same
`specode ci` run disarms it (via `SPECODE_AUTOMERGE_DISARM=on` in the generated step). The
reservation is read through validated API calls and only disarmed when the PR head matches the
run's target and the reservation predates the event ("stale"). Re-running an old execution
cannot erase a newer reservation. Disarming happens once, inside `specode ci`, before the diff
is checked (not as a separate pre-checkout step — required checks make the merge wait for the
job, which is what this ordering relies on). It runs on every event regardless of the gate
outcome, and the result goes to the `automerge_disarm` step output (`autoMergeDisarm` in
`ci --json`). A later step inspects that output and fails the required check unless a same-repo
PR reached a settled state (`disarmed`, `unarmed`, `head_moved`, `fresh`) — so a crash or an
API refusal/failure can never leave a stale reservation in place for the merge.

> Prerequisite: in branch protection, require both `specode` (the `specode` workflow job, or
> `specode/verify` when `ci.commitStatus: true`) and `specode-tier0-automerge` (the generated
> job's `name:` reports that check name verbatim). The `specode` check is independent of this
> job and succeeds on non-tier0 changes too, so requiring only `specode` lets a merge happen
> before this job finishes, with a stale reservation still armed. On fork PRs `GITHUB_TOKEN` is
> read-only: no auto-merge API calls are made (`automerge_disarm` = `fork`), the reservation
> step and the disarm check are skipped, so required checks do not fail and manual merges are
> unaffected. The fork test compares `head.repo.full_name` with the workflow repository, so on
> a repository that is itself a fork, PRs between its branches are still disarmed. When using
> the merge queue, neither job runs there (the `merge_group` event is handled by
> `specode-merge-queue`); require the `specode/verify` commit status instead — enable
> `ci.commitStatus: true` and grant both workflows `statuses: write`. `specode/verify` also
> does not wait for the disarm job, so when using the queue, confirm an updated PR cannot enter
> the queue or merge before disarming.

> When updating an existing workflow, do not use `init --factory --force` —
> `--force` also rewrites `specode.yaml` and the lock file.

### Cleaning up stale bot comments

```bash
specode resolve-threads --repo owner/repo --pr 123
```

Auto-resolves bot review threads that went stale because the code moved on. Designed for CI;
the token is read from `GITHUB_TOKEN`.

## Related environment variables

| Variable | Use |
| --- | --- |
| `GITHUB_TOKEN` | Token for the GitHub API (provided automatically in Actions) |
| `SPECODE_CI_COMMENT=off` | Only judge pass/fail; never comment |
| `SPECODE_CI_STATUS=off` | Skip posting `specode/verify` only |
| `SPECODE_BOT_LOGIN` | Account name when posting with a different token (default `github-actions[bot]`) |
| `SPECODE_FORGE=none` | Send nothing to the forge — for temporarily overriding a `forge` setting without changing it (see [forge in the configuration reference](./configuration.md)) |

Finer behavior (warning codes on API errors, approval handling in the merge queue, etc.) is in
the English [README](../../README.en.md#github-action).

## Using CI other than GitHub

`specode ci`'s comments and commit statuses use only the GitHub API. On other CI (GitLab,
Bitbucket, Jenkins, …) set `forge: none` in `specode.yaml` or run with `SPECODE_FORGE=none`.

```yaml
# GitLab CI example
specode:
  script: specode ci --base "origin/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
  variables:
    SPECODE_FORGE: none
```

The same checks run unchanged and the Decision Card goes to stdout (the job log). The verdict
returns through the exit code as always, so making the job required turns it into a gate.
