/**
 * A remediation run the `llm.*` caps stop before any request leaves the
 * machine used to leave no trace: no attempt (nothing was tried) and no halt.
 * With `remediation.auto: true` the workflow then had nothing to push and a
 * card-less PR stayed "in progress" forever. The loop now records a halt with
 * reason `budget_exhausted` (still never an attempt), reuses it on re-runs
 * so nothing new is pushed, and `specode ci` reads it as "needs a human".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRemediationState, violationSignature } from '../../src/domain/remediation.js';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { CiResult } from '../../src/cli/commands/ci.js';
import type { FetchFn } from '../../src/adapters/github.js';
import type { LlmFixResult } from '../../src/adapters/llm-remediation.js';
import type { FallbackReason } from '../../src/adapters/llm-transport.js';

const ENV = {
  SPECODE_LLM_API_KEY: 'sk-test',
  SPECODE_LLM_MODEL: 'gpt-4o-mini',
  SPECODE_LLM_BASE_URL: 'https://llm.example.test/v1',
};
const CONFIG = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\nremediation:\n  auto: true\ndecisionCard:\n  llm: false\nllm:\n  maxCostUsdPerRun: 0\n';
const HATCH = `export const x = v as an${'y'};\n`;

const cleanups: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makePr() {
  const repo = mkdtempSync(join(tmpdir(), 'specode-halt-budget-'));
  const eventPath = `${repo}-ev.json`;
  cleanups.push(repo, eventPath);
  const git = (args: readonly string[]): string => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  mkdirSync(join(repo, 'src'));
  mkdirSync(join(repo, 'tests'));
  writeFileSync(join(repo, 'specode.yaml'), CONFIG);
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']);
  git(['checkout', '-q', '-b', 'pr']);
  // The violation is on a file the loop may edit: only the budget stops it.
  writeFileSync(join(repo, 'src', 'a.ts'), HATCH);
  git(['add', '-A']);
  git(['commit', '-qm', 'feat: change']);
  const head = git(['rev-parse', 'HEAD']);
  const statePath = join(repo, '.specode', 'remediate.json');
  const readState = () => parseRemediationState(readFileSync(statePath, 'utf8'));

  async function ci(headSha: string): Promise<{ result: CiResult; created: number }> {
    writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: headSha } } }));
    let created = 0;
    const fetchFn: FetchFn = async (url, init) => {
      if ((init.method ?? 'GET') === 'POST' && url.includes('/comments')) {
        created += 1;
        return new Response('{"id":1}', { status: 201 });
      }
      return new Response('[]');
    };
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const { result } = await cmdCi({ cwd: repo }, { env: { GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't' }, fetchFn });
      if (result === undefined) throw new Error('no result');
      return { result, created };
    } finally {
      spy.mockRestore();
    }
  }
  const pushState = (): string => {
    git(['add', '-f', '.specode/remediate.json']);
    git(['commit', '-qm', 'fix: apply specode remediate patch']);
    return git(['rev-parse', 'HEAD']);
  };
  return { repo, git, base, head, statePath, readState, ci, pushState };
}

const fallback = (reason: FallbackReason) => async (): Promise<LlmFixResult> => ({ status: 'fallback', reason });

describe('remediate: a run stopped by the llm caps records a budget halt', () => {
  it('llm.maxCostUsdPerRun: 0 — no request, a halt, the card is posted, and re-runs push nothing', async () => {
    const pr = makePr();
    const fetchSpy = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchSpy);

    const first = await pr.ci(pr.head);
    expect(first.result).toMatchObject({ cardState: 'in_progress', commentAction: 'suppressed' });

    const { result } = await cmdRemediate({ cwd: pr.repo, base: pr.base }, { env: ENV });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'open', exitCode: 1, attempts: [], llmFallbackReason: 'run_budget_exceeded' });
    const active = result?.violations ?? [];
    const state = pr.readState();
    expect(state?.attempts).toEqual([]);
    expect(state?.halt).toMatchObject({ sha: pr.head, reason: 'budget_exhausted', signature: violationSignature(active) });

    const again = await pr.ci(pr.head);
    expect(again.result).toMatchObject({ exitCode: 1, cardState: 'needs_human', commentAction: 'created' });
    expect(again.created).toBe(1);

    // The workflow pushes the record; `synchronize` re-runs the loop on the pushed commit.
    const pushed = pr.pushState();
    const posted = await pr.ci(pushed);
    expect(posted.result).toMatchObject({ cardState: 'needs_human', commentAction: 'created' });
    await cmdRemediate({ cwd: pr.repo, base: pr.base }, { env: ENV });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(pr.git(['status', '--porcelain'])).toBe('');
    expect(pr.readState()?.halt?.sha).toBe(pr.head);
  });

  it.each<FallbackReason>(['run_budget_exceeded', 'input_cap_exceeded'])('%s: halt, never an attempt; a later call drops the halt', async (reason) => {
    const pr = makePr();
    await cmdRemediate({ cwd: pr.repo, base: pr.base }, { generateFixesImpl: fallback(reason) });
    expect(pr.readState()).toMatchObject({ attempts: [], halt: { reason: 'budget_exhausted', sha: pr.head } });

    // The caps were raised: the call is made, the attempt recorded and the halt dropped.
    const fixed = await cmdRemediate(
      { cwd: pr.repo, base: pr.base },
      { generateFixesImpl: async () => ({ status: 'ok', edits: [{ file: 'src/a.ts', find: 'v as any', replace: '(v as number)' }] }) },
    );
    expect(fixed.result?.status).toBe('clean');
    expect(pr.readState()).toEqual({ version: 1, attempts: [] });
  });

  it('a cap reached after this run applied a fix records no halt: the pushed fix re-runs the loop', async () => {
    const pr = makePr();
    writeFileSync(join(pr.repo, 'src', 'a.ts'), `${HATCH}export const y = w as an${'y'};\n`);
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => {
      calls += 1;
      return calls === 1
        ? { status: 'ok', edits: [{ file: 'src/a.ts', find: 'v as any', replace: '(v as number)' }] }
        : { status: 'fallback', reason: 'run_budget_exceeded' };
    };
    const { result } = await cmdRemediate({ cwd: pr.repo, base: pr.base }, { generateFixesImpl: fixer });
    expect(result).toMatchObject({ status: 'open', editsApplied: 1, llmFallbackReason: 'run_budget_exceeded' });
    const state = pr.readState();
    expect(state?.attempts.map((a) => a.outcome)).toEqual(['applied']);
    expect(state?.halt).toBeUndefined();
  });

  it('a missing API key records neither an attempt nor a halt (the workflow skips the loop without a key)', async () => {
    const pr = makePr();
    await cmdRemediate({ cwd: pr.repo, base: pr.base }, { generateFixesImpl: fallback('missing_api_key') });
    expect(() => readFileSync(pr.statePath, 'utf8')).toThrow();
  });
});
