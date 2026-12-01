# 1. specode concepts and terms

[Back to the index](./README.md) | Next: [2. Getting started with specode](./getting-started.md)

This page explains what problem specode solves and the words used throughout the documentation.
Skim it before running any commands — everything else will make sense faster.

## What specode does

In one sentence: **it automatically watches for specs — tests, types, and the like — being quietly weakened.**

Correctness is guarded by tests and type definitions. But under deadline pressure,
shortcuts creep in:

- A test fails, so the test itself gets rewritten until it passes
- `any` or `@ts-ignore` gets added to silence a type error
- `.skip` gets attached to a failing test so it never runs

When AI writes the code, these changes happen even more often — and reviewers miss them.
specode finds such changes **mechanically, against the same criteria every time**, and reports them.

```mermaid
flowchart LR
  a["Change code"] --> b["specode check"]
  b -->|No problem| c["Keep going"]
  b -->|Spec weakened| d["Show where, why, and how to fix"]
  d --> a
```

## The three core mechanisms

### Spec Lock

The contents of files you want to protect — test files, for example — are recorded and compared
on every run for silent changes.

Think of it as **sealing an important document and checking that the seal is unbroken each time**.
The record lives in `.specode.lock.json`. If the contents change, a file is deleted, or the test
count goes down, it is reported as a violation.

```mermaid
flowchart LR
  subgraph specs["Protected files (specPaths)"]
    t1["tests/price.spec.ts"]
    t2["src/types.ts"]
  end
  t1 --> h["Content hash<br/>+ test count"]
  t2 --> h
  h --> lf[".specode.lock.json"]
  lf --> cmp{"Compared on every check"}
  cmp -->|Match| ok["No problem"]
  cmp -->|Changed / deleted / fewer tests| vio["SPEC_LOCK_VIOLATION"]
```

Changing a spec is not forbidden. When you intend to change one, you regenerate the lock and a
human approves it. specode's principle: **every spec change is deliberate and visible.**

When a spec file does change, specode also looks for **spec-weakening signals**, regardless of
approval. These are edits that keep the test count the same while checking less — three kinds:

- Assertions removed: the file contains fewer assertions than before
- Matcher weakened: a check on the same target got weaker (`toEqual` → `toBeDefined`, `==` → a bare boolean `assert`, etc.)
- Expected value changed: only the expected literal was rewritten (`toBe(4)` → `toBe(5)`, etc.)

Comments and string contents are not counted, and line moves or re-indents raise no signal.
Signals are advisory — never a violation, and they never change the exit code. They print after
the `check` result, appear in `check --json` as the optional `specWeakening` field, and get their
own section in the Decision Card. Relocked changes can be reviewed this way too.

### Escape-hatch detection

Finds bypasses of the checker: `any`, `@ts-ignore`, `eslint-disable`, `.skip(`, and similar.

Only **lines added in this change** are inspected. Pre-existing `any`s are not flagged, so you
can adopt specode in a large project without drowning in findings on day one.

```mermaid
flowchart TB
  subgraph diff["This change (diff)"]
    del["Deleted lines"] -.->|Ignored| skip["Not reported"]
    keep["Unchanged existing lines<br/>(an old any, etc.)"] -.->|Ignored| skip
    add["Added lines"] --> scan["Scan for escape hatches"]
    scan --> hit{"any, .skip(, etc.?"}
    hit -->|None| ok["No problem"]
    hit -->|Found| vio["ESCAPE_HATCH"]
  end
```

### Decision Card

The check result summarized into a single PR comment, designed so a reviewer can grasp
"what changed in this PR and what is wrong" in about 30 seconds.

## Glossary

| Term | Meaning |
| --- | --- |
| Spec | A contract the program must keep. In specode this mainly means test files and type definitions |
| Spec file | A file protected by the lock. Listed in `specPaths` in `specode.yaml` |
| Lock / relock | Recording spec-file contents in `.specode.lock.json`. Regenerate it when a spec changes intentionally (relock) |
| Escape hatch | A construct that disables the type checker, a linter, or a test (`any`, `@ts-ignore`, `.skip(`, etc.) |
| Diff | The difference between before and after a change. specode inspects what changed using the git diff |
| Base | The branch or commit the diff is computed against, e.g. `--base main` |
| Violation | A problem specode found. Comes with a machine code (e.g. `ESCAPE_HATCH`), a location, a Why, and a Fix |
| Risk tier | How important a changed file is: `tier2` (most critical), `tier1`, `tier0` (docs, etc.) |
| Mode | `observe` (report but never block) or `enforce` (block on violations) |
| Governance file | specode's own contract: `specode.yaml`, `.specode.lock.json`, `.github/workflows/`, `.github/actions/`, `action.yml`, `CODEOWNERS`, etc. Changes always require approval |
| Approval (`spec-change-approved`) | The PR label marking that a human approved a spec change |
| Greenfield / Brownfield | A project you are starting fresh / a project that already exists |
| CI | Automation that runs checks on every push or PR, such as GitHub Actions |
| SHA | The ID attached to each git commit. specode records which commit a result was computed for |
| LLM | Large language model (AI). Optional features only — specode works without it |
| Fast Path / Deep Path | The light, always-fast check (`check`) / heavier verification that takes time (`mutate`, etc.) |

## Important properties

- **Fast**: `check` usually finishes in under 0.2 seconds and never touches the network.
- **Deterministic**: the same input always produces the same output. LLM-powered features fall back to normal output automatically when unavailable.
- **Actionable**: every violation comes with a Why (why it is a problem) and a Fix.
- **Bilingual**: messages render in Japanese or English depending on the OS locale or `language:` in `specode.yaml`.
- **No retroactive blame**: only this change is inspected.

Next, try it hands-on in [2. Getting started with specode](./getting-started.md).
