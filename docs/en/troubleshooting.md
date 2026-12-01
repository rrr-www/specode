# 7. Troubleshooting

[Back to the index](./README.md) | Previous: [6. Configuration reference](./configuration.md) | Next: [8. Using alongside other tools](./integrations.md)

How to fix errors, plus frequently asked questions.

## Where to look first

Every specode error carries three parts. **Follow the `Fix` first** — that usually resolves it.

| Part | Meaning |
| --- | --- |
| Leading code (e.g. `REF_NOT_FOUND`) | What happened — searchable in the tables below |
| `Why` (`理由` in Japanese) | Why it is a problem |
| `Fix` (`直し方` in Japanese) | How to fix it |

The exit code also tells you the situation:

| Exit code | Meaning | What to do |
| --- | --- | --- |
| `0` | Passed | Nothing |
| `1` | Violations found | Fix the violations |
| `2` | specode could not run (usage, config, git problems) | Follow the error's `Fix` |

```mermaid
flowchart TD
  run["Run specode"] --> code{"Exit code?"}
  code -->|0| ok["Passed — carry on"]
  code -->|1| vio{"Which violation?"}
  code -->|2| env["Usage / config / git problem<br/>see 'Cannot run'"]
  vio -->|"SPEC_LOCK_VIOLATION"| lock["A spec file changed<br/>if intended: lock --reason<br/>+ approval in the PR"]
  vio -->|"ESCAPE_HATCH etc."| hatch["Escape hatch in added code<br/>fix the flagged line"]
  vio -->|"SHA_MISMATCH"| sha["Not the certified commit<br/>re-run ci on the latest changes"]
  vio -->|"Other"| table["Find the code in the tables below"]
```

## Fixes by error code

### Cannot run (exit code 2)

| Code | Common cause | Fix |
| --- | --- | --- |
| `CONFIG_NOT_FOUND` | No `specode.yaml` | Run `specode init` at the repository root; point to another location with `--config <path>` |
| `CONFIG_INVALID` | Config typo, out-of-range value | Fix the named key ([configuration reference](./configuration.md)) |
| `CONFIG_EXISTS` | `init` ran where `specode.yaml` already exists | Edit the config directly; only rebuild with `--force` |
| `REF_NOT_FOUND` | The `--base` branch does not exist | Check names with `git branch -a`; `origin/main` often works |
| `COMMAND_MISSING` | Bare `specode` | Add a command like `specode check`; list them with `specode --help` |
| `UNEXPECTED_ARGUMENT` | Extra arguments | Check options with `specode <command> --help` |

### Violations found (exit code 1)

| Code | Meaning | Fix |
| --- | --- | --- |
| `ESCAPE_HATCH` | An added line contains an escape hatch (`any`, `@ts-ignore`, `.skip(`, …) | Fix without the hatch — use a precise type, re-enable the test, etc. |
| `SPEC_LOCK_VIOLATION` (spec file) | A locked spec file changed/was deleted, or the test count dropped | If accidental, restore it. If intended: `specode lock --reason "why"`, then get approval in the PR |
| `SPEC_LOCK_VIOLATION` (governance file) | `specode.yaml`, the lock file, workflows, etc. changed | A human reviews and applies the `spec-change-approved` label to the PR |
| `BOUNDARY_VIOLATION` | A forbidden import was added | Rethink the dependency direction ([boundaries](./configuration.md)) |
| `SHA_MISMATCH` | The checked commit is not the PR's latest | Re-run on the newest commit |
| `EVIDENCE_MISSING` | A required run record is absent | Run `specode evidence --kind <name> -- <command>` |
| `EVIDENCE_STALE` | The record belongs to an older commit | Record again on the latest commit |
| `EVIDENCE_FAILED` | The recorded test run failed | Fix the tests, then record again |

### When evidence cannot be recorded

| Code | Meaning | Fix |
| --- | --- | --- |
| `EVIDENCE_DIRTY_WORKTREE` | Uncommitted changes or untracked files exist | Commit the changes; `.gitignore` files your tests produce |
| `EVIDENCE_TREE_CHANGED` | A tracked file changed while tests ran | Stop the tests from rewriting repository files |
| `EVIDENCE_COMMAND_MISMATCH` | Recording with a command other than `evidence.commands` | Record with the pinned command |

### Warnings in GitHub Actions

These warnings never change pass/fail. The card appears on the Actions run page (job summary).

| Code | Meaning | Fix |
| --- | --- | --- |
| `COMMENT_FORBIDDEN` | No permission to comment on the PR (e.g. fork PRs) | Check `issues: write` and `pull-requests: write` in workflow `permissions`; fork PRs cannot be commented on by design |
| `COMMENT_RATE_LIMITED` | Hit the GitHub API rate limit | Wait and re-run |
| `STATUS_FORBIDDEN` | No permission to post `specode/verify` | Add `statuses: write` to `permissions` |

For codes not listed here, read the `Why` and `Fix` shown — or search the English [README](../../README.en.md).

## Recovering from an interrupted run

specode is deterministic, so interrupting a run (Ctrl+C, CI timeout) is safe: **re-run the same command**. State files under `.specode/` keep whatever was last written and are overwritten correctly on the next run.

| State | Recovery |
| --- | --- |
| `check` / `card` interrupted | Re-run (they keep no state) |
| `remediate` attempt records left behind | `.specode/remediate.json` tracks the fix-loop attempts; delete it only to reset the attempt budget |
| Stale `.specode/*.json` warnings | `specode gc` lists what can be deleted and what should be re-run |
| Evidence record is stale | Record again on the latest commit: `specode evidence -- <command>` |

If a state file is corrupted and unreadable, specode stops with an error instead of deleting it — remove the file or fix the JSON yourself, then re-run.

## Frequently asked questions

### Q. Output stays in English

Your OS locale may be English. Either of these switches it:

- Just your terminal: `export SPECODE_LANG=ja`
- The whole team and PR comments: write `language: ja` in `specode.yaml`

See [language in the configuration reference](./configuration.md).

### Q. Some messages stay in English

Localized output covers `init`, `lock`, `check`, `card`, `ci`, help, violations `check`
reports, and config/git/usage errors. Messages from `mutate`, `evidence`, `audit`,
`remediate`, `learn`, and `gc` are localized too. Violation codes (`ESCAPE_HATCH`, …) and
`--json` output are for machines — they never localize.

### Q. It passed, but the `any` I just wrote was not flagged

Did you run `specode check` (without `--base`) **after committing**?
Without `--base`, only **uncommitted changes** are inspected. Use `specode check --base main`
for committed work.

### Q. Will it flag the many `any`s already in the codebase?

No. Escape-hatch detection covers **only lines added in this change**. Existing code can stay
as is.

### Q. Does it detect `any` inside strings or comments?

No — a string like `"do not use : any"` and ordinary comments are distinguished. Comments that
actually take effect (`@ts-ignore`, `eslint-disable`) are detected.

### Q. I added a new test file but nothing was said

New files are not in the lock, so they are not protected yet. Run `specode lock` to add them.

### Q. `REF_NOT_FOUND` in CI

Usually `actions/checkout`'s `fetch-depth` is too small and the comparison commit is missing.
Set `fetch-depth: 0` (see [Using GitHub Actions](./github-actions.md)).

### Q. Does it work without an AI API key?

Yes. AI is used only for the Decision Card's description, `audit`, and `remediate`. `check`
uses neither AI nor network. Missing keys, errors, and timeouts all fall back automatically
to non-AI output.

### Q. Worried about AI costs

`llm.maxCostUsdPerRun` in `specode.yaml` caps one run (default: 1 USD). `0` disables AI
entirely ([configuration reference](./configuration.md)).

### Q. Can't the AI just rewrite tests and slip through?

No. Changing spec files or the lock is always a violation requiring human approval
(`spec-change-approved`). Auto-remediation (`remediate`) always rejects fixes touching spec
files, config, the lock, or workflows.

### Q. No Decision Card notification arrived

While remediation is working (`in_progress`) or the state is unchanged, the card is merely
edited — GitHub does not notify on edits. Notifications only fire when the state becomes
"ready" or "needs a human" ([notification timing](./github-actions.md)).

### Q. I want to pause it temporarily

Set `mode` to `observe` in `specode.yaml` — violations are still reported but nothing blocks.
Note that `specode.yaml` changes themselves need PR approval.

### Q. How do I remove it?

See [Pausing and uninstalling](./guide.md) in the usage guide — deleting specode's files
removes it entirely.
