# 6. Configuration reference (`specode.yaml`)

[Back to the index](./README.md) | Previous: [5. Deep Path](./deep-path.md) | Next: [7. Troubleshooting](./troubleshooting.md)

Everything you can write in `specode.yaml`.

**Every key except `version: 1` is optional.** Omitted keys take defaults, so write only what
you need. Old config files keep working unchanged.

## The minimum you need

This is the shape `specode init` produces. Understanding just `mode` and `specPaths` is enough
to start.

```yaml
version: 1
mode: enforce            # observe (report only) or enforce (block on violations)
specPaths:               # files protected as specs
  - tests/**
  - "**/*.spec.ts"
riskTiers:               # file risk levels
  tier2: [tests/**, "**/*.spec.ts", specode.yaml]
  tier1: [src/**]
  tier0: []
escapeHatches:
  languages: [typescript]
  rules: [type_bypass, lint_bypass, test_skip]
decisionCard:
  llm: true
  maxFilesForLlm: 20
```

Roughly which settings affect which commands:

```mermaid
flowchart LR
  cfg["specode.yaml"]
  cfg -->|"mode / specPaths / riskTiers<br/>specSeparation / escapeHatches / slop<br/>boundaries"| check["check / ci inspections"]
  cfg -->|"decisionCard / forge / ci / factory"| card["ci / card output and posting"]
  cfg -->|"llm / mutation / evidence / remediation"| deep["Deep Path<br/>audit・mutate・evidence・remediate"]
  cfg -->|"language / presets"| all["all commands"]
```

## Editor validation and completion (JSON Schema)

`specode schema config` prints the JSON Schema for `specode.yaml`. It is generated from
specode's own zod contracts, so it always matches the version you run.

```bash
specode schema config > .specode/schema.json
```

With a yaml-language-server-aware editor (the VS Code YAML extension and others), one
comment at the top of `specode.yaml` enables completion and validation:

```yaml
# yaml-language-server: $schema=./.specode/schema.json
version: 1
```

`specode schema lock` describes the lock-file format and `specode schema json` the shared
`--json` envelope every command emits.

### Writing globs

Files are selected with **globs** (wildcard patterns). Paths are relative to the repository root.

| Pattern | Matches |
| --- | --- |
| `tests/**` | Everything under `tests`, including subfolders |
| `src/*.ts` | `.ts` files directly under `src` (no subfolders) |
| `"**/*.spec.ts"` | Any file ending in `.spec.ts`, anywhere |

Patterns starting with `*` must be quoted for YAML.

## Core settings

| Key | Default | Description |
| --- | --- | --- |
| `version` | (required) | Always `1` |
| `mode` | `observe` | `observe`: report violations without blocking. `enforce`: exit 1 on violations |
| `language` | none | Display language: `ja` or `en` (see below) |
| `specPaths` | `[]` | Globs for files protected by the spec lock |
| `specSeparation` | none | `tier2` emits `SPEC_IMPL_COUPLED` when specs and tier2 code change together; `off` or unset emits nothing |
| `presets` | `[]` | Load prepared config templates (see below) |

### language (display language)

Sets the terminal output language and the PR Decision Card language.

```yaml
language: en
```

Resolution order — earlier wins:

| Order | Source | Best when |
| --- | --- | --- |
| 1 | Env `SPECODE_LANG=ja` (or `en`) | Switching just your own terminal |
| 2 | `language` in `specode.yaml` | Keeping the team and CI comments consistent |
| 3 | OS locale (`LC_ALL`, `LC_MESSAGES`, `LANG`, in that order) | Unconfigured; `ja_JP.UTF-8` → Japanese |
| 4 | English | Fallback when none of the above decides |

GitHub Actions runners are English (`C.UTF-8`), so Japanese PR comments need `language: ja`.
`language` only sets the *display* language — the programming languages inspected go under
[escapeHatches](#escapehatches-escape-hatch-detection) `languages`. Violation codes
(`ESCAPE_HATCH` etc.), file paths, and `--json` output never change with language.

### presets (config templates)

Load templates for common setups; combine with your own settings.

```yaml
presets: [node-service]
```

| Name | Suited to | Main contents |
| --- | --- | --- |
| `node-service` | Node.js / TypeScript services | Protects `tests/**`, `*.spec.ts`, `*.test.ts`; tier2 for `src/domain/**`, `**/auth/**`, `.github/**` |
| `python-lib` | Python libraries | Protects `tests/**`, `test_*.py`, `*_test.py`; tier2 for `src/**` |
| `github-action` | GitHub Actions | Protects `tests/**`; tier2 for `.github/workflows/**`, `action.yml` |

Your own files like `./my-preset.yaml` work too. Merge rules:

- Lists (`specPaths`, etc.) combine preset + yours.
- Scalars (`mode`, etc.): your value wins.

## riskTiers (file risk levels)

Buckets changed files into three levels; the Decision Card uses it to flag "files a human
should review".

| Key | Default | Meaning | Examples |
| --- | --- | --- | --- |
| `tier2` | `[]` | Most critical; breakage has big impact | Business logic, auth, DB migrations, spec files |
| `tier1` | `[]` | Normal code | `src/**` |
| `tier0` | `[]` | Low impact | Docs, `*.md` |

Matched `tier2` → `tier1` → `tier0`, first match wins. The PR's tier is the highest among its
changed files.

```mermaid
flowchart TD
  f["Changed file"] --> t2{"Matches a tier2 glob?"}
  t2 -->|Yes| r2["tier2 (most critical)"]
  t2 -->|No| t1{"Matches tier1?"}
  t1 -->|Yes| r1["tier1"]
  t1 -->|No| t0{"Matches tier0?"}
  t0 -->|Yes| r0["tier0 (low impact)"]
  t0 -->|"No (matches nothing)"| rd["tier1 (default)"]
```

A PR touching `*.md` (tier0) and `src/domain/x.ts` (tier2) is treated as tier2. A renamed file
keeps the higher tier of source and destination (moving out of `src/domain/` to a tier0 location
stays tier2).

## escapeHatches (escape-hatch detection)

| Key | Default | Description |
| --- | --- | --- |
| `languages` | `auto` | Languages to scan: `auto` (by extension) or `[typescript, python]` |
| `rules` | all three | Detection categories (table below) |

| Rule | Detects (examples) |
| --- | --- |
| `type_bypass` | Type-check bypasses (`: any`, `as unknown as`, `@ts-ignore`, `# type: ignore`) |
| `lint_bypass` | Lint suppression (`eslint-disable`, `# noqa`) |
| `test_skip` | Skipping or neutering tests (`.skip(`, `pytest.skip(`, `assert True`) |

## slop (slop detection)

Scans added diff lines for generated-code noise ("slop"). Disabled by default — only rules
listed under `rules` are enabled.

| Key | Default | Description |
| --- | --- | --- |
| `languages` | `auto` | Languages to scan: `auto` (by extension) or `[typescript, python]` |
| `rules` | `[]` (off) | Detection categories (table below); opt-in — only listed rules run |

| Rule | Detects (examples) |
| --- | --- |
| `debug_leftover` | Debug leftovers (`debugger;`, `console.log`, `breakpoint()`, `import pdb`) |
| `commented_out_code` | Commented-out code (comment-only lines shaped like code) |
| `swallowed_error` | No-op error handling (empty `catch {}`, `except: pass`, `.catch(() => {})`) |
| `duplicate_added_block` | The same 6+ line block added twice or more in one diff |

Violations report as `SLOP`. It rides on `specode check`'s diff scan, so only added lines are
inspected, not whole files.

## boundaries (import rules)

Declare rules like "files under this folder may not import that folder" — to enforce design
contracts such as "business logic never touches the database directly".

```yaml
boundaries:
  - name: domain-is-pure               # rule name (shown in violations)
    from: [src/domain/**]              # files under here
    forbidImports:                     # must not import
      - src/adapters/**                #   path globs
      - node:fs                        #   package names
      - prisma
    adr: docs/adr/0001-pure-domain.md  # optional doc explaining why
```

Violations report as `BOUNDARY_VIOLATION`. Normal `check` inspects only changed files;
`check --all` inspects every file.

**Note**: aliases like `@/components` and tsconfig `paths` are not resolved. Write path globs
from the top level, e.g. `src/internal/**`.

## docLinks (documentation reference checking)

`specode check` verifies the machine-checkable references inside documentation.
Off by default — only the markdown files listed in `paths` are checked.

```yaml
docLinks:
  paths:
    - "docs/**/*.md"   # docs to check
    - "*.md"
```

For each matched file it verifies:

| Reference | Verified |
| --- | --- |
| Internal links like `[text](./a.md)` | Target file (or directory) exists |
| Anchors like `#heading` or `./a.md#heading` | The target markdown has that heading (GitHub slug rules). Non-markdown targets accept `#L10`-style line numbers in range |
| Command names like `specode check` | A real subcommand |
| Top-level keys of `yaml` fences | Exist as specode.yaml keys (only blocks with at least one known key — fragments and workflow yaml are ignored) |
| `<!-- specode:ref src/x.ts -->` markers | File exists; `src/x.ts:12` / `src/x.ts#L12` pin a line too |

Command names are checked only inside inline code (`` `specode check` ``) and at
line start inside shell-ish fences (`bash`, `sh`, `zsh`, `console`, `terminal`,
or no language; a `$` prompt or `npx [-y]` prefix is allowed). Flags like
`--json` and `specode` inside prose or example output are out of scope.

Missing references become `DOC_LINK` violations. `specode:ref` markers are
invisible comments — use them to tie a doc to a specific source file.

Resolved references also feed an advisory "docs referencing changed files"
section on the PR Decision Card, surfacing docs whose explanations may be stale.

## decisionCard

| Key | Default | Description |
| --- | --- | --- |
| `llm` | `true` | With an API key, add an AI-written change summary to the card |
| `maxFilesForLlm` | `20` | Max files sent to the AI (1–200) |

## llm (AI usage caps)

Per-run caps for AI-using commands (`card`, `audit`, `remediate`). Calls that would exceed a
cap are never sent — output falls back to the no-AI form. Prevents surprise bills.

| Key | Default | Description |
| --- | --- | --- |
| `maxCostUsdPerRun` | `1` | Max estimated cost per run (USD). `0` disables AI entirely |
| `maxCallsPerRun` | `5` | Max AI calls per run |
| `maxTokensPerRun` | `200000` | Max total tokens per run |
| `maxInputTokensPerCall` | `50000` | Max tokens sent per call |
| `maxOutputTokensPerCall` | `2048` | Max tokens received per call |
| `maxFilesPerCall` | `20` | Max files sent per call |
| `inputCostPerMTokUsd` | `5` | Unit price for cost estimates (USD per million input tokens) |
| `outputCostPerMTokUsd` | `25` | Same, for output |

A token is the unit AI processes text in — roughly a word of English or 1–2 Japanese
characters. Match the unit prices to your model's pricing for accurate estimates.

## mutation (mutation testing)

Settings for `specode mutate` (see [5. Deep Path](./deep-path.md)).

| Key | Default | Description |
| --- | --- | --- |
| `testCommand` | `[]` | Test command (e.g. `[npx, vitest, run]`); nothing runs while empty |
| `minScore` | `0.8` | Pass threshold (0–1): 0.8 means ≥80% of planted bugs must be caught |
| `maxMutantsPerPr` | `20` | Max bugs tried per PR (1–200) |
| `timeoutSec` | `15` | Per-mutant timeout (seconds) |
| `budgetSec` | `90` | Total timeout (seconds) |
| `judge` | none | `spec` judges with `specCommand` (locked spec tests only) instead of `testCommand`; unset or `suite` uses `testCommand` |
| `specCommand` | none | Command that runs spec tests only when `judge: spec` (e.g. `[npx, vitest, run, tests/specs]`). With vitest/jest/pytest the run is rewritten to locked spec files only — except when locked files contain code the runner can't collect under standard settings (e.g. `.ts` files not named like tests), when a vitest filter would also match an unlocked test with the same path suffix, or when flags prevent determining targets (e.g. a config-file flag). Other commands run as given but are not recorded as "judged by locked specs only" |

## evidence (run records)

Settings for `specode evidence` (see [5. Deep Path](./deep-path.md)).

| Key | Default | Description |
| --- | --- | --- |
| `required` | `[]` | Record names `check` must see (e.g. `[tests]`) |
| `commands` | none | Pin the command each record must use (e.g. `tests: [npm, test]`) |

## remediation (auto-fix)

Settings for `specode remediate` (see [5. Deep Path](./deep-path.md)).

| Key | Default | Description |
| --- | --- | --- |
| `maxAttempts` | `3` | Max attempts (1–3) |
| `maxEditsPerRun` | `20` | Max files changed per attempt (1–100) |
| `auto` | `false` | `true`: Decision Card stays quiet while remediation works |

## factory and ci (GitHub automation)

Used by [4. Using GitHub Actions](./github-actions.md).

| Key | Default | Description |
| --- | --- | --- |
| `factory.tier0AutoMerge` | `false` | Whether clean `tier0` PRs may auto-merge |
| `factory.botLogins` | `[github-actions[bot], specode[bot]]` | Accounts treated as bots |
| `ci.commitStatus` | `false` | Post a `specode/verify` status on commits |

## forge (where results are sent)

Which code hosting `specode ci` reports to.

| Value | Description |
| --- | --- |
| `github` (default) | Posts the Decision Card as a PR comment plus a commit status if enabled |
| `none` | Sends nothing remotely: the same checks run and the Decision Card goes to stdout. On non-GitHub CI (GitLab, Jenkins, …) the exit code gates the job and the card lives in the job log |

The `SPECODE_FORGE` env var overrides config (`CODESPEC_FORGE` is also read). An unrecognized
value warns with `FORGE_ENV_INVALID` and falls back to the config value. With `forge: none`,
publishing includes the job summary and step outputs: `GITHUB_STEP_SUMMARY` and `GITHUB_OUTPUT`
are not written even when GitHub Actions sets them. On GitHub Actions the event payload still
supplies the base/head SHAs for the diff, so a pull request cannot disable the approval gate by
editing its own config; no GitHub credential or API call is used.

With `forge: none`, GitHub-only commands (`resolve-threads`, `learn --open-issues`) stop with
`FORGE_UNSUPPORTED`. Local features (`check`, `lock`, `card`, …) are unaffected.

## When the config is wrong

Wrong types or ranges produce a `CONFIG_INVALID` error naming the bad key and the fix.
Unknown keys are also errors, so typos surface immediately.

For example, writing `mode` as `modee` prints:

```text
✖ CONFIG_INVALID  specode.yaml
  Detected: specode.yaml does not match the config schema
  Why: specode.yaml (or a preset it loads) does not match the config schema, so the checks cannot run.
  Fix: Remove the unknown key "modee" — specode only accepts documented keys.
```
