export const SPECODE_SPEC_SKILL = `---
name: specode-spec
description: Write types, invariants, and executable spec tests BEFORE implementation, then lock them with specode lock. Use after specode-frame.
---

# specode-spec

Spec-first: the spec is executable and locked — write it before logic.

## Steps
1. Define/adjust domain types and invariants the change must preserve.
2. Write spec tests under \`specPaths\` FIRST (normal + edge + failure cases). They may reference not-yet-existing behavior.
3. Run the tests — confirm new spec tests fail for the right reason.
4. Run \`specode lock --reason "<why>"\` to update \`.specode.lock.json\`.
5. Commit spec + lock together with a message explaining intent.

## Rules
- Never weaken or delete existing spec tests to make a change pass.
- If an existing spec genuinely changes, say so explicitly in the PR description.
- Do NOT implement production logic in this step.
`;
