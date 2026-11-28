/**
 * `.specode/*.json` state and report files are only ever read and written as
 * regular files below the specode root. A symlink (file or the `.specode`
 * directory itself) — which a PR can commit — must never redirect a write
 * onto another file such as a CI workflow, nor be followed when reading.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StateFileError, readStateFile, stateFileProblem, writeStateFile } from '../../src/adapters/state-file.js';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import { cmdLearn } from '../../src/cli/commands/learn.js';
import { cmdEvidence } from '../../src/cli/commands/evidence.js';
import { cmdMutate } from '../../src/cli/commands/mutate.js';
import { toFailure } from '../../src/cli/errors.js';
import type { LlmFixResult } from '../../src/adapters/llm-remediation.js';
import type { RunResult, runCommand } from '../../src/adapters/runner.js';

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

const WORKFLOW = 'name: ci\non: [pull_request]\n';
const HATCH = 'export const pos = (x: number) => (x as any) >= 0;\n';
const STATE = join('.specode', 'remediate.json');

function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(d);
  return d;
}

function ok(over: Partial<RunResult> = {}): RunResult {
  return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null, ...over };
}

/** Repo with a committed workflow; `link` (below `.specode/`) is a committed symlink to it. */
function repoWithLink(link: string | null, dirty: Record<string, string> = {}): string {
  const repo = tmp('specode-state-');
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
  const write = (files: Record<string, string>) => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, rel)), { recursive: true });
      writeFileSync(join(repo, rel), text);
    }
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  write({
    'specode.yaml': [
      'version: 1', 'specPaths: ["tests/**"]', 'riskTiers:', '  tier2: ["src/**"]',
      'mutation:', '  testCommand: ["node", "-e", "process.exit(0)"]', '',
    ].join('\n'),
    '.github/workflows/ci.yml': WORKFLOW,
    'src/calc.ts': 'export const pos = (x: number) => x > 0;\n',
  });
  if (link !== null) {
    mkdirSync(join(repo, '.specode'), { recursive: true });
    symlinkSync(join('..', '.github', 'workflows', 'ci.yml'), join(repo, '.specode', link));
  }
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  write(dirty);
  return repo;
}

const workflow = (repo: string) => readFileSync(join(repo, '.github', 'workflows', 'ci.yml'), 'utf8');
const isLink = (repo: string, rel: string) => lstatSync(join(repo, rel)).isSymbolicLink();

describe('adapter: writeStateFile / readStateFile', () => {
  it('creates `.specode/` and the file, then overwrites and reads it back', () => {
    const root = tmp('specode-statefile-');
    expect(readStateFile(root, STATE)).toEqual({ kind: 'missing' });
    expect(stateFileProblem(root, STATE)).toBeNull();
    writeStateFile(root, STATE, 'one\n');
    writeStateFile(root, STATE, '2\n');
    expect(readStateFile(root, STATE)).toEqual({ kind: 'file', content: '2\n' });
  });

  it('refuses a symlinked file — in-root, out-of-root or dangling — and leaves the target alone', () => {
    const root = tmp('specode-statefile-');
    const outside = tmp('specode-statefile-out-');
    writeFileSync(join(root, 'victim.txt'), 'keep');
    writeFileSync(join(outside, 'victim.txt'), 'keep');
    mkdirSync(join(root, '.specode'));
    for (const target of [join('..', 'victim.txt'), join(outside, 'victim.txt'), join(outside, 'missing.txt')]) {
      rmSync(join(root, STATE), { force: true });
      symlinkSync(target, join(root, STATE));
      expect(() => writeStateFile(root, STATE, 'pwned')).toThrow(StateFileError);
      expect(readStateFile(root, STATE).kind).toBe('unsafe');
      expect(stateFileProblem(root, STATE)).toContain('symbolic link');
    }
    expect(readFileSync(join(root, 'victim.txt'), 'utf8')).toBe('keep');
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('keep');
    expect(existsSync(join(outside, 'missing.txt'))).toBe(false);
  });

  it('refuses a symlinked `.specode` directory and a non-regular target', () => {
    const root = tmp('specode-statefile-');
    const outside = tmp('specode-statefile-out-');
    symlinkSync(outside, join(root, '.specode'));
    expect(() => writeStateFile(root, STATE, 'pwned')).toThrow(StateFileError);
    expect(readStateFile(root, STATE).kind).toBe('unsafe');
    expect(existsSync(join(outside, 'remediate.json'))).toBe(false);

    const other = tmp('specode-statefile-');
    mkdirSync(join(other, STATE), { recursive: true });
    expect(() => writeStateFile(other, STATE, 'x')).toThrow(/not a regular file/);
    const fileAsDir = tmp('specode-statefile-');
    writeFileSync(join(fileAsDir, '.specode'), 'i am a file');
    expect(() => writeStateFile(fileAsDir, STATE, 'x')).toThrow(/not a directory/);
  });

  it('refuses paths that leave the root', () => {
    const root = tmp('specode-statefile-');
    expect(() => writeStateFile(root, join('..', 'x.json'), 'x')).toThrow(StateFileError);
    expect(() => writeStateFile(root, join(root, 'abs.json'), 'x')).toThrow(StateFileError);
    expect(existsSync(join(root, 'abs.json'))).toBe(false);
  });

  it('the error carries a machine code and the POSIX path', () => {
    const root = tmp('specode-statefile-');
    mkdirSync(join(root, '.specode'));
    symlinkSync('nowhere', join(root, STATE));
    try {
      writeStateFile(root, STATE, 'x');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(StateFileError);
      const err = e as StateFileError;
      expect(err.code).toBe('STATE_FILE_UNSAFE');
      expect(err.rel).toBe('.specode/remediate.json');
    }
  });
});

describe('remediate: a symlinked state file is never written through', () => {
  it('no violations: stays clean, the workflow and the link are untouched', async () => {
    const repo = repoWithLink('remediate.json');
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: async () => ({ status: 'ok', edits: [] }) });
    expect(result!.status).toBe('clean');
    expect(workflow(repo)).toBe(WORKFLOW);
    expect(isLink(repo, STATE)).toBe(true);
  });

  it('with violations: fails closed (no LLM call), nothing is written', async () => {
    const repo = repoWithLink('remediate.json', { 'src/calc.ts': HATCH });
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => (calls++, { status: 'ok', edits: [] });
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(calls).toBe(0);
    expect(result!.status).toBe('stuck');
    expect(result!.violations[0]!.file).toBe('.specode/remediate.json');
    expect(workflow(repo)).toBe(WORKFLOW);
    expect(isLink(repo, STATE)).toBe(true);
  });

  it('a symlinked `.specode` directory fails closed the same way', async () => {
    const repo = repoWithLink(null, { 'src/calc.ts': HATCH });
    const outside = tmp('specode-state-out-');
    symlinkSync(outside, join(repo, '.specode'));
    let calls = 0;
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: async () => (calls++, { status: 'ok', edits: [] }) });
    expect(calls).toBe(0);
    expect(result!.status).toBe('stuck');
    expect(existsSync(join(outside, 'remediate.json'))).toBe(false);
  });

  it('clean with a present-but-invalid state file keeps the file for a human', async () => {
    const repo = repoWithLink(null);
    mkdirSync(join(repo, '.specode'));
    writeFileSync(join(repo, STATE), '{bad');
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: async () => ({ status: 'ok', edits: [] }) });
    expect(result!.status).toBe('clean');
    expect(readFileSync(join(repo, STATE), 'utf8')).toBe('{bad');
  });

  it('clean with a valid state file still resets it', async () => {
    const repo = repoWithLink(null);
    mkdirSync(join(repo, '.specode'));
    const attempt = { sha: 'a'.repeat(40), signature: 's', outcome: 'no_fix', at: 't' };
    writeFileSync(join(repo, STATE), JSON.stringify({ version: 1, attempts: [attempt] }));
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: async () => ({ status: 'ok', edits: [] }) });
    expect(result!.status).toBe('clean');
    expect(JSON.parse(readFileSync(join(repo, STATE), 'utf8'))).toEqual({ version: 1, attempts: [] });
  });
});

describe('report writers refuse a symlinked target with STATE_FILE_UNSAFE', () => {
  const expectUnsafe = (out: { code?: string; error?: string; issues?: readonly { path: string; message: string; fix: string }[] }, cmd: string, file: string) => {
    expect(out.code).toBe('STATE_FILE_UNSAFE');
    const failure = toFailure(cmd, out);
    expect(failure.code).toBe('STATE_FILE_UNSAFE');
    expect(failure.file).toBe(file);
    expect(failure.why.length).toBeGreaterThan(0);
    expect(failure.fix).toContain(file);
  };

  it('learn', async () => {
    const repo = repoWithLink('learn.json');
    expectUnsafe(await cmdLearn({ cwd: repo }), 'learn', '.specode/learn.json');
    expect(workflow(repo)).toBe(WORKFLOW);
  });

  it('audit — refused before any LLM call', async () => {
    const repo = repoWithLink('audit.json', { 'src/calc.ts': HATCH });
    let calls = 0;
    const out = await cmdAudit({ cwd: repo }, { env: {}, auditImpl: async () => (calls++, { status: 'ok', findings: [] }) });
    expectUnsafe(out, 'audit', '.specode/audit.json');
    expect(calls).toBe(0);
    expect(workflow(repo)).toBe(WORKFLOW);
  });

  it('evidence — refused before the command runs, for recording and for listing', async () => {
    const repo = repoWithLink('evidence.json');
    let runs = 0;
    const runner: typeof runCommand = async () => (runs++, ok());
    expectUnsafe(await cmdEvidence({ cwd: repo, kind: 'smoke' }, ['node', '-e', '0'], { runCommandImpl: runner }), 'evidence', '.specode/evidence.json');
    expectUnsafe(await cmdEvidence({ cwd: repo }, []), 'evidence', '.specode/evidence.json');
    expect(runs).toBe(0);
    expect(workflow(repo)).toBe(WORKFLOW);
  });

  it('mutate — refused before the suite runs; --dry-run writes nothing and still works', async () => {
    const repo = repoWithLink('mutation.json', { 'src/calc.ts': 'export const pos = (x: number) => x >= 0 && true;\n' });
    let runs = 0;
    const runner: typeof runCommand = async () => (runs++, ok());
    expectUnsafe(await cmdMutate({ cwd: repo }, { runCommandImpl: runner }), 'mutate', '.specode/mutation.json');
    expect(runs).toBe(0);
    expect(workflow(repo)).toBe(WORKFLOW);
    const dry = await cmdMutate({ cwd: repo, 'dry-run': true }, { runCommandImpl: runner });
    expect(dry.result!.mutantsPlanned).toBeGreaterThan(0);
  });

  it('a symlinked `.specode` directory is refused too (learn)', async () => {
    const repo = repoWithLink(null);
    const outside = tmp('specode-state-out-');
    symlinkSync(outside, join(repo, '.specode'));
    const out = await cmdLearn({ cwd: repo });
    expect(out.code).toBe('STATE_FILE_UNSAFE');
    expect(existsSync(join(outside, 'learn.json'))).toBe(false);
  });
});

describe('learn: the git check uses the specode root, not the process cwd', () => {
  it('runs from a non-git cwd with --config <repo>/pkg/specode.yaml', async () => {
    const repo = tmp('specode-learn-root-');
    const elsewhere = tmp('specode-learn-cwd-');
    const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    mkdirSync(join(repo, 'pkg'));
    writeFileSync(join(repo, 'pkg', 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    const { result, error } = await cmdLearn({ cwd: elsewhere, config: join(repo, 'pkg', 'specode.yaml') });
    expect(error).toBeUndefined();
    expect(result!.scanned).toBe(1);
    expect(existsSync(join(repo, 'pkg', '.specode', 'learn.json'))).toBe(true);
    expect(existsSync(join(elsewhere, '.specode'))).toBe(false);
  });

  it('is still NOT_A_GIT_REPO when the root is outside any work tree', async () => {
    const plain = tmp('specode-learn-plain-');
    writeFileSync(join(plain, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
    const out = await cmdLearn({ cwd: plain });
    expect(out.gitError).toBe('NOT_A_GIT_REPO');
    expect(existsSync(join(plain, '.specode'))).toBe(false);
  });
});
