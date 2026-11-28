export const SPECODE_AUDIT_SKILL = `---
name: specode-audit
description: Independently audit a diff for spec gaps, hard-coded tests, hidden side effects, and false-positive-prone checks. Use before opening or merging a PR.
---

# specode-audit

Adversarial review, independent of the implementation session.

## Steps
1. Run \`git diff <base>...HEAD\` and \`specode check --json\`.
2. Look for: tests written to match the implementation (decision-hardcoding),
   uncovered edge cases, spec files touched without a lock update,
   escape-hatch-shaped code that evades detection (comments/strings), and
   swallowed errors.
3. Report findings ONLY as: file:line — issue — concrete fix. No rewrites.

## Output
A bullet list of findings, or "no findings" with residual risks noted.
`;
