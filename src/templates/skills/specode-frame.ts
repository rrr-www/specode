export const SPECODE_FRAME_SKILL = `---
name: specode-frame
description: Frame a change request into purpose, non-goals, and risk tier before writing specs or code. Use at the start of any feature/fix in a specode-managed repo.
---

# specode-frame

Turn a vague change request into a framed spec intent.

## Steps
1. Read \`specode.yaml\` — note \`mode\`, \`specPaths\`, and \`riskTiers\`.
2. Restate the goal in one paragraph: observable behavior change only.
3. List explicit non-goals (what this change must NOT touch).
4. Map the files you expect to touch to risk tiers from \`riskTiers\`.
   - tier2 areas → you MUST surface them in the PR description and get human sign-off.
5. Decide which spec file(s) under \`specPaths\` will express the change.

## Output
A short framing block: Goal / Non-goals / Expected files / Risk tier.
Stop here — hand off to the specode-spec skill.
`;
