/**
 * On a PR labelled `spec-change-approved`, `specode ci` acknowledges the
 * approved governance change and drops it from the loop signature. The
 * remediate workflow therefore runs the loop with `--allow-spec-change`:
 * otherwise the halt it records is bound to a different signature than the
 * one ci computes, never matches, and a card-less PR under
 * `remediation.auto: true` stays "in progress" forever.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRemediationState } from '../../src/domain/remediation.js';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { CiResult } from '../../src/cli/commands/ci.js';
import type { FetchFn } from '../../src/adapters/github.js';
import type { LlmFixResult } from '../../src/adapters/llm-remediation.js';

const CONFIG = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\nremediation:\n  auto: true\ndecisionCard:\n  llm: false\n';
const HATCH = `export const x = v as an${'y'};\n`;
// The caps stop the loop before a request: it records a halt (bound to the signature), never an attempt.
const capped = async (): Promise<LlmFixResult> => ({ status: 'fallback', reason: 'run_budget_exceeded' });

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** PR: an approved config change plus an escape hatch in a file the loop may edit. */
function makePr() {
  const repo = mkdtempSync(join(tmpdir(), 'specode-approved-halt-'));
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
  writeFileSync(join(repo, 'specode.yaml'), `${CONFIG}riskTiers:\n  tier2: ["src/**"]\n`);
  writeFileSync(join(repo, 'src', 'a.ts'), HATCH);
  git(['add', '-A']);
  git(['commit', '-qm', 'feat: change config and code']);
  const head = git(['rev-parse', 'HEAD']);
  const readState = () => parseRemediationState(readFileSync(join(repo, '.specode', 'remediate.json'), 'utf8'));

  /** `specode ci` on a card-less PR that carries the `spec-change-approved` label. */
  async function ci(headSha: string): Promise<{ result: CiResult; created: number }> {
    writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: headSha } } }));
    let created = 0;
    const fetchFn: FetchFn = async (url, init) => {
      if ((init.method ?? 'GET') === 'POST' && url.includes('/comments')) {
        created += 1;
        return new Response('{"id":1}', { status: 201 });
      }
      if (url.includes('/labels')) return new Response('[{"name":"spec-change-approved"}]');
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
  /** What the workflow's push step commits when only the state file changed. */
  const pushState = (): string => {
    git(['add', '-f', '.specode/remediate.json']);
    git(['commit', '-qm', 'fix: apply specode remediate patch']);
    return git(['rev-parse', 'HEAD']);
  };
  return { repo, base, head, readState, ci, pushState };
}

describe('remediate on a spec-change-approved PR', () => {
  it('without --allow-spec-change the halt never matches what ci computes (the card stays withheld)', async () => {
    const pr = makePr();
    const plain = await cmdRemediate({ cwd: pr.repo, base: pr.base }, { generateFixesImpl: capped });
    expect(plain.result?.violations.some((v) => v.file === 'specode.yaml')).toBe(true);
    expect(pr.readState()?.halt).toMatchObject({ sha: pr.head, reason: 'budget_exhausted' });
    const { result, created } = await pr.ci(pr.pushState());
    expect(result).toMatchObject({ cardState: 'in_progress', commentAction: 'suppressed' });
    expect(created).toBe(0);
  });

  it('with --allow-spec-change: after the halt is pushed, ci creates the needs-human card', async () => {
    const pr = makePr();
    const first = await pr.ci(pr.head);
    expect(first.result).toMatchObject({ exitCode: 1, cardState: 'in_progress', commentAction: 'suppressed' });

    const { result } = await cmdRemediate({ cwd: pr.repo, base: pr.base, 'allow-spec-change': true }, { generateFixesImpl: capped });
    expect(result).toMatchObject({ status: 'open', attempts: [] });
    // The acknowledged config change is not active; the editable violation is.
    expect(result?.violations.some((v) => v.file === 'specode.yaml')).toBe(false);
    expect(result?.violations.some((v) => v.file === 'src/a.ts')).toBe(true);
    expect(pr.readState()?.halt).toMatchObject({ sha: pr.head, reason: 'budget_exhausted' });

    const posted = await pr.ci(pr.pushState());
    expect(posted.result).toMatchObject({ exitCode: 1, cardState: 'needs_human', commentAction: 'created' });
    expect(posted.created).toBe(1);
  });
});
