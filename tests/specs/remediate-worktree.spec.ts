/**
 * `specode remediate --base <ref>`: the loop must see its own fixes. Every
 * check inside the loop diffs the merge base against the WORKING TREE
 * (committed + uncommitted + untracked), so an applied edit is visible to
 * the next iteration. `check --base` keeps comparing commits only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { remediateView } from '../../src/cli/views-deep.js';
import { toFailure } from '../../src/cli/errors.js';
import { runPipeline } from '../../src/cli/pipeline.js';
import { parseRemediationState } from '../../src/domain/remediation.js';
import type { FixRequest, LlmFixResult } from '../../src/adapters/llm-remediation.js';

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CONFIG = 'version: 1\nspecPaths: ["tests/**"]\n';
const ANY = (name: string) => `export const ${name}: any = 1;\n`;
const fixOf = (file: string) => ({ file, find: ': any', replace: ': number' });

interface Repo {
  readonly dir: string;
  readonly git: (args: readonly string[]) => string;
  readonly write: (files: Record<string, string>) => void;
}

/** `main` holds the base commit; `pr` (checked out) adds `committed` on top of it. */
function prRepo(committed: Record<string, string>, config = CONFIG): Repo {
  const dir = mkdtempSync(join(tmpdir(), 'specode-remwt-'));
  cleanups.push(dir);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  const write = (files: Record<string, string>) => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  write({ 'specode.yaml': config, 'src/base.ts': 'export const b = 1;\n', 'tests/a.spec.ts': 'it("a", () => {});\n' });
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  git(['checkout', '-q', '-b', 'pr']);
  if (Object.keys(committed).length > 0) {
    write(committed);
    git(['add', '-A']);
    git(['commit', '-qm', 'feat: pr change']);
  }
  return { dir, git, write };
}

const read = (r: Repo, p: string) => readFileSync(join(r.dir, p), 'utf8');
const outcomes = (r: Repo) => parseRemediationState(read(r, '.specode/remediate.json'))!.attempts.map((a) => a.outcome);

describe('remediate --base: the re-check sees edits applied to the working tree', () => {
  it('(a) a correct fix of a committed violation ends clean', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f') });
    const seen: FixRequest[] = [];
    const { result, error } = await cmdRemediate(
      { cwd: r.dir, base: 'main' },
      {
        generateFixesImpl: async (req) => {
          seen.push(req);
          return { status: 'ok', edits: [fixOf('src/f.ts')] };
        },
      },
    );
    expect(error).toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.files.map((f) => f.path)).toEqual(['src/f.ts']);
    expect(result!.status).toBe('clean');
    expect(result!.exitCode).toBe(0);
    expect(result!.editsApplied).toBe(1);
    expect(read(r, 'src/f.ts')).toBe('export const f: number = 1;\n');
    expect(outcomes(r)).toEqual([]);
  });

  it('(b) a partial fix (one of two violations) moves on to the next iteration, then clean', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f'), 'src/g.ts': ANY('g') });
    const shown: string[][] = [];
    const fixer = async (req: FixRequest): Promise<LlmFixResult> => {
      shown.push(req.files.map((f) => f.path).sort());
      return { status: 'ok', edits: [fixOf(shown.length === 1 ? 'src/f.ts' : 'src/g.ts')] };
    };
    const { result } = await cmdRemediate({ cwd: r.dir, base: 'main' }, { generateFixesImpl: fixer });
    // The second iteration no longer reports the file fixed by the first one.
    expect(shown).toEqual([['src/f.ts', 'src/g.ts'], ['src/g.ts']]);
    expect(result!.status).toBe('clean');
    expect(result!.editsApplied).toBe(2);
  });

  it('(b) a fixer that keeps fixing only part of the problem is stopped by the attempt cap', async () => {
    const files = Object.fromEntries(['f', 'g', 'h', 'i', 'j'].map((n) => [`src/${n}.ts`, ANY(n)]));
    const r = prRepo(files);
    let calls = 0;
    const fixer = async (req: FixRequest): Promise<LlmFixResult> => {
      calls++;
      return { status: 'ok', edits: [fixOf(req.files[0]!.path)] };
    };
    const { result } = await cmdRemediate({ cwd: r.dir, base: 'main' }, { generateFixesImpl: fixer });
    expect(calls).toBe(3); // remediation.maxAttempts (charter cap)
    expect(result!.status).toBe('stuck');
    expect(result!.editsApplied).toBe(3);
    expect(outcomes(r)).toEqual(['applied', 'applied', 'applied', 'stuck']);
  });

  it('(c) a fixer whose edit does not remove the violation is STUCK on the same signature', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f') });
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => {
      calls++;
      return { status: 'ok', edits: [{ file: 'src/f.ts', find: 'export const f', replace: '// shim\nexport const f' }] };
    };
    const { result } = await cmdRemediate({ cwd: r.dir, base: 'main' }, { generateFixesImpl: fixer });
    expect(calls).toBe(1);
    expect(result!.status).toBe('stuck');
    expect(result!.exitCode).toBe(1);
    expect(result!.violations.map((v) => v.code)).toEqual(['REMEDIATION_STUCK', 'ESCAPE_HATCH']);
    expect(outcomes(r)).toEqual(['applied', 'stuck']);
  });

  it('also covers uncommitted and untracked changes on top of the committed ones', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f') });
    r.write({ 'src/base.ts': ANY('b'), 'src/new.ts': ANY('n') });
    let req: FixRequest | undefined;
    const { result } = await cmdRemediate(
      { cwd: r.dir, base: 'main' },
      {
        generateFixesImpl: async (q) => {
          req = q;
          return { status: 'ok', edits: ['src/f.ts', 'src/base.ts', 'src/new.ts'].map(fixOf) };
        },
      },
    );
    expect(req!.files.map((f) => f.path).sort()).toEqual(['src/base.ts', 'src/f.ts', 'src/new.ts']);
    expect(result!.status).toBe('clean');
  });

  it('attempts are bound to HEAD, which the loop never moves', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f') });
    const head = r.git(['rev-parse', 'HEAD']);
    await cmdRemediate({ cwd: r.dir, base: 'main' }, { generateFixesImpl: async () => ({ status: 'ok', edits: [] }) });
    expect(parseRemediationState(read(r, '.specode/remediate.json'))!.attempts.map((a) => a.sha)).toEqual([head]);
    expect(r.git(['rev-parse', 'HEAD'])).toBe(head);
  });
});

describe('pipeline: includeWorktree is opt-in — other commands keep their diff', () => {
  it('`check --base` still compares commits only (uncommitted edits are invisible)', async () => {
    const r = prRepo({ 'src/f.ts': 'export const f = 1;\n' });
    r.write({ 'src/f.ts': ANY('f'), 'src/new.ts': ANY('n') });
    const committedOnly = await cmdCheck({ cwd: r.dir, base: 'main' });
    expect(committedOnly.result!.pipeline.violations).toEqual([]);
    const withTree = await runPipeline({ cwd: r.dir, baseRef: 'main', includeWorktree: true });
    expect(withTree.violations.map((v) => v.file).sort()).toEqual(['src/f.ts', 'src/new.ts']);
    expect(withTree.headSha).toBe(r.git(['rev-parse', 'HEAD']));
  });

  it('without a base, includeWorktree changes nothing', async () => {
    const r = prRepo({});
    r.write({ 'src/base.ts': ANY('b'), 'src/new.ts': ANY('n') });
    const plain = await runPipeline({ cwd: r.dir });
    const flagged = await runPipeline({ cwd: r.dir, includeWorktree: true });
    expect(flagged.violations).toEqual(plain.violations);
    expect(flagged.diff).toEqual(plain.diff);
  });

  it('a file fixed back to its base content leaves no diff entry at all', async () => {
    const r = prRepo({ 'src/base.ts': ANY('b') });
    r.write({ 'src/base.ts': 'export const b = 1;\n' });
    const p = await runPipeline({ cwd: r.dir, baseRef: 'main', includeWorktree: true });
    expect(p.diff.files).toEqual([]);
  });
});

describe('remediate: coded failures keep their machine code', () => {
  it('--base "" is BASE_REF_EMPTY (not a config error)', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f') });
    let calls = 0;
    const out = await cmdRemediate({ cwd: r.dir, base: '' }, { generateFixesImpl: async () => (calls++, { status: 'ok', edits: [] }) });
    expect(out.result).toBeUndefined();
    expect(out.code).toBe('BASE_REF_EMPTY');
    const failure = toFailure('remediate', out);
    expect(failure.code).toBe('BASE_REF_EMPTY');
    expect(failure.fix).toContain('--base origin/main');
    expect(calls).toBe(0);
  });

  it('an unknown --base ref is REF_NOT_FOUND', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f') });
    const out = await cmdRemediate({ cwd: r.dir, base: 'no-such-ref' }, { generateFixesImpl: async () => ({ status: 'ok', edits: [] }) });
    expect(out.gitError).toBe('REF_NOT_FOUND');
    expect(toFailure('remediate', out).code).toBe('REF_NOT_FOUND');
  });

  it('a --base that looks like an option is still treated as a ref', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f') });
    const out = await cmdRemediate({ cwd: r.dir, base: '--output=pwned' }, { generateFixesImpl: async () => ({ status: 'ok', edits: [] }) });
    expect(out.gitError).toBe('REF_NOT_FOUND');
    expect(existsSync(join(r.dir, 'pwned'))).toBe(false);
  });
});

describe('remediate: no LLM call when no file may be shown', () => {
  it('violations only on protected (spec) files: deterministic STUCK, no attempt recorded, no call', async () => {
    const r = prRepo({});
    r.write({ 'tests/a.spec.ts': 'it("a", () => { const v = 1 as any; });\n' });
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => (calls++, { status: 'ok', edits: [] });
    for (let i = 0; i < 2; i++) {
      const { result } = await cmdRemediate({ cwd: r.dir }, { generateFixesImpl: fixer });
      expect(result!.status).toBe('stuck');
      expect(result!.exitCode).toBe(1);
      expect(result!.attempts).toEqual([]);
      const stuck = result!.violations[0]!;
      expect(stuck.code).toBe('REMEDIATION_STUCK');
      expect(stuck.why).toContain('LLM was not called');
      expect(stuck.fix.length).toBeGreaterThan(0);
      expect(result!.violations.slice(1).every((v) => v.file === 'tests/a.spec.ts')).toBe(true);
    }
    expect(calls).toBe(0);
    // No attempt is consumed; the state only holds the halt record `ci` reads (remediate-halt.spec.ts).
    const state = parseRemediationState(readFileSync(join(r.dir, '.specode', 'remediate.json'), 'utf8'));
    expect(state?.attempts).toEqual([]);
    expect(state?.halt).toMatchObject({ sha: r.git(['rev-parse', 'HEAD']), reason: 'nothing_editable' });
  });

  it('a mix of protected and fixable violations still calls the LLM with the fixable file only', async () => {
    const r = prRepo({});
    r.write({ 'tests/a.spec.ts': 'it("a", () => { const v = 1 as any; });\n', 'src/base.ts': ANY('b') });
    const shown: string[][] = [];
    const { result } = await cmdRemediate(
      { cwd: r.dir },
      {
        generateFixesImpl: async (req) => {
          shown.push(req.files.map((f) => f.path));
          return { status: 'ok', edits: [fixOf('src/base.ts')] };
        },
      },
    );
    // Second iteration: only the spec violation is left → no further call.
    expect(shown).toEqual([['src/base.ts']]);
    expect(result!.status).toBe('stuck');
    expect(result!.editsApplied).toBe(1);
    expect(outcomes(r)).toEqual(['applied']);
  });
});

describe('remediate: the edit allow-list is what was actually sent', () => {
  it('rejects an edit to a file the adapter left out for size (sentFiles)', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f'), 'src/g.ts': ANY('g') });
    const fixer = async (): Promise<LlmFixResult> => ({
      status: 'ok',
      edits: [fixOf('src/f.ts'), fixOf('src/g.ts')],
      sentFiles: ['src/f.ts'],
      omittedFiles: ['src/g.ts'],
    });
    const { result } = await cmdRemediate({ cwd: r.dir, base: 'main' }, { generateFixesImpl: fixer });
    expect(result!.status).toBe('open');
    expect(result!.editsApplied).toBe(0);
    const scope = result!.violations.filter((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION');
    expect(scope.map((v) => v.file)).toEqual(['src/g.ts']);
    expect(read(r, 'src/f.ts')).toBe(ANY('f'));
    expect(outcomes(r)).toEqual(['rejected']);
  });
});

describe('remediate: output_truncated is a real (billed) attempt with its own Fix', () => {
  it('records the attempt and tells the human which limit to raise', async () => {
    const r = prRepo({ 'src/f.ts': ANY('f') });
    const { result } = await cmdRemediate(
      { cwd: r.dir, base: 'main' },
      { generateFixesImpl: async () => ({ status: 'fallback', reason: 'output_truncated' }) },
    );
    expect(result!.status).toBe('open');
    expect(outcomes(r)).toEqual(['no_fix']);
    const text = remediateView.text(result!, false).stderr ?? '';
    expect(text).toContain('output_truncated');
    expect(text).toContain('Fix: raise llm.maxOutputTokensPerCall in specode.yaml (needs human review) or fix the violations manually.');
    expect(text).not.toContain('no attempt consumed');
  });
});
