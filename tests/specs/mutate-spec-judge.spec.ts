import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateMutationReport, parseMutationReportFile } from '../../src/domain/mutation.js';
import { parseConfig } from '../../src/domain/config.js';
import { cmdMutate } from '../../src/cli/commands/mutate.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { cmdCard } from '../../src/cli/commands/card.js';
import { sha256Hex } from '../../src/adapters/fs.js';
import { mutateView } from '../../src/cli/views-deep.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { RunResult, runCommand } from '../../src/adapters/runner.js';

/**
 * `mutation.judge: spec` scores mutants with `mutation.specCommand` — the
 * locked spec tests only — so the score measures what a human approved,
 * not tests the same change just wrote. It needs `--base` and a clean
 * working tree, and checks `base...HEAD`: a committed spec edit, new spec,
 * re-lock or config change shows up in that diff, an uncommitted or
 * untracked one (e.g. a freshly written lock) is refused as a dirty tree,
 * and the report's SHA is exactly the commit the mutants came from.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function ok(over: Partial<RunResult> = {}): RunResult {
  return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null, ...over };
}

const BASE_SRC = 'export const pos = (x: number) => x > 0;\n';
const CHANGE = 'export const pos = (x: number) => x >= 0;\n';
const SPEC = 'it("pos", () => {});\n';
const SPEC_JUDGE = ['testCommand: ["suite-run"]', 'judge: spec', 'specCommand: ["spec-run"]'];

const mk = (file: string, line: number, kind: 'comparison', original: string, replacement: string) => ({
  id: `L${line}`, file: toPosixPath(file), line, start: 0, end: 1, original, replacement, kind, description: '',
});
const ON_MAIN = { base: 'main' } as const;

function git(dir: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' });
}

/**
 * main: config + src + spec (+ lock). Branch `pr`: the source change, plus
 * whatever `onBranch` does, committed — a clean tree unless a test dirties it.
 */
async function repo(
  mutation: readonly string[],
  opts: { lock?: boolean; onBranch?: (dir: string) => unknown; files?: Record<string, string> } = {},
): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'specode-judge-'));
  dirs.push(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 't@t.dev']);
  git(dir, ['config', 'user.name', 't']);
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'tests', 'specs'), { recursive: true });
  writeFileSync(
    join(dir, 'specode.yaml'),
    ['version: 1', 'specPaths: ["tests/specs/**"]', 'riskTiers:', '  tier2: ["src/**"]', 'mutation:', ...mutation.map((l) => `  ${l}`), ''].join('\n'),
  );
  writeFileSync(join(dir, 'src', 'calc.ts'), BASE_SRC);
  writeFileSync(join(dir, 'tests', 'specs', 'calc.spec.ts'), SPEC);
  for (const [path, content] of Object.entries(opts.files ?? {})) {
    writeFileSync(join(dir, path), content);
  }
  if (opts.lock !== false) expect((await cmdLock({ cwd: dir, reason: 'test' })).error).toBeUndefined();
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'base']);
  git(dir, ['checkout', '-q', '-b', 'pr']);
  writeFileSync(join(dir, 'src', 'calc.ts'), CHANGE);
  await opts.onBranch?.(dir);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'pr']);
  return dir;
}

function recorder(): { runner: typeof runCommand; calls: string[][] } {
  const calls: string[][] = [];
  let n = 0;
  return {
    calls,
    runner: async (argv) => {
      calls.push([...argv]);
      n += 1;
      return n === 1 ? ok() : ok({ exitCode: 1 });
    },
  };
}

const replaceSpecCommand = (d: string) => {
  const cfg = join(d, 'specode.yaml');
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('["spec-run"]', '["true"]'));
};

describe('config: judge and specCommand are optional (Additive-Only)', () => {
  it('absent by default; judge accepts suite|spec only; specCommand needs ≥1 arg', () => {
    const base = 'version: 1\nspecPaths: ["tests/**"]\n';
    const none = parseConfig(base);
    expect(none.ok && none.value.mutation.judge).toBeUndefined();
    expect(none.ok && none.value.mutation.specCommand).toBeUndefined();
    expect(parseConfig(`${base}mutation:\n  judge: spec\n  specCommand: ["x"]\n`).ok).toBe(true);
    expect(parseConfig(`${base}mutation:\n  judge: llm\n`).ok).toBe(false);
    expect(parseConfig(`${base}mutation:\n  specCommand: []\n`).ok).toBe(false);
  });
});

describe('cmdMutate with judge: spec', () => {
  it('runs specCommand (never testCommand) for the baseline and every mutant; the report is bound to HEAD', async () => {
    const dir = await repo(SPEC_JUDGE);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.error).toBeUndefined();
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every((c) => c[0] === 'spec-run')).toBe(true);
    expect(res.result!.judge).toBe('spec');
    const file = parseMutationReportFile(readFileSync(join(dir, '.specode', 'mutation.json'), 'utf8'));
    expect(file?.judge).toBe('spec');
    expect(file?.sha).toBe(git(dir, ['rev-parse', 'HEAD']).trim());
  });

  it('works without testCommand: the spec judge does not need the full suite', async () => {
    const dir = await repo(['judge: spec', 'specCommand: ["spec-run"]']);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.error).toBeUndefined();
    expect(calls[0]?.[0]).toBe('spec-run');
  });

  it('missing specCommand → MUTATION_NOT_CONFIGURED pointing at specCommand', async () => {
    const dir = await repo(['testCommand: ["suite-run"]', 'judge: spec']);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.code).toBe('MUTATION_NOT_CONFIGURED');
    expect(res.issues?.[0]?.fix).toContain('specCommand');
    expect(calls).toEqual([]);
  });

  it('without --base → MUTATION_BASE_REQUIRED, nothing runs', async () => {
    const dir = await repo(SPEC_JUDGE);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir }, { runCommandImpl: runner });
    expect(res.code).toBe('MUTATION_BASE_REQUIRED');
    expect(res.issues?.[0]?.fix).toContain('--base');
    expect(calls).toEqual([]);
  });

  it.each([
    ['no lock file', { lock: false }],
    ['a locked spec edited', { onBranch: (d: string) => writeFileSync(join(d, 'tests', 'specs', 'calc.spec.ts'), `${SPEC}it("x", () => {});\n`) }],
    ['a locked spec deleted', { onBranch: (d: string) => rmSync(join(d, 'tests', 'specs', 'calc.spec.ts')) }],
    ['a new spec not locked', { onBranch: (d: string) => writeFileSync(join(d, 'tests', 'specs', 'new.spec.ts'), SPEC) }],
    ['a new spec plus a re-lock', {
      onBranch: async (d: string) => {
        writeFileSync(join(d, 'tests', 'specs', 'new.spec.ts'), SPEC);
        expect((await cmdLock({ cwd: d, reason: 'sneak' })).error).toBeUndefined();
      },
    }],
    ['specCommand replaced by an always-passing command', { onBranch: replaceSpecCommand }],
  ])('committed on the branch: %s → MUTATION_SPEC_UNLOCKED, nothing runs, no report', async (_l, opts) => {
    const dir = await repo(SPEC_JUDGE, opts);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.code).toBe('MUTATION_SPEC_UNLOCKED');
    expect(res.error).toContain('MUTATION_SPEC_UNLOCKED');
    expect(res.issues?.[0]?.message).toMatch(/^Why: /);
    // The fix must be actionable in this PR: re-locking here would itself be a governance change.
    expect(res.issues?.[0]?.fix).toMatch(/own PR/);
    expect(res.issues?.[0]?.fix).not.toMatch(/specode lock/);
    expect(calls).toEqual([]);
    expect(existsSync(join(dir, '.specode', 'mutation.json'))).toBe(false);
  });

  it.each([
    ['an uncommitted source edit', (d: string) => writeFileSync(join(d, 'src', 'calc.ts'), `${CHANGE}// wip\n`)],
    ['an uncommitted specode.yaml edit', replaceSpecCommand],
    ['an untracked lock covering an untracked spec', async (d: string) => {
      writeFileSync(join(d, 'tests', 'specs', 'new.spec.ts'), SPEC);
      expect((await cmdLock({ cwd: d, reason: 'sneak' })).error).toBeUndefined();
    }],
  ])('%s → MUTATION_DIRTY_WORKTREE, nothing runs', async (_l, dirty) => {
    const dir = await repo(SPEC_JUDGE);
    await dirty(dir);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.code).toBe('MUTATION_DIRTY_WORKTREE');
    expect(res.issues?.[0]?.message).toMatch(/^Why: /);
    expect(res.issues?.[0]?.fix).toMatch(/[Cc]ommit/);
    expect(calls).toEqual([]);
  });

  it('no lock on the base: a lock written now (untracked) cannot certify specs → MUTATION_DIRTY_WORKTREE', async () => {
    const dir = await repo(SPEC_JUDGE, { lock: false });
    expect((await cmdLock({ cwd: dir, reason: 'sneak' })).error).toBeUndefined();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: recorder().runner });
    expect(res.code).toBe('MUTATION_DIRTY_WORKTREE');
  });

  it('specode\'s own state files do not make the tree dirty', async () => {
    const dir = await repo(SPEC_JUDGE);
    mkdirSync(join(dir, '.specode'), { recursive: true });
    writeFileSync(join(dir, '.specode', 'mutation.json'), '{}');
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: recorder().runner });
    expect(res.error).toBeUndefined();
  });

  it('a recognised runner runs the locked spec files only, recorded as locked-files scope', async () => {
    const dir = await repo(['judge: spec', 'specCommand: ["npx", "vitest", "run", "tests/specs"]']);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.error).toBeUndefined();
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) {
      // `--` before the runner proves npm forwards the appended args.
      expect(c).toEqual(['npx', '--', 'vitest', 'run', 'tests/specs/calc.spec.ts']);
    }
    const file = parseMutationReportFile(readFileSync(join(dir, '.specode', 'mutation.json'), 'utf8'));
    expect(file?.specScope).toBe('locked-files');
  });

  it('an unverifiable command runs as-is but the report records scope command', async () => {
    const dir = await repo(SPEC_JUDGE);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.error).toBeUndefined();
    expect(calls.every((c) => c[0] === 'spec-run')).toBe(true);
    const file = parseMutationReportFile(readFileSync(join(dir, '.specode', 'mutation.json'), 'utf8'));
    expect(file?.specScope).toBe('command');
  });

  it('a locked JSON fixture is never passed to the runner (explicit collection would fail)', async () => {
    const dir = await repo(['judge: spec', 'specCommand: ["npx", "vitest", "run"]'], {
      files: { 'tests/specs/expected.json': '{}\n' },
    });
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.error).toBeUndefined();
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) {
      expect(c).toEqual(['npx', '--', 'vitest', 'run', 'tests/specs/calc.spec.ts']);
    }
    const file = parseMutationReportFile(readFileSync(join(dir, '.specode', 'mutation.json'), 'utf8'));
    expect(file?.specScope).toBe('locked-files');
  });

  it('a vitest filter matching an unlocked same-suffixed test runs as-is, scope command', async () => {
    const dir = await repo(['judge: spec', 'specCommand: ["npx", "vitest", "run", "tests/specs"]'], {
      // vitest filters are substring matches: `tests/specs/calc.spec.ts`
      // would also select this unlocked file — so nothing is rewritten.
      onBranch: (d) => {
        mkdirSync(join(d, 'packages', 'billing', 'tests', 'specs'), { recursive: true });
        writeFileSync(join(d, 'packages/billing/tests/specs/calc.spec.ts'), SPEC);
      },
    });
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.error).toBeUndefined();
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every((c) => c.join(' ') === 'npx vitest run tests/specs')).toBe(true);
    const file = parseMutationReportFile(readFileSync(join(dir, '.specode', 'mutation.json'), 'utf8'));
    expect(file?.specScope).toBe('command');
  });

  it('npm run <script> is not a verifiable runner call: it runs as-is, scope command', async () => {
    const dir = await repo(['judge: spec', 'specCommand: ["npm", "run", "vitest"]']);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(res.error).toBeUndefined();
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every((c) => c.join(' ') === 'npm run vitest')).toBe(true);
    const file = parseMutationReportFile(readFileSync(join(dir, '.specode', 'mutation.json'), 'utf8'));
    expect(file?.specScope).toBe('command');
  });

  it('CRLF sources: the card still shows the survivor question (sources hash the raw bytes)', async () => {
    const CRLF = CHANGE.replace(/\n/g, '\r\n');
    const dir = await repo(SPEC_JUDGE, {
      onBranch: (d) => writeFileSync(join(d, 'src', 'calc.ts'), CRLF),
    });
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: async () => ok() });
    expect(res.error).toBeUndefined();
    expect(res.result!.report.survived).toBeGreaterThan(0);
    const file = parseMutationReportFile(readFileSync(join(dir, '.specode', 'mutation.json'), 'utf8'));
    expect(file?.sources?.['src/calc.ts']).toBe(sha256Hex(CRLF));
    const card = await cmdCard({ cwd: dir, 'no-llm': true }, {});
    expect(card.result!.markdown).toContain('Spec Gaps');
    expect(card.result!.markdown).toContain('src/calc.ts');
  });

  it('the report hashes the sources the mutants came from', async () => {
    const dir = await repo(SPEC_JUDGE);
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: recorder().runner });
    expect(res.error).toBeUndefined();
    const file = parseMutationReportFile(readFileSync(join(dir, '.specode', 'mutation.json'), 'utf8'));
    expect(file?.sources?.['src/calc.ts']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a failing spec baseline points at specCommand, not testCommand', async () => {
    const dir = await repo(SPEC_JUDGE);
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: async () => ok({ exitCode: 1 }) });
    expect(res.code).toBe('MUTATION_BASELINE_FAILED');
    expect(res.issues?.[0]?.fix).toContain('mutation.specCommand');
    expect(res.issues?.[0]?.fix).not.toContain('testCommand');
  });

  it('a spec baseline that rewrites a source points at specCommand', async () => {
    const dir = await repo(SPEC_JUDGE);
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN }, {
      runCommandImpl: async () => {
        writeFileSync(join(dir, 'src', 'calc.ts'), `${CHANGE}// formatted\n`);
        return ok();
      },
    });
    expect(res.code).toBe('MUTATION_SOURCE_CHANGED');
    expect(res.issues?.[0]?.fix).toContain('mutation.specCommand');
  });

  it('dry-run hint names the judge command that is missing', () => {
    const report = evaluateMutationReport([], 0.8);
    const text = (judge: 'suite' | 'spec') =>
      mutateView(true).text({ report, mutantsPlanned: 2, testCommandConfigured: false, judge, exitCode: 0 }, false).stdout ?? '';
    expect(text('spec')).toContain('mutation.specCommand');
    expect(text('suite')).toContain('mutation.testCommand');
  });

  it('a passing score still lists surviving mutants as questions (exit code unchanged)', () => {
    const report = evaluateMutationReport(
      [
        { mutant: mk('src/a.ts', 1, 'comparison', '>=', '>'), outcome: 'killed', durationMs: 1 },
        { mutant: mk('src/b.ts', 2, 'comparison', '<', '<='), outcome: 'killed', durationMs: 1 },
        { mutant: mk('src/c.ts', 3, 'comparison', '===', '!=='), outcome: 'survived', durationMs: 1 },
      ],
      0.5,
    );
    expect(report.passed).toBe(true);
    const out = mutateView(false).text(
      { report, mutantsPlanned: 3, testCommandConfigured: true, judge: 'suite', exitCode: 0 },
      false,
    ).stdout ?? '';
    expect(out).toContain('src/c.ts:3');
    expect(out).toMatch(/Spec gap:/);
  });

  it('a spec score only says (locked specs) when the run was restricted to locked files', () => {
    const report = evaluateMutationReport(
      [{ mutant: mk('src/a.ts', 1, 'comparison', '>=', '>'), outcome: 'killed', durationMs: 1 }],
      0.8,
    );
    const line = (specScope?: 'locked-files' | 'command') =>
      mutateView(false).text({ report, mutantsPlanned: 1, testCommandConfigured: true, judge: 'spec', ...(specScope !== undefined ? { specScope } : {}), exitCode: 0 }, false).stdout ?? '';
    expect(line('locked-files')).toContain('(locked specs)');
    expect(line('command')).not.toContain('(locked specs)');
  });

  it('dry-run plans without the base, tree and lock checks (it runs nothing)', async () => {
    const dir = await repo(SPEC_JUDGE, { lock: false });
    writeFileSync(join(dir, 'src', 'calc.ts'), `${CHANGE}// wip\n`);
    const res = await cmdMutate({ cwd: dir, ...ON_MAIN, 'dry-run': true });
    expect(res.error).toBeUndefined();
    expect(res.result!.mutantsPlanned).toBeGreaterThan(0);
  });
});

describe('cmdMutate default judge stays the whole suite', () => {
  it('runs testCommand, records judge: suite, and needs neither --base nor a clean tree', async () => {
    const dir = await repo(['testCommand: ["suite-run"]', 'judge: suite']);
    writeFileSync(join(dir, 'src', 'calc.ts'), `export const pos = (x: number) => x >= 1;\n`);
    const { runner, calls } = recorder();
    const res = await cmdMutate({ cwd: dir }, { runCommandImpl: runner });
    expect(res.error).toBeUndefined();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c[0] === 'suite-run')).toBe(true);
    expect(res.result!.judge).toBe('suite');
  });

  it('specCommand without judge: spec is ignored — and mutate says so on stderr', async () => {
    const dir = await repo(['testCommand: ["suite-run"]', 'specCommand: ["spec-run"]']);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const { runner, calls } = recorder();
    await cmdMutate({ cwd: dir, ...ON_MAIN }, { runCommandImpl: runner });
    expect(calls.every((c) => c[0] === 'suite-run')).toBe(true);
    const said = err.mock.calls.map((c) => String(c[0])).join('');
    expect(said).toMatch(/specCommand is set but mutation\.judge is not spec/);
  });
});
