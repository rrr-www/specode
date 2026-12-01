# Contributing to specode

Thanks for your interest! `specode` holds itself to the same rules it enforces —
please read [AGENTS.md](./AGENTS.md) first; it is the engineering constitution.

## Setup

```bash
npm install
npm run build
node dist/cli.js --help
```

Inside this repository the `specode` binary is `node dist/cli.js` — wherever
docs and skills say `specode <command>` (`specode check --json`,
`specode lock --reason …`), run `node dist/cli.js <command>`, and rebuild after
editing `src/` so the bundle is not stale.

## Mandatory workflow (spec-first)

1. **Spec before implementation.** Domain changes start in `tests/specs/` —
   Zod schemas, types, edge cases, and `fast-check` property tests where invariants
   exist (determinism, ordering invariance, monotonicity).
2. **Never weaken specs to make CI pass.** If a spec genuinely changes, say why
   explicitly in the PR description.
3. **Verify before reporting done.** One command runs the whole gate — it must
   pass with zero warnings:

   ```bash
   npm run verify   # = the commands below, in order
   ```

   `verify` expands to (run them individually to iterate on a failure):

   ```bash
   npm run typecheck
   npm run test:arch
   npm run test:coverage   # full suite incl. e2e; src/domain/ coverage ≥ 95% lines & branches
   npm run build           # includes <640KB bundle-size check
   ```

   `npm test` runs the same suite without coverage — use it for quick
   iteration, `npm run verify` before opening a PR.

## Invariants that CI enforces

- Runtime dependencies stay at exactly 3: `zod`, `yaml`, `picomatch`.
- `src/domain/` is pure: no `node:*` imports, no adapters/cli imports, no I/O,
  no `Date.now()`/`Math.random()` (`tests/arch/boundary.test.ts`).
- No escape hatches anywhere in `src/`: `: any`, `as any`, `as unknown as`,
  `@ts-ignore`, `eval(`, `new Function`, `shell: true`, non-`execFile` `exec(` —
  all scanned by `tests/arch/security.test.ts`.
- `git` goes through `execFile('git', args, { shell: false })` only.
- All external input (YAML, GitHub API, LLM JSON) is validated with Zod.

## Project layout

[ARCHITECTURE.md](./ARCHITECTURE.md) is the full map (layers, domain module
families, a check run end to end). The short version:

- `src/domain/` — pure business logic (source of truth)
- `src/adapters/` — thin I/O (`fs`, `git`, `llm`, `github`)
- `src/cli/` — commands, formatting, `--json` output
- `tests/specs/` — executable specs + PBT
- `tests/arch/` — architecture/security enforcement
- `tests/golden/` — Decision Card snapshots
- `tests/e2e/` — CLI end-to-end in temp git repos
- `scripts/bench.mjs` — performance benchmark (p95 < 200ms)

```mermaid
flowchart LR
  cli["src/cli/<br/>commands · output · --json"]
  ad["src/adapters/<br/>thin I/O: fs · git · llm · github"]
  dom["src/domain/<br/>pure logic — no I/O,<br/>no Date.now()"]
  cli --> ad --> dom
  cli --> dom
  specs["tests/specs/<br/>executable specs + PBT"] -.->|pins behavior| dom
  arch["tests/arch/<br/>boundary & security checks"] -.->|enforces purity| dom
```

## PR checklist

- [ ] Spec tests written/updated before implementation
- [ ] `specode check` passes on the PR (our own CI runs it)
- [ ] Decision Card reviewed — no unverified citations
- [ ] No new runtime dependencies

## Releasing (maintainers)

Releases publish to npm through **trusted publishing** (OIDC) from
`.github/workflows/publish.yml` — no npm token is stored in this repository.

The trusted publisher is registered on npmjs.com (package settings →
*Trusted Publishers*, or `npm trust list specode`):

- Publisher: GitHub Actions
- Organization/user: `rrr-www`, repository: `specode` — if the repo is ever
  renamed or transferred, update the npm trust entry too (`npm trust github` /
  `npm trust revoke`); OIDC claims follow the real repo name
- Workflow filename: `publish.yml`
- Allowed actions: `npm publish` must be enabled. New trusted publishers may
  allow only `npm stage publish` by default, which cannot run this workflow's
  direct `npm publish --provenance` step.

Before the first release after the repository moved or was renamed, verify
the npm-side trust once by hand — no test can see it:

```bash
npm trust list specode   # must list publish.yml for rrr-www/specode with publish allowed
```

To cut a release, open a release PR instead of pushing `main` directly:

```bash
git switch main
git pull origin main
git switch -c release/vX.Y.Z
npm version patch --no-git-tag-version   # or minor/major — choose the command that produces X.Y.Z
# Update src/version.ts to the same X.Y.Z, then commit the version files.
git add package.json package-lock.json src/version.ts
git commit -m "chore: release vX.Y.Z"
git push -u origin release/vX.Y.Z
```

Open the release PR and merge it. After the merge, tag the exact merge commit
and push only the tag:

```bash
git switch main
git pull origin main
git tag vX.Y.Z <merge-commit>
git push origin refs/tags/vX.Y.Z
```

The workflow verifies the tag matches `package.json`, re-runs the full
verification suite, then publishes with a provenance attestation. Manual
re-runs of an existing tag are possible via *Actions → publish → Run workflow*:
select the tag itself under *Use workflow from*. Runs started from a branch are
rejected so the checked-out build commit and the provenance commit match.

## Reporting issues

Bugs and false positives (especially escape-hatch detection) are welcome — please
include a minimal diff that reproduces the problem.
