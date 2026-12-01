# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- New `docLinks` field in specode.yaml (opt-in `paths` list). `specode
  check` then verifies the machine-checkable references inside those
  markdown files: internal links resolve to real files or directories,
  `#anchor` fragments match a heading under GitHub's slug rules (`#L<n>`
  ranges on non-markdown targets), `` `specode <cmd>` `` names a real
  command, top-level keys of specode-looking yaml fences are known config
  keys, and `<!-- specode:ref path[:line] -->` markers pin existing files
  and lines. Unresolvable references are `DOC_LINK` violations, and
  resolved references feed an advisory Decision Card section listing the
  docs that point at files the PR changed.
- `specode init --with-instructions` merges a marker-delimited guardrail
  block into the repository's agent instruction files (`AGENTS.md`,
  `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`), creating
  `AGENTS.md` when none exists — the Stop-hook equivalent for agents
  without a native hook API. The merge is idempotent, updates a stale
  block in place, preserves every byte outside the markers, and refuses
  non-regular files and unbalanced markers with coded warnings.
- New `forge` field in specode.yaml (`github` default, `none`) and the
  `SPECODE_FORGE` env override. With `forge: none`, `specode ci` runs the
  same pipeline without any GitHub env or API calls and prints the
  Decision Card to stdout, so GitLab, Bitbucket, Jenkins and others can
  gate on the exit code. `resolve-threads` and `learn --open-issues`
  refuse early with `FORGE_UNSUPPORTED`.

### Fixed

- The Claude Code Stop hook command installed by `init --with-hooks` no
  longer fails opaquely when specode is not installed: exit 0 and the
  blocking exit 2 pass through, other failures print an install hint.
  `init --with-hooks` upgrades the previously shipped bare command in
  place.
- `specode ci` honours `SPECODE_FORGE` even when the config cannot be
  loaded, and `resolve-threads` reports `FORGE_UNSUPPORTED` as a
  machine-readable failure code.

### Security

- **This repository's CI gate no longer runs the CLI built from the pull
  request.** The `specode ci` gate moved to its own `gate` job, which builds
  specode from the base branch in a separate checkout and only reads the
  change under review as data; `GITHUB_TOKEN` and `SPECODE_LLM_API_KEY` are
  passed to that trusted build only. The CLI built from the pull request still
  runs in the `verify` job as a smoke test, without secrets, comment posting,
  or a say in the verdict. The `verify` and `portability` jobs drop to
  `contents: read`.
- The test command run by `mutate` and `evidence` no longer inherits secrets
  of other tools: besides specode's own tokens, every variable named like a
  secret (a `_`-separated part `TOKEN`, `SECRET`, `KEY`, `PASSWORD`, `AUTH`, …,
  e.g. `NPM_TOKEN`, `AWS_SECRET_ACCESS_KEY`) is withheld unless
  `SPECODE_PASS_ENV` names it. The env-injected git config family
  (`GIT_CONFIG_COUNT`, `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_KEY_<n>`,
  `GIT_CONFIG_VALUE_<n>`) is withheld as one unit as well — a config name can
  embed a credentialed URL and a value can carry the `http.*.extraheader`
  token.

## [0.1.0] — 2026-11-28

First public release on npm as `specode` (the CLI binary is `specode`).
Includes every internal milestone listed below — none of them was
ever published on its own. Also includes the review hardening of PRs
#3–#23 listed below.

The 2026-11-27 milestone completed phase 3: reproducible benchmark
evidence plus a full adversarial release-gate audit.

### Added

- **Spec Gaps on the Decision Card** (advisory): each mutant that survived
  `specode mutate` for the current HEAD is listed under `### ❓ Spec Gaps` as
  a question a human can answer (file:line, the mutation, and the decision it
  leaves open), in English or Japanese with the card. `mutate` prints the
  same question per survivor and adds it as `question` to each `--json`
  survivor.
- **Arithmetic mutants**: binary `+`↔`-`, `*`↔`/`, `%`→`*` on changed lines
  (never unary signs, increments, compound assignments, `**`, `//`, spreads or
  `*args`; `a ± 1` stays a boundary mutant). They are selected after every
  other kind, so they never displace an existing mutant from the
  `maxMutantsPerPr` budget. `mutation.json` accepts kind `arithmetic`.
- **`mutation.judge: spec` + `mutation.specCommand`** (optional): mutants are
  scored by the locked spec tests only. Requires `--base`
  (`MUTATION_BASE_REQUIRED`) and a clean working tree
  (`MUTATION_DIRTY_WORKTREE`), and checks `base...HEAD`; refused with
  `MUTATION_SPEC_UNLOCKED` unless the lock is present and intact, no spec file
  is unlocked and no governance file (config, lock, workflows) changed since
  the base. `specCommand` without `judge: spec` is ignored with a warning.
  `mutation.json` and `mutate --json` record `judge` (`suite` | `spec`); the
  card labels the row `Mutation score (locked specs)`.
- **`specSeparation: tier2`** (optional): a change touching a spec file and
  tier2 implementation together is a `SPEC_IMPL_COUPLED` violation (anchored
  at line 1 of the first spec file that still exists), acknowledged by `spec-change-approved`.
  `check --json` counts it in `stats.specSeparationViolations`; the card adds a
  `Spec/impl separation` row when the option is set. Its message, Why and Fix
  are translated for Japanese output.
- **Japanese output (opt-in, additive).** Terminal output and the Decision
  Card follow `SPECODE_LANG` (`en` | `ja`), else the new optional
  `language: en | ja` in `specode.yaml`, else the OS locale (`LC_ALL`,
  `LC_MESSAGES`, `LANG`), else English. Translated: `init`, `lock`, `check`,
  `card`, `ci`, `--help`, every `check` violation, and config, git and usage
  errors, and deep-path command messages. Machine codes, paths and all
  `--json` output are unchanged in every language. The stale relabel
  recognises a notice in either language. The bundle is now built with
  `--charset=utf8`. The README is Japanese by default; the English README moved
  to `README.en.md`.
- **Spec weakening signals (deterministic, advisory).** When a spec file
  changes, `check` and the Decision Card look for edits that keep the live test
  count but check less: a net decrease of assertions in a file
  (`assertions_removed`), a weaker matcher on the same subject
  (`matcher_weakened`: `toEqual` → `toBeDefined`, `toThrow(E)` → `toThrow()`,
  `==` → truthiness / `is not None`, `assertEqual` → `assertTrue`,
  `pytest.raises(E, match=…)` → `pytest.raises(Exception)`), and an expected
  literal rewritten on an otherwise identical assertion
  (`expected_value_changed`). Comments and strings are masked; identical,
  moved or re-indented lines are paired off first. Never a violation, never
  an exit-code change: `check` prints the signals after its result,
  `check --json` adds the optional field `specWeakening` (`findings`,
  per-file assertion counts, `partial` when removed lines were cut), and the
  card adds a `🔬 Spec Weakening Signals` section and a machine-table row
  (English and Japanese). No configuration; cards without spec changes are
  unchanged. New benchmark scenario `spec-weakened-relock`.
- **Reverse-Spec ↔ test linkage in the Decision Card.** Each LLM reverse-spec
  item's `testRef` is resolved deterministically (pure
  `src/domain/spec-test-link.ts`) against the resolved spec files, test files
  in the diff, line counts from the diff and the lock manifest, and the added
  test names. Items are badged `[✅ test found]`, `[⚠️ test not found]` or
  `[🧪 no test]` (Japanese: `テストあり` / `テストが見つかりません` /
  `テストなし`), and *Requires Human Review* counts the items not backed by a
  test. The LLM prompt now asks for `testRef` as `<spec path>[:line]` or
  `<spec path>::<test name>`, and to omit it when no test covers the change;
  the response schema is unchanged. Cards without an LLM reverse-spec are
  byte-identical.
- **`specode stats` (read-only, offline).** Shows what specode did for the
  repository: the first-parent `git log` of `.specode.lock.json` (each
  version read in one `git cat-file --batch` and parsed with the spec-lock
  schema) with relocks, empty reasons, unparsable / deleted versions, the
  live test total per version and every relock whose test total went down,
  plus counts from `.specode/remediate.json`, `learn.json`, `evidence.json`,
  `mutation.json` and `audit.json`. `--since <git date>` and `--max <n>`
  (default 200, at most 5000) bound the window; `--json` has a strict schema
  (`src/cli/json-schema-stats.ts`). English and Japanese text output.
- **Agent-loop check: `specode hook stop` and `init --with-hooks`.** A
  Claude Code Stop hook that runs the `check` pipeline on every agent turn:
  violations `check` would fail on exit 2 with each code, `path:line`, Why and
  Fix on stderr (plus the rule never to edit spec files, the lock or
  `specode.yaml`); `mode: observe` reports without blocking; governance
  violations block in any mode. Circuit breaker: when `stop_hook_active` is
  set the hook exits 0 and escalates to the human. Setup errors (no config,
  not a git repo) never block. `init --with-hooks` merges the hook into
  `.claude/settings.json`, keeps every existing setting, is idempotent and
  never overwrites a file it cannot parse (warning
  `CLAUDE_SETTINGS_INVALID`, also with `--force`). The `init --json` report
  gains an optional `warnings` array.

- **Commit status `specode/verify` (opt-in: `ci.commitStatus`, default
  `false`).** `specode ci` posts it on the PR head SHA: `success` only for
  exit code 0 on a commit certified against that head, `failure` otherwise,
  with a link to the run. Warnings `STATUS_FORBIDDEN` / `STATUS_POST_FAILED`;
  the verdict is unaffected. A run that stops before a verdict (exit 2)
  posts `error` when the config still loads. On a `merge_group` event `ci`
  certifies the queue commit and posts the status there (no comment); the
  description counts unacknowledged violations only; a queue run that cannot
  post it warns `STATUS_SKIPPED`. `SPECODE_CI_STATUS=off` skips
  it; `ci --json` adds the optional field `commitStatus`. The workflow needs
  `statuses: write`, which the generated template does not grant.
- **Decision Card change insights** (deterministic, advisory): functions
  declared on added lines (`### 🧩 Changed Functions`), untested branches
  (an added branch in a source file that no changed, non-deleted spec or test
  refers to; Python `case` / `match` only as statements ending in `:`) and
  breaking-change candidates (public exports removed and not exported again in
  the same file or in a new file, including names in a multi-line
  `export { … }` list, destructive SQL on added lines), plus a `Change insights` and
  an `Audit` row in the machine-verification table (an audit of the checked
  commit counts in CI, where that is GitHub's merge commit). `ChangedFile`
  gains the optional `removedLines` (old-file line numbers, at most 5,000 per
  file, `removedLinesTruncated` beyond that) and `hunkHeadings` (the heading
  git prints after `@@ … @@`); a file cut at that limit is listed in
  `partialFiles` and the `Change insights` row says the scan was partial.
- **Escape hatch `assert True`** (Python, `test_skip`): `assert True`,
  `assert (True)`, `assert True, "msg"` and `self.assertTrue(True)` on added
  lines. Assertions that compare (`assert True == x`) and the identifier
  `assertTrue` (`check = assertTrue`) are not flagged.
- **`specode remediate` reads `.specode/audit.json`:** `warn` / `error`
  findings of an LLM audit for the checked commit, on files the loop may
  already edit, are sent to the fixer as advisory context (at most 20). They
  never widen the edit allow-list or change the stop conditions. A finding on
  a file that differs from the audited commit (uncommitted changes, or edits
  an earlier iteration applied) is sent without its line number. The audit is
  read once per run; a refused (symlinked) file is a `STATE_FILE_UNSAFE`
  warning.
- **`specode learn --open-issues [--repo <owner/repo>]`** files each new
  prevention proposal as a GitHub issue labelled `specode-learn` (token from
  `GITHUB_TOKEN`), found again by a first-line marker so a proposal is filed
  once; at most 10 per run. Without a token or repository:
  `GITHUB_CONTEXT_MISSING`; when the label listing is cut off at 5,000
  issues, nothing is opened (`LEARN_ISSUES_SCAN_INCOMPLETE`); `--repo`
  without `--open-issues` is refused (`LEARN_REPO_WITHOUT_OPEN_ISSUES`); an issue opened
  without the label stops the run (`LEARN_ISSUE_LABEL_DROPPED`), and a failure
  part-way reports how many issues were already opened.
- **Weekly maintenance workflow** (`init --factory`):
  `specode-maintenance.yml` runs `specode gc` and
  `specode learn --open-issues` every Monday (`contents: read`,
  `issues: write`).
- **Auto-remediation workflow** (`init --with-remediation`):
  `specode-remediate.yml` runs `specode remediate` for same-repository PRs
  only and pushes the fix with `SPECODE_PUSH_TOKEN`; `GITHUB_TOKEN` stays
  read-only and changes to `.github/`, `specode.yaml`, the lock file, any
  file the lock pins or a new file under `specPaths` (found by re-locking into
  the work tree) are refused before the push. A missing push token or LLM key is a job warning.
  `remediation.auto` is left off: set it once both secrets exist.
- **Benchmark scenarios** `python-tautology`, `mutation-weak-test` and
  `mutation-strong-test` (11 in total). The report's `latency` covers the
  `check` scenarios only.

- **`specode remediate --allow-spec-change`** — acknowledges Spec Lock and
  governance violations like `ci` does with the `spec-change-approved` label.
  Without it, a PR with an approved spec change could never end `clean`: once
  the fixable violations were gone, the loop stopped as `REMEDIATION_STUCK`.

- **`remediation.auto` (optional, default `false`) — explicit opt-in to Silence
  Until Ready.** With `true`, `specode ci` keeps a failing Decision Card
  `in_progress` (no new comment) until the circuit breaker stops — also when
  `.specode/remediate.json` does not exist yet or only holds attempts for
  another commit, which is the case when `ci` runs before the loop starts. The
  card turns `needs_human` when the last attempt is `stuck`, the recorded
  attempts reach `remediation.maxAttempts`, the violation signature repeats,
  or the state file cannot be parsed. Safety valves for an opt-in without a
  running loop: warning `REMEDIATION_NOT_STARTED` (card withheld with no
  attempt for the checked commit; the card is in the job summary),
  `REMEDIATION_STALLED` (the PR's card already showed the same commit failing
  and there is still no attempt — the card is posted) and
  `REMEDIATION_STATE_INVALID`. With `false` nothing changes.
- **`specode ci` step outputs** — `ok`, `tier`, `verdict`, `violations` and
  `automerge` are appended to `$GITHUB_OUTPUT` (warning `OUTPUT_WRITE_FAILED`
  when the file is not writable; the verdict is unaffected). `ci --json` adds
  the optional fields `riskTier` and `autoMerge`. The generated `specode.yml`
  gives the step `id: specode`.
- **`SPECODE_CI_COMMENT=off`** — `specode ci` computes the verdict, job
  summary and step outputs without any GitHub API call or card comment, for a
  second workflow that must not post a second card. PR labels are not read
  either, so a `spec-change-approved` label is not seen by that run.
- **LLM fallback reason `output_truncated`** — the provider stopped at
  `llm.maxOutputTokensPerCall` before the JSON reply was complete (previously
  reported as `invalid_response`). The call was made, so `remediate` counts it
  as an attempt. Raise `llm.maxOutputTokensPerCall` to let the reply finish.
- **`specode --help` lists every environment variable** — `GITHUB_OUTPUT`,
  `SPECODE_CI_COMMENT=off` and `SPECODE_PASS_ENV` were missing.
- **`specode ci` warning `BOT_LOGIN_MISMATCH`** — the card was posted by a
  login other than `SPECODE_BOT_LOGIN` (default `github-actions[bot]`), so the
  next run would not find it and would post another one. The Fix names the
  value to set.
- **`specode ci` / `check` / `card` warning `STATE_FILE_UNSAFE`** — a
  `.specode/*.json` file that is a symlink or not a regular file was refused
  instead of read (see *Security*). `gc` reports it as a `stale_state` finding.
- **Benchmark suite** (`npm run benchmark`) — 8 adversarial scenarios build
  real temp repos and assert expected exit codes + violation codes:
  spec-tamper, escape-hatch, governance tamper, boundary violation,
  evidence gap, plus two false-positive guards. 8/8 detected.
  See `docs/benchmarks.md` for the Plain AI vs SDD vs specode comparison.
- **SECURITY.md**, issue templates, and a PR template enforcing the
  spec-first checklist.
- **Package metadata** — `license`, `repository`, `bugs`, `homepage`,
  `keywords`, `author`, and a `prepack` build guard so `npm publish` from
  a clean checkout cannot ship a missing `dist/cli.js`.

### Changed (behavior changes — review before upgrading)

- **Bundle budget raised from 500KB to 550KB** (`scripts/check-bundle-size.mjs`).
  The four additions above bring `dist/cli.js` to about 503KB; the growth is
  first-party code only (runtime dependencies are still `zod`, `yaml` and
  `picomatch`).

- **Second round of stack review follow-ups (#18–#23):**
  - `SHA_MISMATCH` now reads "Checked commit <sha> is not the commit under
    review (<sha>); nothing is certified" (it used to say the card certifies the
    other commit, contradicting `Certified SHA: unverified`).
  - Evidence fix hints repeat `--config <path>` when `check` / `evidence` ran
    with a config other than `specode.yaml` in the working directory.
  - When the run caps (`llm.maxTokensPerRun`, `llm.maxCostUsdPerRun`) are
    tighter than `llm.maxInputTokensPerCall`, remediation and audit send fewer
    whole files instead of falling back with `run_budget_exceeded`.
  - Governance covers every in-root link of a symlinked config or preset chain,
    directory links included.
  - Generated `specode-remediate.yml`: runs on `labeled` / `unlabeled` for
    `spec-change-approved` and then passes `--allow-spec-change`; pushes the
    state file when `.specode/` is git-ignored; a state-only push is no longer
    refused because HEAD already holds spec files the lock does not list. Copy
    the template to upgrade (see the README).
  - A state file with `halt.reason: budget_exhausted` is invalid for versions
    before this release: an older `ci` then posts the card with
    `REMEDIATION_STATE_INVALID` and an older `remediate` stops without an LLM
    call (fail closed). Upgrade `ci` and the remediation workflow together.
- **Review follow-ups to the stacked PRs (#3–#17):**
  - `specode ci` certifies the PR head only when the checked commit was
    verified: on `SHA_MISMATCH` the card shows the head as unverified,
    `certifiedSha` is `null` in `ci --json`, and `specode/verify` is `failure`
    even in `mode: observe` (it used to be `success`).
  - `check` (and `card` / `ci`) reports malformed records in
    `.specode/evidence.json` as `EVIDENCE_INVALID` when `evidence.required` is
    set; they used to be dropped silently.
  - `reportPath` of `audit`, `learn` and `mutate` is the path actually written,
    relative to the working directory (e.g. `packages/app/.specode/audit.json`);
    unchanged when the config sits in the working directory.
  - `learn --open-issues` keys proposals of a config below the git top as
    `<kind>@<config dir>:<target>`, so two packages no longer share an issue.
    Issues filed earlier from a package config are not recognised once, so one
    duplicate per proposal can be filed.
  - Config errors name the file passed with `--config` (`"file": "ci.yaml"`)
    instead of always `specode.yaml`.
  - `init` exits with `2` (not `1`) when it refuses to overwrite a config or the
    target directory does not exist.
  - Boundary checks: a load whose argument is not a lone string literal
    (`'a' + b`) is no longer reported by its leading literal; relative loads
    through `createRequire` with an unknown base, `import_module` with an unknown
    package, and calls through a shadowed `createRequire` name are not loads.
    `import_module(rel, pkg)` and `createRequire(new URL(…))` resolve against
    the given base. `import { export as x }` is kind `import`.
  - JSX text in `.tsx` / `.jsx` is no longer scanned as code by the escape-hatch,
    boundary and mutation scanners; `{…}` expression containers still are.
  - `remediate` records a halt with reason `budget_exhausted` when the `llm.*`
    caps stop it before any request and nothing was applied in that run, so
    `ci` posts the needs-human card instead of withholding it. A halt is reused,
    not rewritten, on the commit the workflow pushed (this ended an endless bot
    push loop). The generated remediation workflow pushes the emptied state once
    no violation is left, which restores the attempt budget after a human fix.
  - `AGENTS.md`: the Silence Until Ready rule now states the delete-and-recreate
    exception for the transitions into ready / needs human.

- **The generated merge-queue workflow runs `specode ci`, not `specode check`.**
  `check` is offline and cannot see the `spec-change-approved` label, so a PR
  that changed the lock, the config or a workflow was rejected in the queue
  although it was approved (a governance violation fails even in
  `mode: observe`). On a `merge_group` event `ci` now reads the labels of the
  one pull request the merge group ref names (`…/pr-<n>-<base sha>`) and applies
  the approval only to the diff of that pull request (`base_sha...head_sha`);
  with an overridden `--base`, a ref that does not match, or unreadable labels
  the change stays unapproved (warning `QUEUE_APPROVAL_UNREAD`). The template
  gains `pull-requests: read` and `GITHUB_TOKEN`; `ci` gains `--all` (boundary
  scan of every governed file, as `check --all`). Upgrade an existing
  workflow by hand as the README describes (*Approved spec changes in the merge
  queue*); `specode init --factory --force` would also rewrite `specode.yaml`
  and the lock file.
- **Tier-0 auto-merge is refused when the PR changes files outside the specode
  root.** With a `specode.yaml` in a monorepo package the gate only saw that
  package's diff, yet `automerge=true` merges the whole pull request, including
  unverified code elsewhere. `PipelineResult` gains `outsideRootPaths`.
- **`remediate` writes a `halt` record when nothing editable is left.** It used
  to leave no state in that case; `.specode/remediate.json` now holds
  `halt: { sha, signature, reason: "nothing_editable", at }` (optional field;
  no attempt is recorded and no LLM call is made). The generated remediation
  workflow pushes a state file that holds such a record.

- **Tier-0 auto-merge gates on the single `automerge` output of `specode ci`** —
  the generated `specode-tier0-automerge.yml` used `check --json` and enabled
  auto-merge on `ok == true && tier == tier0`, which let a docs PR *with
  violations* through in `mode: observe` and never read `factory.tier0AutoMerge`.
  The gate step now runs `specode ci --no-llm` with `SPECODE_CI_COMMENT=off`,
  and both the enable and the disable step look only at
  `steps.gate.outputs.automerge`. It is `true` only for a pull request whose
  commit is certified, whose diff is non-empty and tier0, whose verdict is
  `pass` with zero violations, and whose config sets
  `factory.tier0AutoMerge: true`. With the default (`false`) the workflow now
  disables auto-merge instead of arming it. Copy the workflow from
  `src/templates/workflow.ts` to pick this up (see the README, *Tier-0
  auto-merge*); `specode init --factory --force` would also rewrite
  `specode.yaml` and the lock file.
- **Generated workflows check out with `persist-credentials: false`** — no step
  pushes or fetches after checkout. This repository's own `ci.yml` does the
  same and drops the unused `checks: write` permission.

- **Decision Card notifications follow Silence Until Ready** — `specode ci`
  classifies each card as `ready`, `needs_human` or `in_progress` and records
  the state on the second line of the comment
  (`<!-- specode:card-state:v1 <state> -->`). There is still at most one card
  comment, but it is no longer always edited in place: on a change into
  `ready` or `needs_human` the old comment is **deleted and re-created** so
  GitHub notifies; in the same state it is edited silently. While
  auto-remediation is mid-flight (`in_progress`) no comment is created — the
  card goes to the job summary — and an existing card is edited silently.
  `in_progress` applies only when the last attempt in
  `.specode/remediate.json` is `applied` for the certified or checked commit
  and the circuit breaker still allows another attempt; every other failing
  card is `needs_human`. Cards posted by earlier versions carry no state, so
  they are re-created once. New warning `CARD_RECREATE_FAILED` (an old card
  was deleted and the new result could not be posted; the message says how
  many outdated cards remain on the PR); a delete that fails (403, 5xx or a
  network error) overwrites the old card instead — see *Decision Card
  publishing* under *Fixed*. `ci --json` adds the optional fields `cardState`
  and `commentAction` (`created` | `updated` | `recreated` | `suppressed`).
- **`--config <subdir>/specode.yaml` roots the Deep Path commands at the
  config's directory** — `remediate`, `audit`, `mutate`, `gc`, `evidence`,
  `card`, `ci` and `learn` now read and write `.specode/` state, reports and
  source files relative to the directory of the config file (as `check` and
  `lock` do) instead of `--cwd`, and `mutate` / `evidence` run their test
  command in that directory.
- **A missing command exits 2** — `specode` with no command (including no
  arguments at all) fails with `COMMAND_MISSING` instead of printing the usage
  text and exiting 0; `--help` and `--version` are unaffected. When a global
  value flag swallowed the command name (`--config check`), the Fix says so.
- **Stricter arguments** — a stray positional is rejected with
  `UNEXPECTED_ARGUMENT`, before `--` (every command; it was the generic
  `USAGE`) and after it (every command but `evidence`); `evidence` with only
  one of `--kind` and a command fails (`EVIDENCE_COMMAND_MISSING` /
  `EVIDENCE_KIND_MISSING`) instead of listing.
- **Invalid numeric flag values are `INVALID_FLAG_VALUE` (exit 2)** —
  `evidence --timeout` takes a positive number of seconds up to 86400 (24 h),
  `learn --max` an integer from 1 to 5000; anything else stops the command
  before it runs.
- **`init` fails when the lock cannot be generated** (`INIT_LOCK_FAILED`,
  exit 2); the files it already wrote are kept and named in the error.
- **`resolve-threads` no longer ignores failures** — a config that exists but
  is invalid (or a missing explicit `--config`) is an error, GraphQL `errors`
  in an HTTP 200 response are failures, and a scan cut off at the page cap
  warns `THREADS_SCAN_INCOMPLETE`. A GitHub API failure keeps its kind:
  `GITHUB_FORBIDDEN`, `GITHUB_UNAUTHORIZED`, `GITHUB_NOT_FOUND`, … instead of
  the generic `RESOLVE_THREADS_FAILED`.
- **`remediate` freezes presets and the `--config` file too** — a patch that
  edits the config file in use, a preset file it references, the lock file,
  a spec file or a workflow is rejected as a whole, and those files are never
  sent to the LLM.
- **Tier-0 auto-merge template disarms itself** — a run that no longer
  satisfies the gate (not `tier0`, or the gate failed) disables an auto-merge
  enabled by an earlier run. Re-generate the workflow to pick this up.
- **Test counting for the Spec Lock** — hooks and fixtures on a test receiver
  (`test.beforeEach`, `test.use`, `test.step`, …) and function or method
  definitions named like a test (`function it() {}`) are not counted;
  `test.describe` is a suite, not a test; `fixme` and `runIf` tests are not
  live. `.tsx` / `.jsx` spec files are counted with the JSX-aware lexer, so a
  backquote or quote in JSX text no longer hides the tests after it. Because
  these rules can lower the count of a file that did not change, the lock
  compares test counts only for a file whose SHA-256 differs from the locked
  one: an unchanged file is never a `test_count_decreased` violation, and no
  re-lock is needed after upgrading. A changed file whose count dropped is
  reported exactly as before (`modified` and `test_count_decreased`).
- **A line the scanner cannot verify is an `ESCAPE_HATCH` violation** — when an
  added TS/JS line has more possible readings than the scanner follows (more
  than 8 at once, or an ambiguity inside more than 256 levels of nesting), it
  is reported as "Line too complex to verify for escape hatches" with the Fix
  "Split the line into shorter, simpler statements" instead of passing
  unchecked. Ordinary code does not reach these limits.

### Fixed

- **Second round of stack review follow-ups (#18–#23):**
  - After a card POST with an unknown outcome, only a new card whose body is the
    one just posted is adopted; a card from a concurrent run is not.
  - `mutate` stops with `MUTATION_SOURCE_CHANGED` only when the baseline
    rewrote a file a selected mutant touches (generated files may change).
  - `EVIDENCE_INVALID` for a duplicate record points at the rejected record.
  - A file whose prompt fits `llm.maxInputTokensPerCall` exactly is no longer
    refused; file selection is linear in files plus violations.
  - `gc --config X` reports config errors against `X`.
  - `.tsx` / `.jsx`: generic arrow functions (`<T = string>(v: T) => v`,
    `<T,>`, `<K, V>`, `<const T>`) no longer hide the following code from the
    boundary and mutation scanners.
  - Setting the last test option to `false` while the closing line is
    unchanged is not reported. `const require = createRequire(base)` resolves
    `require` calls in its scope against `base`; names in parameter defaults or
    type annotations no longer count as shadowing a loader, rest parameters do.
    `import as from 'pkg'` is an import.
- **Review follow-ups to the stacked PRs (#3–#17):**
  - A run may spend exactly `llm.maxCostUsdPerRun` (three $0.10 calls fit a
    $0.30 cap; floating-point rounding used to deny the third).
  - Test options: `skip: false || …` is reported; a `skip:` / `only:` value on
    the next added line decides the key. `=> any`, `| any` and `& any` are not
    reported when `any` is a value (e.g. Ramda's `any(…)`).
  - A config or preset that is an in-root symlink also puts its target under
    governance, so changing only the target needs `spec-change-approved`.
  - `specode toString` / `constructor` (any `Object.prototype` name) is a
    normal usage error, with JSON under `--json`.
  - A hidden-source rename across a forced-text batch boundary stays a rename;
    `check` works in a SHA-256 repository before the first commit.
  - An evidence kind named like an `Object.prototype` member (`constructor`) no
    longer crashes `check` or `evidence`; every evidence fix hint puts the
    command after `--` and parses as shown.
  - `mutate` stops with `MUTATION_SOURCE_CHANGED` when the baseline test command
    rewrote a target file, and keeps a UTF-8 BOM in mutated files.
  - LLM remediation selects files without counting the violations of files it
    leaves out, so more files fit the input cap.
  - After a card POST whose outcome is unknown, a card that already existed is
    never adopted as the new one.

- **A large binary in the diff no longer stops `check` and `ci`.** The pinned
  `git diff` forced `--text` on every file, so an image, video or archive was
  printed as text and a diff over 64 MiB failed whatever it contained. Git now
  summarises binaries in one line (name, status and rename source are kept),
  and only source files (TypeScript, JavaScript, Python) that git reports as
  binary — a `-diff` / `binary` attribute, a binary diff driver, a NUL byte —
  are diffed again by name as forced text, so attributes still cannot hide an
  escape hatch. A JavaScript file with a NUL byte is now scanned as well.
- **A PR whose only violations cannot be auto-fixed is no longer silent with
  `remediation.auto: true`.** When every remaining violation sat on a file the
  loop may not edit, `remediate` stopped without recording anything, so a PR
  without a card stayed `in_progress` and no card was ever posted. `ci` now
  reads the loop's `halt` record (same violation signature, on the checked
  commit or an ancestor) and posts the `needs_human` card; the same applies
  with `remediation.auto: false` after a partial fix.
- **Interrupting `mutate` / `evidence` no longer leaves the test suite
  running.** The command runs in its own process group, which does not get the
  terminal's Ctrl-C; specode now kills every group it is still running on
  SIGINT/SIGTERM/SIGHUP and on exit.
- **Remediation no longer corrupts files that are not valid UTF-8.** Such files
  were decoded lossily (U+FFFD) and written back, rollback included; they are
  now skipped. A UTF-8 BOM is preserved.
- **`specode lock` no longer writes through a symlinked `.specode.lock.json`**
  (it fails with `LOCK_WRITE_FAILED` and leaves the link target untouched).
- **A file over 20,000 characters is sent to the LLM with a `[truncated]`
  marker**, and `audit` grounds LLM findings on the lines actually sent, not on
  the whole file.

- **`remediate` does not burn attempts when the LLM was never called** — a
  missing API key, invalid provider settings or a budget/input cap leave the
  circuit breaker untouched; the reason is printed and reported in `--json`
  as `llmFallbackReason` / `llmFallbackDetail`.
- **Error codes survive in every command** — `PipelineError` codes
  (`BASE_REF_EMPTY`, `CONFIG_UNREADABLE`, `FILE_UNREADABLE`,
  `LOCK_WRITE_FAILED`) and git error codes (`NOT_A_GIT_REPO`, `REF_NOT_FOUND`,
  `GIT_FAILED`) are reported with their own Why/Fix by `mutate`, `audit`,
  `remediate` and `learn` as well. `check` and `lock` carry the code of a
  coded pipeline error as a field; it is no longer parsed back out of the
  message text.
- **Files and directories whose name starts with `..` are read** — a regular
  file such as `..x.spec.ts` or `..dir/a.ts` was taken for a path outside the
  root, so `check` did not scan it and `lock` could leave it out. Only a real
  `..` path segment (or a symlink that leaves the root) is outside.
- **Governance paths ignore letter case** — `specode.yaml`, the lock file,
  `.github/workflows/**`, `.gitattributes` and the preset / `--config` paths
  match whatever their case (`Specode.yaml`, `.GitHub/Workflows/x.yml`). On a
  case-sensitive filesystem a differently-cased sibling file is therefore
  treated as governance too. A risk-tier glob that matches only when case is
  ignored can raise a file's tier, never lower it.
- **Boundaries (TS/JS)** — path globs in `forbidImports` also apply to
  root-relative bare specifiers (`import x from 'src/adapters/git'`), and
  `process.getBuiltinModule('…')`, `module.require('…')`,
  `require.main.require('…')`, `require?.('…')` and `createRequire(…)('…')`
  are extracted as imports. Aliases are still not resolved — see
  *Boundaries* in the README.
- **Python escape hatches** — `# pyright: ignore` and
  `# pyright: ignore[rule]` (`type_bypass`), `pytest.mark.xfail` and
  `pytest.xfail(` (`test_skip`) are detected.
- **LLM prompts fit `llm.maxInputTokensPerCall`** — the diff is cut with the
  same token estimate the budget check uses, so a CJK- or emoji-heavy diff is
  no longer refused after truncation. `remediate` and `audit` send whole files
  (each capped at 20,000 characters): the files the violations cite come
  first, and as many are sent as fit `llm.maxInputTokensPerCall` and
  `llm.maxFilesPerCall`. A file that does not fit is left out entirely and
  cannot be edited in that call; when not even one file fits, the call is
  refused with `input_cap_exceeded`. Anthropic replies that contain `thinking`
  blocks are parsed correctly.
- **Escape-hatch detection: fewer false positives, fewer evasions** —
  division is no longer mistaken for a regex literal (and vice versa), and
  quotes inside JSX text no longer open a string. Newly detected:
  `(x as unknown) as T` (also as `export default (x as unknown) as T`,
  `<T>(x as unknown)` and split over three lines), `<T><unknown>v`, `any` as
  a tuple element, generic default (`<T = any[]>`) or conditional-type
  branch, the `x is any` predicate, `(it.skip)(…)`, `it.skip?.(…)`,
  `.skip.call` / `.apply` / `.bind`, `test.fixme(` / `it.fixme(`,
  `\u`-escaped identifiers, and a hatch split across added lines with up to
  three unchanged lines in between. The `{ skip: true }` test option is
  detected in every spelling — quoted, computed or escaped key, parentheses,
  a `<T>` cast, `as const` / `satisfies`, nested values, an inline spread, and
  an options object on a line of its own (one argument per line). No longer
  reported: `any` used as a variable name, `(opts.skip) (cb)()`, an
  options-like object in a `context` / `suite` / `bench` call without a
  literal title, and `{ only: 'x' }` after a call whose head is not in the
  diff.
- **Escape-hatch detection and test counting share one scan of test calls** —
  which calls are tests and which are disabled is decided once, so a test the
  detector treats as skipped is also not counted as live, and the reverse.
- **TS/JS scanner follows every reading of ambiguous syntax** — where a `/`
  may be division or a regex, a quote follows an identifier, or text sits
  between JSX tags, the scanner follows the readings side by side and hides
  only the characters every reading hides. Code after a string that directly
  follows a modifier (`static'//'`) and code after a URL or quote in JSX text
  is no longer hidden from detection. Scanning stays linear in the line
  length, also for very long lines.
- **Python boundary checks cover `from pkg import name`** — the imported
  name is checked as a possible submodule (`pkg.name`) — and imports
  continued over lines with a backslash.
- **`learn` proposals are valid YAML for any path** — a glob that contains
  `"`, a backslash or control characters is written as a correctly quoted
  scalar.
- **`learn` finds the git repository from the config file's directory**, not
  from the process working directory.
- **`remediate --base <ref>` re-checks the working tree** — the loop diffs the
  merge base against the working tree (uncommitted and untracked files
  included), so a fix it applied is visible to its next iteration; before,
  the re-check only saw commits and always ended `STUCK`. `check --base` is
  unchanged (`<base>...HEAD`).
- **`remediate` records every attempt and applies patches all-or-nothing** —
  once the LLM returned a patch, every outcome is recorded in
  `.specode/remediate.json`. A patch is validated first and applied to all
  of its files or to none: a failed write rolls the others back
  (`REMEDIATION_APPLY_FAILED`). Only edits to files that were actually sent
  to the model are accepted. When every remaining violation is on a file the
  loop may not edit (spec, governance, `.specode/` state, symlink) it stops
  as `STUCK` without calling the LLM and without consuming an attempt. The
  `output_truncated` fallback has its own Fix (raise
  `llm.maxOutputTokensPerCall`).
- **`audit` grounds LLM findings on the files that were sent** — a finding
  that cites a file left out of the prompt for size is dropped, as one citing
  an unknown file already was.
- **`evidence` dirty check** — only specode's own state files
  (`.specode/{evidence,remediate,audit,learn,mutation}.json` below the
  specode root) are exempt, not the whole `.specode/` directory; a rename or
  copy counts on both sides. The tree is checked again after the command ran:
  if a tracked file changed meanwhile, nothing is recorded
  (`EVIDENCE_TREE_CHANGED`). Test output written inside the repository must
  be git-ignored, or the next recording is refused with
  `EVIDENCE_DIRTY_WORKTREE`.
- **Decision Card publishing** — a card is recognised by its marker on the
  first line of the comment body, so a comment that merely quotes the marker
  is never edited or deleted. When the delete of a re-create fails (5xx or
  network error) the remaining card is overwritten in place instead of
  posting a second one (warning `CARD_DELETE_FAILED`: the card is current but
  GitHub sent no notification). Duplicate cards are removed on an in-place
  update too; ones that cannot be removed are reported with
  `CARD_DUPLICATE_REMAINS`.
- **A secondary rate limit without `retry-after` is `rate_limited`** — a 403
  whose body carries GitHub's rate-limit or abuse-detection message is no
  longer reported as `forbidden` (fork-PR advice), for the REST calls and for
  the review-thread GraphQL calls of `resolve-threads`
  (`GITHUB_RATE_LIMITED`).
- **Tier-0 auto-merge template is safe against concurrent runs and late
  pushes** — the workflow has a per-PR `concurrency` group, and
  `gh pr merge --auto` passes `--match-head-commit` with the checked head SHA,
  so auto-merge cannot be armed for a commit that was pushed after the gate
  ran. Existing repositories pick this up by copying the template
  (`src/templates/workflow.ts`, see the README); `specode init --factory
  --force` is not recommended for this, as it also rewrites `specode.yaml`,
  the other generated files and the lock file.
- **SHA-256 repositories** — 64-hex object ids are accepted by the
  `.specode/` report and state schemas (e.g. the mutation report), not only
  by the SHA checks.
- **Scores are not rounded up** — the Decision Card and `mutate` output no
  longer show a mutation score above the real value.
- **git cannot hang or mislead the CLI** — every git call runs with a pinned
  C locale (error classification reads untranslated messages) and a timeout.
- **Test-command timeouts always return** — `mutate` / `evidence` no longer
  wait on pipes held open by a grandchild that escaped the process group.
- **The card-creating POST is never re-sent blindly** — after a 5xx or a
  network error the request may already have landed, so only a throttle
  response is retried; this prevents duplicate cards.
- **Piped output no longer truncated at 64 KB** — the CLI set `process.exit()`
  while a piped stdout still had queued writes; it now sets `process.exitCode`.
- **`--json` contract is schema-validated** (`src/cli/json-schema.ts`): every
  document is parsed through a Zod schema before printing. Error documents carry
  `code`, `why`, `fix`, and the per-issue list for config errors; usage errors
  under `--json` are JSON too. `lock --json` adds `path`, `added`, `removed`,
  `changed`, `reason`; `card --json` adds `verdict`; `ci --json` adds `verdict`,
  `comment`, `baseRef`, `certifiedSha`, `warnings`. Every command exits 2 on
  errors (`init` used 1).
- **`ci` / `card` failures are coded** — missing/malformed event payloads
  (`EVENT_UNREADABLE` / `EVENT_INVALID`), shallow clones (`GIT_HISTORY_MISSING`,
  Fix: `fetch-depth: 0`), non-git directories, and unwritable job summaries no
  longer end as "unexpected error". An explicit `ci --base` now wins over the
  event's base SHA; an empty `GITHUB_REPOSITORY` no longer produces `/repos///`.
- **Comment posting never changes the verdict** — network errors, timeouts,
  401/404/422/5xx and non-JSON bodies degrade to the job summary plus a coded
  warning; 403 with an exhausted rate limit (and 429) is reported as rate-limited.
- **Card lookup** matches our own author (`SPECODE_BOT_LOGIN`, default
  `github-actions[bot]`), falls through when a PATCH is refused, follows Link
  pagination (capped; never posts a duplicate when the cap is hit). Labels and
  review threads are paginated too.
- **Decision Card escaping and size cap** — LLM text, paths, test names and
  violation text can no longer forge headings, markers, links or mentions;
  LLM-derived text is labelled; the card stays under 60,000 characters.
- **SHA discipline is real** — in CI the card certifies `pull_request.head.sha`
  and `SHA_MISMATCH` fires when the checked commit is neither that SHA nor the
  PR merge commit of it. A fresh card is never "STALE"; the *previous* card is
  relabelled STALE when a new commit is pushed. No HEAD commit → `unverified`.
  SHA-256 object ids are accepted.
- **Needs-intervention card** — when `.specode/remediate.json` shows the
  remediation circuit breaker tripped for the certified commit, the card says
  so (`stuck` verdict).
- **Generated workflows** — `issues: write` added, unused `checks: write`
  removed, `labeled`/`unlabeled` triggers, merge-queue gate diffs against
  `merge_group.base_sha`. `init` no longer overwrites an existing lock file
  without `--force`.
- **Argument parsing** — stray positionals and repeated value flags are
  rejected, global flags work before the command, `-v` works anywhere,
  `card --allow-spec-change` is accepted, `resolve-threads --token` warns.

### Security

- **`.specode/*.json` state and report files are never read or written
  through a symlink** — a PR could commit `.specode/remediate.json` as a link
  to a workflow file and have a command write "through" it. The file and
  every directory between it and the specode root must be real entries
  (the file a regular file). `audit`, `mutate`, `evidence` and `learn` stop
  with `STATE_FILE_UNSAFE` before doing any work (an I/O failure while
  writing is `STATE_FILE_UNWRITABLE`); `remediate` refuses to run the loop on
  a linked state file (`REMEDIATION_STUCK`) and never writes through one. The
  readers fail closed without stopping: for `check`, `card` and `ci` a refused evidence file counts as
  missing evidence and a refused mutation report as no report; for `ci` a
  refused `remediate.json` counts as an invalid state file (the card
  notifies); `gc` reports each refused file. All of them name the file in a
  `STATE_FILE_UNSAFE` warning or finding.
- **Test commands do not inherit specode's own secrets** — the command run
  by `mutate` and `evidence` is usually PR-controlled code, so `GITHUB_TOKEN`,
  `GH_TOKEN`, `ACTIONS_RUNTIME_TOKEN`, `ACTIONS_ID_TOKEN_REQUEST_TOKEN` and
  `SPECODE_LLM_API_KEY` are removed from its environment. Every other
  variable is passed on as before. A suite that needs one of them names it in
  `SPECODE_PASS_ENV` (comma-separated, e.g.
  `SPECODE_PASS_ENV=GITHUB_TOKEN,GH_TOKEN`).

### Fixed (independent adversarial audit — whitebox + blackbox + OSS gate)

- **Governance violations can no longer be defused by `mode: observe`** —
  a PR flipping its own `specode.yaml` to observe made the governance
  violation flagging that very edit non-blocking; with a `tier0` glob it
  could auto-merge arbitrary content. Unacknowledged governance violations
  now exit 1 regardless of `mode`.
- **`card --json` / `ci --json` emit valid JSON** — raw card markdown was
  appended after the JSON object, and `violations: []` was hard-coded even
  on failing diffs (agents saw a structurally clean report).
- **Diff parser no longer misreads hunk-body lines as file headers** — a
  removed `-- x` line produced `--- x` and an added `++ x` produced
  `+++ x`, dropping added lines or corrupting the file path (exempting
  the whole file from escape-hatch scanning). Hunk bodies are consumed
  per the declared `@@` counts.
- **Escape hatches are detected inside `${}` template interpolation and
  Python f-strings** — template literals were blanked wholesale, masking
  `as any` inside `${…}` and `cast(Any, …)` inside `f"{…}"`.
- **Spec-lock manifest dedupe is order-independent** — `toPosixPath`
  normalizes `./a` and `a` to one key; the first-occurrence dedupe
  depended on input ordering (intermittent PBT failure).
- **CLI UX edges** — non-git directories surface one actionable line
  instead of ~130 lines of git usage; `specode ci --base/--no-llm/
  --allow-spec-change` options work (were rejected by the strict parser);
  GitHub API fetches get a 15s timeout; `init` on a nonexistent directory
  errors with a Fix hint; generated `tier0` globs only cover existing
  paths (fresh `init` output was flagged by `gc` as dead globs); `lock`
  at 0 spec files prints a specPaths hint.
- **Dogfooding** — own CI now runs `specode check` against the PR base
  with a minimal `permissions:` block.

## [0.9.0] — 2026-11-26

Phase 3 first half: the self-improving factory — learn from incidents and
sweep entropy before it hides real violations.

### Added

- **`specode learn`** — Harness-Gap Loop (deep path). Scans `git log` for
  revert/hotfix incidents, maps touched files to harness coverage, and emits
  prevention proposals: `promote_tier2` for paths no tier2/boundary rule
  covers, `spec_gap` for spec-covered files that still shipped a bug. The
  report persists to `.specode/learn.json` bound to HEAD. Advisory (exit 0).
- **`specode gc`** — entropy sweep (deep path). Flags dead globs in
  `specPaths`/`riskTiers`/`boundaries`, a missing or stale spec-lock
  manifest, `.specode/*` state bound to old SHAs, leftover remediation
  attempts, and orphan evidence kinds (`GC_ENTROPY`). Read-only — exits 1
  in `enforce`, 0 in `observe`.
- **Presets & plugin API** — `presets: ["node-service", "./team.yaml"]`
  merges named config fragments under user config (arrays union, scalars
  user-wins). Builtins: `node-service`, `python-lib`, `github-action`. File
  presets are strict-schema fragments — org-shipped plugins, no code loading.

## [0.3.0] — 2026-11-26

Phase 2 complete: autonomous remediation loop and the zero-revert factory
templates. All additions are additive-only — a v0.1 config keeps working
unmodified (regression-tested in `tests/specs/compat-v01.spec.ts`).

### Added

- **`specode audit`** — heterogeneous-model second opinion (deep path).
  Deterministic findings from real violations when no LLM key is configured;
  `generateAuditReview` (fetch, 15s timeout, Zod-validated) when it is.
  Findings persist to `.specode/audit.json` bound to HEAD.
- **`specode remediate`** — bounded auto-remediation loop. Per iteration the
  pipeline re-runs, the LLM proposes verbatim exact-match edits, and only
  non-spec edits are applied. Circuit breakers: `remediation.maxAttempts`
  (default 3, hard max 5), and the same violation signature twice in a row
  escalates as `REMEDIATION_STUCK`. Attempts persist in
  `.specode/remediate.json`; edits targeting spec files are rejected as
  `REMEDIATION_SCOPE_VIOLATION` before application.
- **`specode resolve-threads`** — resolves outdated review threads authored
  by `factory.botLogins` via GitHub GraphQL; human threads are never touched.
- **`init --factory`** — writes merge-queue (`merge_group`), bot-thread
  auto-resolve, and tier-0 auto-merge workflow templates plus a `factory`
  config section (`tier0AutoMerge`, `botLogins`).
- **Config** — `remediation.maxAttempts/maxEditsPerRun`, `factory.tier0AutoMerge/botLogins`
  (all optional; strict schema unchanged).

## [0.2.0] — 2026-11-26

Structural enforcement, test-strength, and runtime-evidence gates (deep paths
kept out of the <200ms fast path).

### Added

- **Layer boundary sensor** — `boundaries` config rules (`name`, `from`,
  `forbidImports`, `adr`) detect forbidden imports in changed files
  (`BOUNDARY_VIOLATION`), covering TS `import`/`export…from`/`require`/
  dynamic `import()` and Python `import`/`from`, with comment/string masking.
  `check --all` scans the full tree.
- **`specode mutate`** — diff-scoped mutation testing on changed spec/tier2
  files only (deep path). Five minimal mutant kinds (comparison, logical,
  boolean, ±1 boundary, return-deletion), deterministic selection capped by
  `mutation.maxMutantsPerPr`, per-mutant timeout + global budget, guaranteed
  worktree restore on signals. Reports `.specode/mutation.json`; survivors
  carry fix hints.
- **`specode evidence`** — records SHA-tied runtime evidence
  (`.specode/evidence.json`, one record per kind). `evidence.required` kinds
  must exist, pass, and match HEAD or `check` fails with `EVIDENCE_MISSING` /
  `EVIDENCE_FAILED` / `EVIDENCE_STALE`.
- **Decision Card** — "Architecture boundaries", "Mutation score", and
  "Runtime evidence" rows in the machine-verification table.
- **`JsonReport`** — additive `survivors` and `reportPath` fields for
  `--json` consumers.

## [0.1.0-rc1] — 2026-11-26

Initial internal milestone (never published on its own).

### Added

- **Spec Lock** — SHA-256 manifest (`.specode.lock.json`) over `specPaths`;
  detects modified/deleted spec files and test-count decreases; new spec files
  reported as informational; `spec-change-approved` acknowledges violations.
- **Escape-hatch detection** — added-line-only scanning for TypeScript and Python
  (`: any`, `as any`, `as unknown as`, `@ts-*`, `eslint-disable`, `biome-ignore`,
  `.skip(`/`.only(`, `# type: ignore`, `# noqa`, `# pylint: disable`,
  `pytest.mark.skip`, `pytest.skip(`) with comment/string masking; directive
  comments are only flagged at comment start, matching real linter semantics.
- **Risk tiers** — `tier2` > `tier1` > `tier0` per changed file via glob config;
  order-invariant and monotone (PBT-verified).
- **SHA discipline** — every check/card bound to the exact HEAD SHA; stale-card
  detection via the `specode:decision-card:v1` HTML marker.
- **Decision Cards** — deterministic Markdown review summaries; optional LLM
  reverse-spec with mechanical citation verification and graceful fallback
  (missing key / HTTP error / 15s timeout / malformed JSON).
- **CLI** — `init` (greenfield + brownfield auto-detection), `lock`, `check`,
  `card`, `ci`; `--json` output on `check`/`lock`/`card`; exit codes 0/1/2.
- **GitHub integration** — `specode ci` upserts a single canonical Decision Card
  comment per PR (no comment spam), retries 429/5xx with backoff, and degrades
  safely to the job summary on forked PRs (403).
- **Agent skills** — `specode-frame`, `specode-spec`, `specode-impl`,
  `specode-audit` deployed to `.agents/skills/` by `init --with-skills`.
- **CI template** — copy-paste `pull_request` workflow with `concurrency`
  cancellation and minimal permissions.
- **Architecture enforcement** — `tests/arch/` blocks domain-layer I/O and
  dangerous constructs (`eval`, `shell: true`, `any`, `@ts-ignore`, …) in source.
- Single-file esbuild bundle (`dist/cli.js`, ~241KB) with 3 runtime deps only.

### Performance

- `specode check` p95 ≈ 109ms on a 100-file / 10,000-added-line synthetic diff
  (budget: < 200ms).
