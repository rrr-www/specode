# specode architecture

A map of the ~26k lines of TypeScript for anyone opening the repository for the
first time. Read this after [CONTRIBUTING.md](./CONTRIBUTING.md) (rules and
verification commands); read [docs/ja/concepts.md](./docs/ja/concepts.md) for the
product concepts. File links in this document are verified by `specode check`
itself (the `docLinks` feature), so they cannot silently rot.

## Design axioms

1. **Deterministic**: same inputs → same outputs. No wall-clock or randomness in
   logic; the LLM passes are optional, bounded, and never change the exit-code
   semantics of the deterministic core.
2. **Pure domain**: [src/domain/](./src/domain) imports no `node:*` module, does
   no I/O, and calls neither `Date.now()` nor `Math.random()` — enforced by
   [tests/arch/boundary.test.ts](./tests/arch/boundary.test.ts).
3. **Exactly 3 runtime dependencies** (`zod`, `yaml`, `picomatch`) and **zero
   escape hatches** (`any`, `eval`, `shell: true`, …) — scanned by
   [tests/arch/security.test.ts](./tests/arch/security.test.ts).
4. **The spec is the contract**: executable specs under [tests/specs/](./tests/specs)
   are content-locked in `.specode.lock.json`; weakening them silently is a
   violation in specode's own CI.

## Layers

```mermaid
flowchart LR
  cli["src/cli — parsing, pipeline, rendering"]
  cmd["src/cli/commands — one file per command"]
  ad["src/adapters — thin I/O: fs, git, GitHub, LLM"]
  dom["src/domain — pure logic (108 modules)"]
  cli --> cmd --> ad --> dom
  cli --> dom
```

| Layer | Directory | Responsibility |
| --- | --- | --- |
| Entry | [src/index.ts](./src/index.ts) | argv → dispatch → rendered output; nothing else |
| Parsing | [src/cli/args.ts](./src/cli/args.ts) | `util.parseArgs` wrapper; every command's options and positionals in one table |
| Commands | [src/cli/commands/](./src/cli/commands) | orchestration only: read inputs → call domain → return a result object |
| Pipeline | [src/cli/pipeline.ts](./src/cli/pipeline.ts) (+ `pipeline-*.ts`) | the shared check pipeline, staged: load → diff → guards → checks → doclinks |
| Rendering | [src/cli/views-*.ts](./src/cli/views-core.ts), [src/cli/dispatch.ts](./src/cli/dispatch.ts) | `View<T>` = text/json/sarif renderers + exit code; dispatch renders success and failure the same way for every command |
| Output contracts | [src/cli/json-schema.ts](./src/cli/json-schema.ts) | parse-then-print: the zod schema *is* the `--json` contract, additive-only |
| Domain | [src/domain/](./src/domain) | all rules and transformations, pure |
| Adapters | [src/adapters/](./src/adapters) | the only files allowed to touch fs, git, HTTP, or subprocesses |
| Templates | [src/templates/](./src/templates) | plain-data YAML/Markdown shipped by `init`, loaded lazily via [src/templates-data.ts](./src/templates-data.ts) so the bundle does not pay for them |

## Inside src/domain — the module families

Domain files are small (target: under 250 lines) and grouped by name prefix:

| Family | What it pins down |
| --- | --- |
| `spec-lock*` | the manifest format, verification, governance classification |
| `escape-hatch*` | what counts as an escape hatch per language |
| `diff-*` | parsing git diffs into file/line structures |
| `ts-*` / `py-*` | masking scanners for TypeScript and Python source |
| `decision-card*` | the PR-facing card: citations, sections, rendering |
| `mutation*` | mutant generation and judging (`specode mutate`) |
| `evidence*` | the evidence gate: required/stale/failed records |
| `describe*` | code→spec outlining (deterministic) and citation verification |
| `doc-link*` | machine-checking markdown references |
| `config*` / `presets*` | the specode.yaml zod schema (single source of truth) and preset merging |
| `i18n*` | the Japanese/English text catalogs |
| `sarif.ts` | SARIF 2.1.0 document builder |
| `zod-json-schema.ts` | zod → JSON Schema conversion for `specode schema` |

## A `check` run, end to end

1. [src/cli/args.ts](./src/cli/args.ts) parses argv; [src/cli/commands/check.ts](./src/cli/commands/check.ts)
   validates `--format` and calls the pipeline.
2. [src/cli/pipeline-load.ts](./src/cli/pipeline-load.ts) reads `specode.yaml`
   through zod (additive-only: unknown keys fail, missing keys default).
3. [src/cli/pipeline-diff.ts](./src/cli/pipeline-diff.ts) diffs the work tree
   (or `--base <ref>`) via `execFile('git', …)` — never a shell.
4. Guards and checks run in order: spec-lock verification, escape-hatch scan,
   boundary rules, evidence gate, slop rules, spec-weakening advisories,
   [src/cli/pipeline-doclinks.ts](./src/cli/pipeline-doclinks.ts).
5. Violations aggregate into one result; `checkView` renders text, `--json`
   (parse-then-print), or SARIF. Exit codes: 0 pass / 1 violations / 2 error.

## Extending specode

| You want to… | Touch | Do not touch |
| --- | --- | --- |
| Add a command | `args.ts` (option table), `commands/`, a `View`, dispatch in [src/index.ts](./src/index.ts), usage texts en/ja — spec first in `tests/specs/` | the pipeline internals |
| Add a violation family | a pure `src/domain/` module + one pipeline stage in `pipeline-checks.ts` | adapters (no I/O in domain) |
| Add a config key | [src/domain/config-schema.ts](./src/domain/config-schema.ts) — always optional with a default (Additive-Only); `specode schema config` then reflects it automatically | validation bypasses |
| Add an init template | plain data under [src/templates/](./src/templates) | the bundle (templates load lazily) |

## Tests as architecture documentation

- [tests/specs/](./tests/specs) — executable specs: each file's header comment
  states the contract it pins; reading them is the fastest way to learn a feature
- [tests/arch/](./tests/arch) — the boundary/security invariants themselves
- [tests/golden/](./tests/golden) — Decision Card snapshots
- [tests/e2e/](./tests/e2e) — the CLI end-to-end in throwaway git repos
