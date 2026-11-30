/**
 * `specode init --with-instructions`: merge the specode guardrail block into
 * the repository's agent instruction files. Agents without a native hook
 * API read AGENTS.md / CLAUDE.md / GEMINI.md / copilot-instructions.md —
 * this is their Stop-hook equivalent.
 *
 * Every existing instruction file gets the block; a repo with none gets
 * AGENTS.md created (the cross-agent convention). Non-regular or
 * out-of-repo targets are refused with a coded warning, never written
 * through.
 */

import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { readRegularFile } from '../../adapters/fs.js';
import { AGENT_INSTRUCTION_FILES, mergeAgentInstructions } from '../../domain/agent-instructions.js';
import type { InitWarning } from '../hook-text.js';

export interface InstructionsInstall {
  readonly written: readonly string[];
  readonly skipped: readonly string[];
  readonly warnings: readonly InitWarning[];
}

function refusedWarning(file: string, reason: string): InitWarning {
  return {
    code: 'AGENT_INSTRUCTIONS_REFUSED',
    file,
    reason,
    message: `${file} was left unchanged: ${reason}`,
    why: 'init never writes through a path it cannot verify is a regular file inside the repository.',
    fix: `Make ${file} a regular file inside the repository, then re-run \`specode init --with-instructions --force\`.`,
  };
}

function invalidWarning(file: string, reason: string): InitWarning {
  return {
    code: 'AGENT_INSTRUCTIONS_INVALID',
    file,
    reason,
    message: `${file} was left unchanged: ${reason}`,
    why: 'init never rewrites an instruction file whose specode block markers are unbalanced.',
    fix: `Repair or remove the specode:agent-instructions markers in ${file}, then re-run \`specode init --with-instructions --force\`.`,
  };
}

export async function installAgentInstructions(cwd: string): Promise<InstructionsInstall> {
  const written: string[] = [];
  const skipped: string[] = [];
  const warnings: InitWarning[] = [];
  let foundExisting = false;
  let agentsMissing = false;

  for (const rel of AGENT_INSTRUCTION_FILES) {
    const path = join(cwd, rel);
    const read = await readRegularFile(path, cwd);
    if (read.kind === 'missing') {
      if (rel === 'AGENTS.md') agentsMissing = true;
      continue;
    }
    if (read.kind !== 'file') {
      const reason = read.kind === 'unreadable' ? `cannot be read (${read.reason})` : 'is not a regular file inside the repository';
      skipped.push(rel);
      warnings.push(refusedWarning(rel, reason));
      continue;
    }
    foundExisting = true;
    const merged = mergeAgentInstructions(read.content);
    if (merged.kind === 'present') {
      skipped.push(rel);
      continue;
    }
    if (merged.kind === 'invalid') {
      skipped.push(rel);
      warnings.push(invalidWarning(rel, merged.reason));
      continue;
    }
    await fs.writeFile(path, merged.content, 'utf8');
    written.push(rel);
  }

  // No instruction file at all: create AGENTS.md, the cross-agent
  // convention — unless its own path was refused (already warned).
  if (!foundExisting && agentsMissing) {
    const merged = mergeAgentInstructions(null);
    if (merged.kind === 'created') {
      await fs.writeFile(join(cwd, 'AGENTS.md'), merged.content, 'utf8');
      written.push('AGENTS.md');
    }
  }
  return { written, skipped, warnings };
}
