/**
 * The `llm.*` caps in specode.yaml bind every command that calls the LLM,
 * not just the adapters: `card` (and `ci`, through the same
 * `resolveLlmSpec`), `audit` and `remediate` build their run budget from the
 * config. `llm.maxCostUsdPerRun: 0` means no request leaves the machine even
 * when an API key is set, and the remediate loop shares one budget across
 * its iterations, so `llm.maxCallsPerRun` stops it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCard } from '../../src/cli/commands/card.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { parseRemediationState } from '../../src/domain/remediation.js';

const ENV = {
  SPECODE_LLM_API_KEY: 'sk-test',
  SPECODE_LLM_MODEL: 'gpt-4o-mini',
  SPECODE_LLM_BASE_URL: 'https://llm.example.test/v1',
};

const cleanups: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRepo(llm: string, src: string): string {
  const repo = mkdtempSync(join(tmpdir(), 'specode-llmcap-'));
  cleanups.push(repo);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'specode.yaml'), `version: 1\nspecPaths: ["tests/**"]\nllm:\n${llm}`);
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'tests'), { recursive: true });
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'tests', 'a.spec.ts'), "import { it } from 'vitest';\nit('x', () => {});\n");
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  git(['checkout', '-q', '-b', 'pr']);
  writeFileSync(join(repo, 'src', 'a.ts'), src);
  git(['add', '-A']);
  git(['commit', '-qm', 'feat: change']);
  return repo;
}

/** Stubs the global fetch the LLM transport falls back to; answers every call with `content`. */
function stubFetch(content: string) {
  const f = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', f);
  return f;
}

const HATCH = 'export const x = v as any;\n';
const SPEC = JSON.stringify({ summary: 's', items: [] });

describe('llm.maxCostUsdPerRun: 0 — no HTTP call even with an API key', () => {
  it('card: control — with the default budget the reverse spec is requested', async () => {
    const repo = makeRepo('  maxCallsPerRun: 5\n', 'export const x = 2;\n');
    const f = stubFetch(SPEC);
    await cmdCard({ cwd: repo, base: 'main' }, ENV);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('card', async () => {
    const repo = makeRepo('  maxCostUsdPerRun: 0\n', 'export const x = 2;\n');
    const f = stubFetch(SPEC);
    const { result } = await cmdCard({ cwd: repo, base: 'main' }, ENV);
    expect(f).not.toHaveBeenCalled();
    expect(result?.llm).toBe('fallback');
  });

  it('audit', async () => {
    const repo = makeRepo('  maxCostUsdPerRun: 0\n', HATCH);
    const f = stubFetch('{"findings":[]}');
    const { result } = await cmdAudit({ cwd: repo, base: 'main' }, { env: ENV });
    expect(f).not.toHaveBeenCalled();
    expect(result).toMatchObject({ source: 'deterministic', llmFallbackReason: 'run_budget_exceeded' });
  });

  it('remediate', async () => {
    const repo = makeRepo('  maxCostUsdPerRun: 0\n', HATCH);
    const f = stubFetch('{"edits":[]}');
    const { result } = await cmdRemediate({ cwd: repo, base: 'main' }, { env: ENV });
    expect(f).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'open', attempts: [], llmFallbackReason: 'run_budget_exceeded' });
    const state = parseRemediationState(readFileSync(join(repo, '.specode', 'remediate.json'), 'utf8'));
    expect(state).toMatchObject({ attempts: [], halt: { reason: 'budget_exhausted' } });
  });
});

describe('remediate: one budget for the whole loop', () => {
  it('stops at llm.maxCallsPerRun even though every call made progress', async () => {
    // Two hatches; each reply fixes exactly one, so a second iteration is needed.
    const repo = makeRepo('  maxCallsPerRun: 1\n', 'export const x = v as any;\nexport const y = w as any;\n');
    const f = stubFetch(JSON.stringify({ edits: [{ file: 'src/a.ts', find: 'v as any', replace: '(v as number)' }] }));
    const { result } = await cmdRemediate({ cwd: repo, base: 'main' }, { env: ENV });
    expect(f).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 'open', editsApplied: 1, llmFallbackReason: 'run_budget_exceeded' });
    expect(result?.llmFallbackDetail).toContain('llm.maxCallsPerRun');
    expect(readFileSync(join(repo, 'src', 'a.ts'), 'utf8')).toBe('export const x = (v as number);\nexport const y = w as any;\n');
    const state = parseRemediationState(readFileSync(join(repo, '.specode', 'remediate.json'), 'utf8'));
    expect(state?.attempts.map((a) => a.outcome)).toEqual(['applied']);
    expect(state?.halt).toBeUndefined();
  });
});
