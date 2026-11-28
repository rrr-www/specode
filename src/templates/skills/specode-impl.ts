export const SPECODE_IMPL_SKILL = `---
name: specode-impl
description: Implement the change while keeping the spec lock intact; iterate until specode check --json passes. Use after specode-spec.
---

# specode-impl

Implement against the locked spec.

## Steps
1. Implement the minimum code that satisfies the spec tests.
2. Run \`specode check --json\` after each meaningful edit.
3. Iterate until exit code 0 (or violations are all \`acknowledged\`).

## Rules
- ZERO escape hatches: no \`: any\`, \`as any\`, \`as unknown as\`, \`@ts-ignore\`, \`@ts-expect-error\`, \`eslint-disable\`, \`.skip(\`, \`.only(\`, \`# type: ignore\`, \`# noqa\`, \`@pytest.mark.skip\`.
- If the spec itself must change, go back to the specode-spec skill — do not edit spec files silently.
- Keep the diff minimal and focused on the framed non-goals.
`;
