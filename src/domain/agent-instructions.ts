/**
 * Merge specode's guardrail block into an agent instruction file
 * (`specode init --with-instructions`). Agents without a native hook API
 * (Devin, Cursor, Codex, Gemini, Copilot, …) read instruction files, so the
 * block tells them to run `specode check` and never weaken specs.
 *
 * Pure module: text in, text out. The block is marker-delimited so a re-run
 * is idempotent and a stale block updates in place; everything outside the
 * markers is preserved byte-for-byte, and a file whose markers are
 * unbalanced is refused rather than guessed at.
 */

const MARKER_OPEN = /<!-- specode:agent-instructions:v\d+ -->/;
const MARKER_CLOSE = '<!-- /specode:agent-instructions -->';

export const AGENT_INSTRUCTION_BLOCK = `<!-- specode:agent-instructions:v1 -->
## specode guardrails

This repository uses specode: specs (tests, this file, the config) are locked, and spec-weakening changes are rejected.

- Before finishing any change, run \`specode check\` (or \`npx --no-install specode check\`) and fix every reported violation.
- Never make a check pass by editing spec files (the \`specPaths\` in specode.yaml), .specode.lock.json, specode.yaml, or .github/workflows/**.
- Never add escape hatches: \`: any\`, \`as any\`, \`as unknown as\`, \`@ts-ignore\`, \`@ts-expect-error\`, \`eslint-disable\`, \`.skip(\`, \`.only(\`.
- To change a spec intentionally, get human approval first, then run \`specode lock --reason "<why>"\`.
- Before opening a PR, run \`specode check --base <base>\`; the PR's Decision Card comment lists any violations.
<!-- /specode:agent-instructions -->`;

/** Instruction files agents read, in the order they are checked. */
export const AGENT_INSTRUCTION_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.github/copilot-instructions.md',
] as const;

export type InstructionsMerge =
  | { readonly kind: 'created' | 'merged' | 'updated'; readonly content: string }
  | { readonly kind: 'present' }
  | { readonly kind: 'invalid'; readonly reason: string };

/**
 * `existing` is the current file content, or null when there is no file.
 * The block replaces the region between its markers; without markers it is
 * appended after the existing text, which keeps every byte.
 */
export function mergeAgentInstructions(existing: string | null): InstructionsMerge {
  if (existing === null) return { kind: 'created', content: `${AGENT_INSTRUCTION_BLOCK}\n` };
  const opens = [...existing.matchAll(new RegExp(MARKER_OPEN.source, 'g'))];
  const closeAt = existing.indexOf(MARKER_CLOSE);
  if (opens.length === 0 && closeAt === -1) {
    const sep = existing === '' ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
    return { kind: 'merged', content: `${existing}${sep}${AGENT_INSTRUCTION_BLOCK}\n` };
  }
  const open = opens[0];
  if (opens.length !== 1 || open === undefined || closeAt <= open.index) {
    return { kind: 'invalid', reason: 'unbalanced specode:agent-instructions markers' };
  }
  const region = existing.slice(open.index, closeAt + MARKER_CLOSE.length);
  if (region === AGENT_INSTRUCTION_BLOCK) return { kind: 'present' };
  return { kind: 'updated', content: existing.slice(0, open.index) + AGENT_INSTRUCTION_BLOCK + existing.slice(closeAt + MARKER_CLOSE.length) };
}
