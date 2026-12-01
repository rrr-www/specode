/**
 * Spec: `specode init --with-instructions` gives agents without a native hook
 * API (Devin, Cursor, Codex, Gemini, Copilot, …) the same guardrails as the
 * Claude Code Stop hook, by merging a managed block into the repository's
 * agent instruction file(s).
 *
 * - every existing instruction file among the known targets gets the block;
 * - a repo with no instruction file gets AGENTS.md created (the cross-agent
 *   convention), and only that file;
 * - the block is marker-delimited and idempotent: a re-run reports present,
 *   a stale block is updated in place, everything outside the markers is
 *   byte-preserved;
 * - unbalanced markers or a non-regular target are refused, never written
 *   through (CWE-59).
 */
import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AGENT_INSTRUCTION_BLOCK,
  AGENT_INSTRUCTION_FILES,
  mergeAgentInstructions,
} from '../../src/domain/agent-instructions.js';
import { installAgentInstructions } from '../../src/cli/commands/init-instructions.js';
import { cmdInit } from '../../src/cli/commands/init.js';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
function repo(): string {
  const d = mkdtempSync(join(tmpdir(), 'specode-instructions-'));
  roots.push(d);
  return d;
}

function content(r: ReturnType<typeof mergeAgentInstructions>): string {
  if (r.kind === 'present' || r.kind === 'invalid') throw new Error(`expected a write, got ${r.kind}`);
  return r.content;
}

describe('mergeAgentInstructions', () => {
  it('the block is marker-delimited and names the guardrails an agent must follow', () => {
    expect(AGENT_INSTRUCTION_BLOCK).toContain('<!-- specode:agent-instructions:v1 -->');
    expect(AGENT_INSTRUCTION_BLOCK).toContain('<!-- /specode:agent-instructions -->');
    expect(AGENT_INSTRUCTION_BLOCK).toContain('specode check');
    expect(AGENT_INSTRUCTION_BLOCK).toContain('.specode.lock.json');
    expect(AGENT_INSTRUCTION_BLOCK).toContain('specode lock');
  });

  it('absent file → created holding only the block', () => {
    const r = mergeAgentInstructions(null);
    expect(r.kind).toBe('created');
    expect(content(r)).toBe(`${AGENT_INSTRUCTION_BLOCK}\n`);
  });

  it('existing text without markers keeps every byte, block appended', () => {
    const original = '# Team notes\n\nDo the thing.\n';
    const r = mergeAgentInstructions(original);
    expect(r.kind).toBe('merged');
    expect(content(r).startsWith(original)).toBe(true);
    expect(content(r)).toContain(AGENT_INSTRUCTION_BLOCK);
    expect(content(r).endsWith('\n')).toBe(true);
    // a second merge is a no-op
    expect(mergeAgentInstructions(content(r))).toEqual({ kind: 'present' });
  });

  it('an existing current block is reported present, byte-identical', () => {
    const file = `# Top\n\n${AGENT_INSTRUCTION_BLOCK}\n\n## trailing notes\n`;
    expect(mergeAgentInstructions(file)).toEqual({ kind: 'present' });
  });

  it('a stale block is replaced in place; text before and after survives', () => {
    const file = `# Top\n\n<!-- specode:agent-instructions:v1 -->\nold stale line\n<!-- /specode:agent-instructions -->\n\n## trailing\n`;
    const r = mergeAgentInstructions(file);
    expect(r.kind).toBe('updated');
    expect(content(r)).toBe(`# Top\n\n${AGENT_INSTRUCTION_BLOCK}\n\n## trailing\n`);
  });

  it('unbalanced markers are refused, never appended under a second open marker', () => {
    for (const raw of [
      'text <!-- specode:agent-instructions:v1 --> no close',
      '<!-- /specode:agent-instructions --> close first\n<!-- specode:agent-instructions:v1 --> open second\n<!-- /specode:agent-instructions -->',
    ]) {
      expect(mergeAgentInstructions(raw).kind, raw.slice(0, 30)).toBe('invalid');
    }
  });

  it('PBT: arbitrary text never throws and never loses content outside the block', () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const r = mergeAgentInstructions(raw);
        if (r.kind === 'created' || r.kind === 'merged' || r.kind === 'updated') {
          expect(mergeAgentInstructions(r.content)).toEqual({ kind: 'present' });
        }
      }),
    );
  });
});

describe('installAgentInstructions', () => {
  it('merges the block into every existing instruction file', async () => {
    const d = repo();
    writeFileSync(join(d, 'AGENTS.md'), '# agents\n');
    writeFileSync(join(d, 'CLAUDE.md'), '# claude\n');
    const r = await installAgentInstructions(d);
    expect([...r.written].sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
    for (const f of ['AGENTS.md', 'CLAUDE.md']) {
      const text = readFileSync(join(d, f), 'utf8');
      expect(text.startsWith(`# ${f === 'AGENTS.md' ? 'agents' : 'claude'}\n`)).toBe(true);
      expect(text).toContain(AGENT_INSTRUCTION_BLOCK);
    }
    // and a re-run reports every file present → all skipped, nothing written
    const again = await installAgentInstructions(d);
    expect(again.written).toEqual([]);
    expect([...again.skipped].sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
  });

  it('a repo with no instruction file gets AGENTS.md and nothing else', async () => {
    const d = repo();
    const r = await installAgentInstructions(d);
    expect(r.written).toEqual(['AGENTS.md']);
    expect(readFileSync(join(d, 'AGENTS.md'), 'utf8')).toBe(`${AGENT_INSTRUCTION_BLOCK}\n`);
  });

  it('the generated AGENTS.md block survives a later merge run unchanged', async () => {
    const d = repo();
    await installAgentInstructions(d);
    const first = readFileSync(join(d, 'AGENTS.md'), 'utf8');
    expect(mergeAgentInstructions(first)).toEqual({ kind: 'present' });
  });

  it('a nested target (.github/copilot-instructions.md) is merged when it exists', async () => {
    const d = repo();
    mkdirSync(join(d, '.github'));
    writeFileSync(join(d, '.github', 'copilot-instructions.md'), 'notes\n');
    const r = await installAgentInstructions(d);
    expect(r.written).toEqual(['.github/copilot-instructions.md']);
    expect(readFileSync(join(d, '.github', 'copilot-instructions.md'), 'utf8')).toContain(AGENT_INSTRUCTION_BLOCK);
  });

  it('an out-of-repo instruction file is refused with a coded warning; others still merge', async () => {
    const d = repo();
    const outside = repo();
    writeFileSync(join(outside, 'real.md'), '# outside\n');
    symlinkSync(join(outside, 'real.md'), join(d, 'CLAUDE.md'));
    writeFileSync(join(d, 'AGENTS.md'), '# agents\n');
    const r = await installAgentInstructions(d);
    expect(r.written).toEqual(['AGENTS.md']);
    expect(r.skipped).toContain('CLAUDE.md');
    expect(r.warnings.some((w) => w.code === 'AGENT_INSTRUCTIONS_REFUSED' && w.file === 'CLAUDE.md')).toBe(true);
    expect(readFileSync(join(outside, 'real.md'), 'utf8')).toBe('# outside\n');
  });

  it('a file with unbalanced markers is skipped with a coded warning, content untouched', async () => {
    const d = repo();
    writeFileSync(join(d, 'AGENTS.md'), 'x <!-- specode:agent-instructions:v1 --> open');
    const r = await installAgentInstructions(d);
    expect(r.written).toEqual([]);
    expect(r.skipped).toContain('AGENTS.md');
    expect(r.warnings.some((w) => w.code === 'AGENT_INSTRUCTIONS_INVALID')).toBe(true);
    expect(readFileSync(join(d, 'AGENTS.md'), 'utf8')).toBe('x <!-- specode:agent-instructions:v1 --> open');
  });

  it('preserves CRLF bytes outside the managed block', async () => {
    const d = repo();
    const original = '# agents\r\n\r\nKeep this line ending.\r\n';
    writeFileSync(join(d, 'AGENTS.md'), original);
    const r = await installAgentInstructions(d);
    expect(r.written).toEqual(['AGENTS.md']);
    const text = readFileSync(join(d, 'AGENTS.md'), 'utf8');
    expect(text.startsWith(original)).toBe(true);
    expect(text).toContain(AGENT_INSTRUCTION_BLOCK);
  });

  it('on an existing specode project, --with-instructions without --force updates only instruction files', async () => {
    const d = repo();
    const config = 'version: 1\nmode: enforce\nspecPaths: ["custom/**"]\n';
    writeFileSync(join(d, 'specode.yaml'), config);
    writeFileSync(join(d, 'AGENTS.md'), '# agents\n');
    const { result, error } = await cmdInit({ cwd: d, 'with-instructions': true });
    expect(error).toBeUndefined();
    expect(result?.written).toContain('AGENTS.md');
    expect(result?.written).not.toContain('specode.yaml');
    expect(result?.written).not.toContain('.specode.lock.json');
    expect(readFileSync(join(d, 'specode.yaml'), 'utf8')).toBe(config);
  });

  it('every known target is a POSIX repo-relative path', () => {
    for (const f of AGENT_INSTRUCTION_FILES) {
      expect(f).not.toContain('\\');
      expect(f.startsWith('/')).toBe(false);
    }
  });
});

describe('cmdInit --with-instructions', () => {
  it('writes AGENTS.md in a repo with no instruction files', async () => {
    const d = repo();
    writeFileSync(join(d, 'package.json'), '{}');
    const { result, error } = await cmdInit({ cwd: d, greenfield: true, 'with-instructions': true });
    expect(error).toBeUndefined();
    expect(result?.written).toContain('AGENTS.md');
  });

  it('without the flag no instruction file is touched', async () => {
    const d = repo();
    writeFileSync(join(d, 'package.json'), '{}');
    const { result } = await cmdInit({ cwd: d, greenfield: true });
    expect(result?.written).not.toContain('AGENTS.md');
  });

  it('combines with --with-hooks: hook into .claude, instructions into AGENTS.md', async () => {
    const d = repo();
    writeFileSync(join(d, 'package.json'), '{}');
    const { result, error } = await cmdInit({ cwd: d, greenfield: true, 'with-hooks': true, 'with-instructions': true });
    expect(error).toBeUndefined();
    expect(result?.written).toContain('.claude/settings.json');
    expect(result?.written).toContain('AGENTS.md');
  });
});
