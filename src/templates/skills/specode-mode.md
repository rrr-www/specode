---
name: specode-mode
description: Route a task to the right playbook (frame → spec → lock → impl → check, plus deep-path verification). Use at the start of any non-trivial task in a specode-managed repo.
---

# specode-mode

Pick the playbook that fits the task, then follow it. The playbooks lean on
deterministic harness commands so verification is real, not vibes.

## Playbooks

| Task kind | Playbook |
| --- | --- |
| New or changed behavior | specode-frame → specode-spec → `specode lock --reason "<why>"` → specode-impl → `specode check` |
| Bug fix | Reproduce first: `specode evidence --kind repro -- <cmd>`, then the behavior playbook above |
| Spec change review | `specode check --base <base>`; a weakened spec is a violation, not a style note |
| Spec strength | `specode mutate` — surviving mutants are spec gaps to answer |
| Independent second opinion | specode-audit → `specode audit` — reviews the diff; findings outside it are dropped |
| Runtime proof | `specode evidence --kind <name> -- <cmd>` binds a passing run to HEAD |
| PR readiness | `specode check --base <base>` then `specode card --base <base>` |
| Blast radius | `specode impact` — which files the changed ones pull in transitively |
| Recurring breakage | `specode learn` — promote incidents into harness rules |
| Drift and dead config | `specode gc` |

## Rules

- Specs before implementation. Never weaken a spec to pass a check — if the
  spec genuinely changes, re-lock with `--reason` and say why in the PR.
- tier2 files (see `specode.yaml` `riskTiers`) need human sign-off; say so.
- Deep-path commands (`mutate`, `audit`, `evidence`, `remediate`) are
  opt-in and slower; run them when the task's risk justifies them, not on
  every edit.
- LLM-backed steps degrade deterministically; a missing API key is never a
  reason to skip the deterministic checks.
- Silence until ready: report results, not progress narration.
