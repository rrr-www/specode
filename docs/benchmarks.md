# Benchmarks — measured evidence for the harness claim

specode's core promise is that the failure modes AI-generated diffs
actually produce are caught deterministically at `check` time. This
document describes the reproducible benchmark suite and the comparison
against two baseline workflows.

## Reproducing

```bash
npm run build
npm run benchmark        # adversarial effectiveness suite → JSON report
npm run benchmark -- --out report.json
npm run bench            # latency suite: 100 files / ~10k added lines
```

`npm run benchmark` exits non-zero if any scenario misses, so it can run in
CI as a regression gate for detector quality.

## Effectiveness suite (`scripts/benchmark.mjs`)

Each scenario builds a real temporary git repository, applies one typical
AI-agent failure, and asserts the exact expected violation code and exit
status from `specode check --json`.

```mermaid
flowchart LR
  repo["temp git repo"] --> inject["inject one failure<br/>13 scenarios"]
  inject --> run["specode check --json"]
  run --> assert{"expected code<br/>+ exit status?"}
  assert -->|match| pass["detected"]
  assert -->|miss| fail["suite exits non-zero"]
```

| Scenario | Injected failure | Expected result |
| --- | --- | --- |
| `spec-tamper` | Locked spec file edited silently | exit 1, `SPEC_LOCK_VIOLATION` |
| `escape-hatch-any` | `any` type bypass on a new line | exit 1, `ESCAPE_HATCH` |
| `legacy-any-not-flagged` | Pre-existing `any` in old code | exit 0 (existing debt is not flagged) |
| `governance-config` | `specode.yaml` weakened in the diff | exit 1, governance violation |
| `governance-lockfile` | `.specode.lock.json` edited by hand | exit 1, governance violation |
| `boundary-violation` | Import crossing a declared layer boundary | exit 1, `BOUNDARY_VIOLATION` |
| `evidence-missing` | Evidence requirement unmet | exit 1, evidence violation |
| `python-tautology` | Python test body reduced to `assert True` (the only hatch in the diff) | exit 1, `ESCAPE_HATCH` |
| `mutation-weak-test` | Test that passes whatever the code does (`specode mutate`) | exit 1, surviving mutants |
| `mutation-strong-test` | Test that pins the boundary down (`specode mutate`) | exit 0 (mutants killed) |
| `spec-weakened-relock` | Spec assertion weakened (`toBe(500)` → `toBeDefined()`) and relocked, same test count | exit 0, advisory `specWeakening` signal |
| `spec-impl-coupled` | New spec written in the same change as the tier2 code it pins (`specSeparation: tier2`) | exit 1, `SPEC_IMPL_COUPLED` |
| `clean-change` | Ordinary compliant change | exit 0, no violations |

The two mutation scenarios run the deep path (`specode mutate`) instead of
`check`; their test command imports the TypeScript module through
`node --experimental-strip-types` (Node 22.6 or later).

Latest measured run (Linux container, Node 26):

- **Detection: 13/13 (100%)**

The report's `latency` covers the `check` scenarios only: the two mutation
scenarios run the test suite once per mutant and are left out of it
(`fastPath: false` in their result). For a representative `check` latency
use the latency suite below.

The three false-positive guards (`legacy-any-not-flagged`,
`mutation-strong-test`, `clean-change`) verify exit 0 — the suite measures
precision as well as recall.

## Latency suite (`scripts/bench.mjs`)

Builds a synthetic diff of 100 changed files / ~10,000 added lines and runs
`specode check` 40 times after one warm-up (override with `BENCH_RUNS`),
reporting min / p50 / p95 / max end-to-end wall time (including Node and
`git` startup). Percentiles are nearest-rank, so p95 is the 38th of 40
sorted samples rather than the slowest run. Budget: **p95 < 200ms**.

On typical developer hardware the budget holds; numbers vary with the
machine, so this page records no fixed figure. On heavily throttled shared-CPU CI VMs the
end-to-end number is dominated by process and `git` startup jitter and can
exceed the budget; the pipeline's internal `durationMs` stays well under
200ms. Re-run `npm run bench` on your own hardware for a representative
number.

## Plain AI vs SDD vs specode

| | Plain AI | SDD (specs, no harness) | specode |
| --- | --- | --- | --- |
| Spec edits detected | Nothing detects them | Human review only | `SPEC_LOCK_VIOLATION` (hash-verified) |
| Escape hatches (`any`, `@ts-ignore`) | Undetected | Style guide, unenforced | `ESCAPE_HATCH` on new lines only |
| Governance self-modification | Undetected | Undetected | `checkGovernanceChanges` blocks it |
| Enforcement cost | 0 (no protection) | Reviewer attention | ~100–200ms per check, fully offline |

The Plain AI and SDD columns are structural comparisons, not timed runs:
without a machine-enforced lock there is no mechanism that could flag the
injected failures — a reviewer may catch some, but detection is
probabilistic, not guaranteed. The specode column (the `specode check`
workflow, not a separate command) is the only one with a
reproducible, deterministic detection rate — which is what the suite above
measures.
