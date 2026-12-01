# 2. Getting started with specode (tutorial)

[Back to the index](./README.md) | Previous: [1. Concepts and terms](./concepts.md) | Next: [3. Usage guide](./guide.md)

Build a small sample project and watch specode find a problem, then fix it.
The whole thing takes about 10 minutes.

> **Short on time?** Running `specode init --example` in an empty git repository writes
> an annotated demo (`specode-demo/`) that walks through the same ideas — follow the
> generated `specode-demo/README.md`. The steps below are the slower, hands-on version
> where you build every file yourself.

## What this tutorial covers

1. Install specode
2. Create a sample project and set specode up
3. Write `any` on purpose and let specode catch it
4. Quietly rewrite a test and let specode catch it
5. Change a spec through the correct procedure

```mermaid
flowchart LR
  s1["Step 1<br/>Install"] --> s2["Step 2<br/>Create sample"]
  s2 --> s3["Step 3<br/>specode init"]
  s3 --> s4["Step 4<br/>`any` detected → fix"]
  s4 --> s5["Step 5<br/>Test tampering detected"]
  s5 --> s6["Step 6<br/>lock --reason<br/>+ human approval"]
```

## Prerequisites

- **Node.js 22 or later**: run `node --version` in a terminal — `v22` or higher is fine.
- **git**: check with `git --version`.

## Step 1: Install

```bash
npm i -g specode
specode --version
```

If a version number prints, installation worked. Note that the npm package is `specode` and the command is `specode` as well.

> If you do not want a global install, replace `specode` with `npx -y specode` in every command below.

### Output language

When the OS language is Japanese, specode messages are automatically Japanese.
The examples below show English output. To force a language in one terminal:

```bash
export SPECODE_LANG=en
```

## Step 2: Create the sample project

Create a working folder and make it a git repository.

```bash
mkdir specode-tutorial && cd specode-tutorial
git init -b main
mkdir src tests
```

Create a function that computes a tax-inclusive price, and its test.

`src/price.ts`:

```ts
export function withTax(price: number): number {
  return Math.round(price * 1.1);
}
```

`tests/price.spec.ts`:

```ts
import { test, expect } from 'vitest';
import { withTax } from '../src/price';

test('100 yen is 110 yen with tax', () => {
  expect(withTax(100)).toBe(110);
});
```

> This tutorial never actually runs the tests, so you do not need to install vitest.

Make the first commit.

```bash
git add -A
git commit -m "first commit"
```

## Step 3: Set up specode

```bash
specode init --greenfield
```

You will see:

```text
✓ initialized specode (greenfield mode)
  + specode.yaml
  + .agents/skills/specode-frame/SKILL.md
  + .agents/skills/specode-spec/SKILL.md
  + .agents/skills/specode-impl/SKILL.md
  + .agents/skills/specode-audit/SKILL.md
  + .specode.lock.json

Next: run specode check (specs are already locked — re-run specode lock after adding spec files)
```

The files created:

| File | Role |
| --- | --- |
| `specode.yaml` | The configuration file — which files to protect, and more |
| `.specode.lock.json` | The "lock" recording the contents of the test file (`tests/price.spec.ts`) |
| `.agents/skills/` | Playbooks for AI agents — you can ignore them for now (`--no-skills` skips them) |

Open `specode.yaml` and you will see `tests/**` under `specPaths`.
That means "protect the contents of the `tests` folder as specs."

To make the whole team see one language, add `language: en` (or `ja`) at the end of
`specode.yaml` here — the tutorial works without it.

Commit the new files too.

```bash
git add -A
git commit -m "chore: add specode"
```

## Step 4: Let it catch an escape hatch

Create a new branch and add a discount function — with `any` on purpose.

```bash
git switch -c feature/discount
```

Append this at the end of `src/price.ts`, separated by one blank line:

```ts
export function discount(price: any) {
  return price * 0.9;
}
```

Save, then check.

```bash
specode check
```

```text
✖ specode check — 1 violation [tier tier1, 15ms]

✖ ESCAPE_HATCH  src/price.ts:5
  Code: export function discount(price: any) {
  Detected: Escape hatch `: any` added in src/price.ts
  Why: It weakens the type system and hides defects the spec cannot see.
  Fix: Give the value a precise type (or `unknown` plus narrowing) instead of bypassing the checker.
```

(The elapsed-time number varies a little by environment.)

How to read the output:

| Part | Meaning | In this example |
| --- | --- | --- |
| `ESCAPE_HATCH` | Machine code for the kind of violation | An escape hatch was used |
| `src/price.ts:5` | Location (file:line) | Line 5 of `src/price.ts` |
| `Code` | The offending line | The first line of the function you added |
| `Detected` | What was found | `: any` was added |
| `Why` | Why it is a problem | It weakens the type system and hides defects |
| `Fix` | How to fix it | Give the value a precise type |

Follow the Fix: change `price: any` to `price: number` and run again.

```bash
specode check
```

```text
✓ specode check passed — tier tier1, 1 file, 11ms
```

Passed. Commit it.

```bash
git commit -am "feat: add discount"
```

### Before vs. after committing

One important point: a bare `specode check` inspects **only uncommitted changes**.
Once you commit, nothing is left to inspect, so it finds nothing.

To inspect committed changes as a whole, name a base to compare against:

```bash
specode check --base main
```

This checks "every change made on this branch since it diverged from `main`."
Running this before opening a PR is recommended.

| Command | What it inspects | When to use |
| --- | --- | --- |
| `specode check` | Uncommitted changes (including newly created files) | Frequently, while working |
| `specode check --base main` | Commits since diverging from `main` | Before a PR, in CI |

Either way, whether spec files still match the lock is verified every run.

## Step 5: Let it catch a test rewrite

Next, quietly change the test itself. In `tests/price.spec.ts`, change `toBe(110)` to `toBe(111)` and commit.

```bash
git commit -am "test: change expected value"
specode check --base main
```

```text
✖ specode check — 1 violation [tier tier2, 11ms]

✖ SPEC_LOCK_VIOLATION  tests/price.spec.ts
  Detected: Locked spec file changed: tests/price.spec.ts (content hash mismatch)
  Why: Spec files are the contract: silent edits erode the link between code and spec. An intended spec change needs a re-lock (`specode lock --reason "<why>"`) acknowledged with `--allow-spec-change` (CI derives the flag from the `spec-change-approved` label).
  Fix: Restore tests/price.spec.ts to its locked content — or, for an intended spec change, re-lock with `specode lock --reason "<why>"` and re-run with --allow-spec-change.
```

It reports that the content no longer matches the lock. If the change was accidental,
restoring it as the Fix says ends the matter.

If the change was intended, the Why explains the path: regenerate the lock and get approval.
The next step walks through that procedure.

## Step 6: Change a spec the correct way

To change a spec, **regenerate the lock** and **get a human's approval**. A reason is
required every time you relock.

```bash
specode lock --reason "change tax-inclusive rounding"
git commit -am "chore: relock specs"
```

```text
✓ .specode.lock.json written — 1 spec file, 1 test (+0 / -0 / ~1)
```

"~1" means one file's contents changed. Check once more:

```bash
specode check --base main
```

```text
✖ specode check — 1 violation [tier tier2, 16ms]

✖ SPEC_LOCK_VIOLATION  .specode.lock.json
  Detected: Governance file changed: .specode.lock.json
  Why: specode.yaml, its preset files, .specode.lock.json, .gitattributes, CI workflows and actions, and CODEOWNERS are the harness contract — a PR that edits, renames or deletes them can silently weaken or forge every other check.
  Fix: Re-run with `--allow-spec-change` to acknowledge an intended governance change (CI derives the flag from the `spec-change-approved` label after human review).
```

This time the lock file itself is flagged. Because the lock file *is* specode's contract,
**regenerating it also requires human verification** — so an AI cannot slip through by
relocking on its own.

On GitHub, approval means a reviewer adds the `spec-change-approved` label to the PR.
To preview the "approved" outcome locally, pass `--allow-spec-change`:

```bash
specode check --base main --allow-spec-change
```

```text
✓ specode check passed — tier tier2, 3 files, 15ms
```

```mermaid
flowchart LR
  a["Edit a spec file"] --> b["specode lock --reason"]
  b --> c["Open a PR"]
  c --> d["Reviewer checks"]
  d --> e["Add the spec-change-approved<br/>label"]
  e --> f["Pass"]
```

## Well done

In this tutorial you:

- Installed specode with `specode init` and locked spec files
- Caught an escape hatch (`any`) with `specode check` and fixed it per the Fix
- Used `check` before committing and `check --base main` after
- Saw test tampering caught by the lock
- Changed a spec with `specode lock --reason` plus human approval

## Read next

- Adopt specode in an existing project → [3. Usage guide](./guide.md)
- Check PRs automatically → [4. Using GitHub Actions](./github-actions.md)
- Change settings → [6. Configuration reference](./configuration.md)
