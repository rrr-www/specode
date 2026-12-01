# specode demo — learn the core loop in five minutes

This directory is a hands-on tour of specode, written by `specode init --example`.
Everything here is safe to delete (step 5 says how). Nothing in this tour
touches code outside `specode-demo/`.

You already have:

- `calculator.ts` — a tiny implementation, with one deliberate spec gap
- `calculator.spec.ts` — the spec that pins its behavior (ordinary tests, no special syntax)
- a `specode.yaml` whose `specPaths` covers the demo spec, and a lock
  (`.specode.lock.json`) that already pins the spec file

## 1. See a green baseline

```bash
specode check
```

Everything passes: the spec files match their locked content and no escape
hatches are present. This is the state you want to keep.

## 2. Try to weaken the spec — and get caught

Open `calculator.spec.ts` and change any expectation (for example make
`add(2, 3)` expect `6`), or just append a comment. Then:

```bash
specode check
```

`SPEC_LOCK_VIOLATION` — read the output. Every violation names what was
detected, *why* it matters, and the single *fix* action. The spec is the
contract: you cannot edit it silently, even in a comment.

Now choose how the story ends:

- the edit was a mistake → restore the file (`git checkout -- specode-demo/`)
  and `specode check` is green again
- the edit was an *intended* spec change → re-lock with an audit trail:
  `specode lock --reason "correct the addition expectation"`, then commit the lock
  together with the spec

That second path is the whole governance model: spec changes are allowed,
but they are always explicit, reasoned, and reviewable in the PR.

## 3. Introduce an escape hatch — and get caught

Create `src/demo-hatch.ts` (or add a line to `calculator.ts`):

```ts
export const answer = "42" as any;
```

In a Python project the equivalent is a `# type: ignore` comment in any `.py` file.

```bash
specode check
```

`ESCAPE_HATCH` — `: any` (and its cousins) bypass the type system, so the
spec cannot trust what it cannot see. Remove the line; the check is green again.

## 4. Close the spec gap yourself

`divide()` never says what happens at zero. That is a real specification
gap — the kind reviewers argue about because nobody wrote the decision down.

1. Decide: should `divide(1, 0)` throw, return `Infinity`, something else?
2. Write your decision as a test in `calculator.spec.ts` and fix the
   implementation to match.
3. `specode lock --reason "pin divide-by-zero behavior"` — the decision is
   now part of the contract, and weakening it later requires the same
   explicit re-lock you just did.

## 5. Clean up

```bash
rm -rf specode-demo
```

Then remove the `specode-demo/` glob from `specPaths` in `specode.yaml` and run
`specode lock --reason "remove the demo"`. (If you forget the glob,
`specode gc` will flag it as dead — one more safety net you have now seen.)

## Where next

- `specode help check` — every option of the fast path
- `docs/ja/getting-started` (or the English docs) — wire `check` into CI
  so the gate runs on every PR
