/**
 * Pipeline path handling against real temp git repos: specode roots below
 * the work-tree top, governance renames/deletions, .gitattributes and
 * preset files, invalid locks, non-regular files, hostile git config, and
 * the no-op `lock`.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  promises as fsp,
  constants as fsConstants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runPipeline, PipelineError } from '../../src/cli/pipeline.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { cmdCheck } from '../../src/cli/commands/check.js';

const CONFIG = `version: 1
mode: enforce
specPaths:
  - "tests/**"
riskTiers:
  tier2: ["src/domain/**"]
  tier1: ["src/**", "tests/**"]
  tier0: ["docs/**", "*.md"]
`;

const tmpRoots: string[] = [];

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });
}

/** The git executable on PATH, found without a shell. */
function whichGit(): string {
  for (const dir of (process.env['PATH'] ?? '').split(delimiter)) {
    const candidate = join(dir, 'git');
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // not in this PATH entry
    }
  }
  throw new Error('git not found on PATH');
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function write(root: string, rel: string, text: string): void {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function newRepo(prefix: string): string {
  const r = mkdtempSync(join(tmpdir(), `specode-pp-${prefix}-`));
  tmpRoots.push(r);
  git(r, ['init', '-q', '-b', 'main']);
  git(r, ['config', 'user.email', 't@t.dev']);
  git(r, ['config', 'user.name', 't']);
  git(r, ['config', 'commit.gpgsign', 'false']);
  return r;
}

function commitAll(r: string, msg: string): void {
  git(r, ['add', '-A']);
  git(r, ['commit', '-qm', msg]);
}

/** Repo with a specode root at `pkg` ('' = top), locked and committed. */
async function lockedRepo(pkg: string, extra: Record<string, string> = {}): Promise<{ top: string; root: string }> {
  const top = newRepo(pkg === '' ? 'top' : 'sub');
  const root = pkg === '' ? top : join(top, pkg);
  write(root, 'specode.yaml', CONFIG);
  write(root, 'tests/a.spec.ts', 'it("a", () => {});\nit("b", () => {});\n');
  write(root, 'tests/日本語.spec.ts', 'it("j", () => {});\n');
  write(root, 'src/a.ts', 'export const a = 1;\n');
  write(top, '.github/workflows/ci.yml', 'on: push\n');
  write(top, 'packages/q/specode.yaml', CONFIG);
  for (const [k, v] of Object.entries(extra)) write(root, k, v);
  const res = await cmdLock({ cwd: root });
  expect(res.error).toBeUndefined();
  commitAll(top, 'init');
  return { top, root };
}

afterAll(() => {
  for (const r of tmpRoots) {
    rmSync(r, { recursive: true, force: true });
  }
});

const kinds = (p: Awaited<ReturnType<typeof runPipeline>>): string[] =>
  (p.specLock?.violations ?? []).map((v) => `${v.kind}:${v.file as string}`).sort();

describe('specode root below the work-tree top (monorepo package / subdirectory)', () => {
  let top: string;
  let root: string;
  beforeAll(async () => {
    ({ top, root } = await lockedRepo('packages/p'));
  });

  it('locks the non-ASCII spec file and is clean right after locking', async () => {
    const lock = JSON.parse(readFileSync(join(root, '.specode.lock.json'), 'utf8')) as { files: Record<string, unknown> };
    expect(Object.keys(lock.files).sort()).toEqual(['tests/a.spec.ts', 'tests/日本語.spec.ts']);
    const p = await runPipeline({ cwd: root });
    expect(p.violations).toEqual([]);
  });

  it('flags a locked-spec edit, re-rooted, exactly as at the top', async () => {
    write(root, 'tests/a.spec.ts', 'it("a", () => {});\nit("b", () => {});\nit("c", () => {});\n');
    try {
      const p = await runPipeline({ cwd: root });
      expect(kinds(p)).toEqual(['modified:tests/a.spec.ts']);
      expect(p.changedSpecFiles).toEqual(['tests/a.spec.ts']);
      expect(p.risk.files.map((f) => f.file)).toEqual(['tests/a.spec.ts']);
      // From a deeper cwd with --config pointing up: same root, same result.
      const deeper = await runPipeline({ cwd: join(root, 'tests'), configPath: '../specode.yaml' });
      expect(kinds(deeper)).toEqual(['modified:tests/a.spec.ts']);
    } finally {
      git(top, ['checkout', '--', '.']);
    }
  });

  it("flags the root's own config, the top-level workflow, and ancestor .gitattributes — not a sibling package", async () => {
    write(root, 'specode.yaml', `${CONFIG}# tweak\n`);
    write(top, '.github/workflows/ci.yml', 'on: pull_request\n');
    write(top, '.gitattributes', '*.ts -diff\n');
    write(top, 'packages/q/specode.yaml', `${CONFIG}# sibling\n`);
    git(top, ['add', '-A']);
    try {
      const p = await runPipeline({ cwd: root });
      expect(kinds(p)).toEqual([
        'governance:../../.gitattributes',
        'governance:../../.github/workflows/ci.yml',
        'governance:specode.yaml',
      ]);
      // Outside files are not scanned with this root's rules.
      expect(p.diff.files.map((f) => f.path)).toEqual(['specode.yaml']);
    } finally {
      git(top, ['reset', '-q', '--hard']);
    }
  });
});

describe('governance: renames, deletions, .gitattributes and preset files', () => {
  let top: string;
  beforeAll(async () => {
    ({ top } = await lockedRepo('', {
      'team.yaml': 'escapeHatches:\n  rules: [type_bypass]\n',
      'specode.yaml': `${CONFIG}presets: ["./team.yaml"]\n`,
    }));
  });

  it('renaming the lock away is a governance violation (and Spec Lock is not silently skipped)', async () => {
    git(top, ['mv', '.specode.lock.json', 'old.lock.json']);
    try {
      const p = await runPipeline({ cwd: top });
      expect(kinds(p)).toEqual(['governance:.specode.lock.json']);
      expect(p.violations.length).toBeGreaterThan(0);
    } finally {
      git(top, ['reset', '-q', '--hard']);
    }
  });

  it('moving a workflow out of .github/workflows is flagged by its old path', async () => {
    git(top, ['mv', '.github/workflows/ci.yml', 'ci.yml.bak']);
    try {
      const p = await runPipeline({ cwd: top });
      expect(kinds(p)).toEqual(['governance:.github/workflows/ci.yml']);
    } finally {
      git(top, ['reset', '-q', '--hard']);
    }
  });

  it('deleting a referenced preset fails closed; dropping the reference is a config change', async () => {
    git(top, ['rm', '-q', 'team.yaml']);
    try {
      await expect(runPipeline({ cwd: top })).rejects.toBeInstanceOf(PipelineError);
      write(top, 'specode.yaml', CONFIG);
      const p = await runPipeline({ cwd: top });
      expect(kinds(p)).toEqual(['governance:specode.yaml']);
    } finally {
      git(top, ['reset', '-q', '--hard']);
    }
  });

  it('editing a local preset file or any .gitattributes is flagged', async () => {
    write(top, 'team.yaml', 'escapeHatches:\n  languages: [python]\n');
    write(top, 'src/.gitattributes', '*.ts -diff\n');
    git(top, ['add', '-A']);
    try {
      const p = await runPipeline({ cwd: top });
      expect(kinds(p)).toEqual(['governance:src/.gitattributes', 'governance:team.yaml']);
    } finally {
      git(top, ['reset', '-q', '--hard']);
    }
  });

  it('a -diff attribute cannot hide an escape hatch from the scan', async () => {
    write(top, '.gitattributes', 'src/** -diff\n');
    write(top, 'src/b.ts', 'export const b = x as any;\n');
    git(top, ['add', '-A']);
    commitAll(top, 'sneaky');
    try {
      const p = await runPipeline({ cwd: top, baseRef: 'HEAD~1', allowSpecChange: true });
      expect(p.escapeViolations.map((v) => `${v.file as string}:${v.line ?? 0}`)).toEqual(['src/b.ts:1']);
    } finally {
      git(top, ['reset', '-q', '--hard', 'HEAD~1']);
    }
  });

  it('a renamed file is rated by its old location too', async () => {
    write(top, 'src/domain/core.ts', 'export const c = 1;\n');
    commitAll(top, 'core');
    mkdirSync(join(top, 'docs'), { recursive: true });
    git(top, ['mv', 'src/domain/core.ts', 'docs/core.ts']);
    try {
      const p = await runPipeline({ cwd: top });
      expect(p.risk.tier).toBe('tier2');
    } finally {
      git(top, ['reset', '-q', '--hard', 'HEAD~1']);
    }
  });
});

describe('invalid lock fails closed', () => {
  let top: string;
  beforeAll(async () => {
    ({ top } = await lockedRepo(''));
  });

  it.each([
    ['malformed JSON', '{\n  "version": 1,\n  nope\n', 3],
    ['schema-invalid', '{"version":2,"lockedAt":"x","files":{}}', undefined],
  ])('%s → blocking invalid_lock violation, even in observe mode', async (_label, text, line) => {
    write(top, '.specode.lock.json', text);
    write(top, 'specode.yaml', CONFIG.replace('mode: enforce', 'mode: observe'));
    try {
      const p = await runPipeline({ cwd: top, allowSpecChange: true });
      const inv = p.violations.find((v) => 'kind' in v && v.kind === 'invalid_lock');
      expect(inv).toMatchObject({ code: 'SPEC_LOCK_VIOLATION', file: '.specode.lock.json' });
      expect(inv?.line).toBe(line);
      expect(inv?.acknowledged).toBeUndefined();
      expect(p.manifestState.status).toBe('invalid');
      const c = await cmdCheck({ cwd: top, 'allow-spec-change': true });
      expect(c.result?.exitCode).toBe(1);
    } finally {
      git(top, ['checkout', '--', '.']);
    }
  });
});

describe('non-regular and unreadable files', () => {
  let top: string;
  beforeAll(async () => {
    ({ top } = await lockedRepo(''));
    const sub = newRepo('submod');
    write(sub, 'x.txt', 'x\n');
    commitAll(sub, 'sub');
    // Gitlink in the diff, untracked embedded repo, symlinks to a dir and outside.
    git(top, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'src/vendor']);
    const nested = join(top, 'src', 'nested');
    mkdirSync(nested, { recursive: true });
    git(nested, ['init', '-q']);
    symlinkSync(join(top, 'src'), join(top, 'src', 'dirlink'));
    symlinkSync(join(sub, 'x.txt'), join(top, 'tests', 'outside.spec.ts'));
  });

  it('check and lock skip gitlinks, embedded repos and symlinks instead of crashing', async () => {
    const p = await runPipeline({ cwd: top, boundaryAll: true });
    expect(p.diff.files.some((f) => f.path === 'src/vendor')).toBe(true);
    expect(p.specFiles).toContain('tests/outside.spec.ts');
    const lock = await cmdLock({ cwd: top });
    expect(lock.error).toBeUndefined();
    expect(lock.result?.fileCount).toBe(2); // the outside symlink is not hashed
  });

  it('an unreadable changed file is a coded FILE_UNREADABLE error', async () => {
    write(top, 'src/secret.ts', 'export const s = 1;\n');
    const original = fsp.readFile;
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const spy = vi.spyOn(fsp, 'readFile').mockImplementation((path, options) => {
      if (String(path).endsWith('secret.ts')) return Promise.reject(denied);
      return original(path, options);
    });
    try {
      const err: unknown = await runPipeline({ cwd: top }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PipelineError);
      expect(err instanceof PipelineError ? err.code : '').toBe('FILE_UNREADABLE');
      expect(err instanceof PipelineError ? err.issues[0]?.path : '').toBe('src/secret.ts');
    } finally {
      spy.mockRestore();
      rmSync(join(top, 'src', 'secret.ts'));
    }
  });
});

describe('lock is idempotent', () => {
  it('a no-op lock leaves the file byte-identical and keeps the committed reason', async () => {
    const top = newRepo('noop');
    write(top, 'specode.yaml', CONFIG);
    write(top, 'tests/a.spec.ts', 'it("a", () => {});\n');
    expect((await cmdLock({ cwd: top, reason: 'initial specs' })).error).toBeUndefined();
    const before = readFileSync(join(top, '.specode.lock.json'), 'utf8');
    const again = await cmdLock({ cwd: top });
    expect(again.result?.unchanged).toBe(true);
    expect(again.result?.reason).toBe('initial specs');
    expect(readFileSync(join(top, '.specode.lock.json'), 'utf8')).toBe(before);
    // A real change rewrites it — but only with a --reason (the audit trail).
    write(top, 'tests/b.spec.ts', 'it("b", () => {});\n');
    expect((await cmdLock({ cwd: top })).error).toBeDefined();
    const changed = await cmdLock({ cwd: top, reason: 'add spec b' });
    expect(changed.result?.unchanged).toBe(false);
    expect(changed.result?.added).toEqual(['tests/b.spec.ts']);
    // A new --reason on unchanged files is an explicit rewrite.
    const relabel = await cmdLock({ cwd: top, reason: 'why' });
    expect(relabel.result?.unchanged).toBe(false);
    expect(relabel.result?.reason).toBe('why');
  });

describe('lock --reason is the audit trail for spec changes', () => {
  it('a content-changing re-lock without --reason fails with a coded, actionable error', async () => {
    const top = newRepo('reason');
    write(top, 'specode.yaml', CONFIG);
    write(top, 'tests/a.spec.ts', 'it("a", () => {});\n');
    expect((await cmdLock({ cwd: top })).error).toBeUndefined();
    write(top, 'tests/a.spec.ts', 'it("a", () => {});\nit("b", () => {});\n');
    const failed = await cmdLock({ cwd: top });
    expect(failed.result).toBeUndefined();
    expect(failed.error).toBeDefined();
    expect(failed.code).toBe('LOCK_REASON_REQUIRED');
    expect(failed.error).toContain('--reason');
    // The lock file is left untouched: no silent re-lock happened.
    const still = await cmdLock({ cwd: top });
    expect(still.error).toBeDefined();
  });

  it('a whitespace-only --reason is no audit trail: the re-lock is refused', async () => {
    const top = newRepo('reason-blank');
    write(top, 'specode.yaml', CONFIG);
    write(top, 'tests/a.spec.ts', 'it("a", () => {});\n');
    expect((await cmdLock({ cwd: top })).error).toBeUndefined();
    write(top, 'tests/a.spec.ts', 'it("a", () => {});\nit("b", () => {});\n');
    const failed = await cmdLock({ cwd: top, reason: '   ' });
    expect(failed.code).toBe('LOCK_REASON_REQUIRED');
  });

  it('the first lock (bootstrap) and a no-op re-lock need no --reason', async () => {
    const top = newRepo('reason-boot');
    write(top, 'specode.yaml', CONFIG);
    write(top, 'tests/a.spec.ts', 'it("a", () => {});\n');
    expect((await cmdLock({ cwd: top })).error).toBeUndefined();
    expect((await cmdLock({ cwd: top })).error).toBeUndefined();
  });

  it('a content-changing re-lock with --reason records it', async () => {
    const top = newRepo('reason-ok');
    write(top, 'specode.yaml', CONFIG);
    write(top, 'tests/a.spec.ts', 'it("a", () => {});\n');
    await cmdLock({ cwd: top, reason: 'initial' });
    write(top, 'tests/c.spec.ts', 'it("c", () => {});\n');
    const ok = await cmdLock({ cwd: top, reason: 'cover parser edge cases' });
    expect(ok.error).toBeUndefined();
    expect(ok.result?.reason).toBe('cover parser edge cases');
  });
});

  it('commenting out a test after locking trips test_count_decreased', async () => {
    const top = newRepo('count');
    write(top, 'specode.yaml', CONFIG);
    write(top, 'tests/a.spec.ts', 'it("a", () => {});\nit("b", () => {});\n');
    await cmdLock({ cwd: top });
    commitAll(top, 'init');
    write(top, 'tests/a.spec.ts', 'it("a", () => {});\n// it("b", () => {});\n');
    const p = await runPipeline({ cwd: top });
    expect(kinds(p)).toEqual(['modified:tests/a.spec.ts', 'test_count_decreased:tests/a.spec.ts']);
  });
});

describe('hostile git config and file names (end to end)', () => {
  it('finds escape hatches in untracked non-ASCII, quoted and whitespace-containing files under color.ui=always', async () => {
    const { top } = await lockedRepo('');
    git(top, ['config', 'color.ui', 'always']);
    git(top, ['config', 'diff.external', '/bin/false']);
    git(top, ['config', 'diff.noprefix', 'true']);
    write(top, 'src/a.ts', 'export const a = 1;\nexport const z = y as any;\n');
    const names = process.platform === 'win32' ? ['ログ.ts', "q't.ts", 'space name.ts'] : ['ログ.ts', 'q"t.ts', 'trail .ts'];
    for (const n of names) write(top, `src/${n}`, 'export const x = y as any;\n');
    const p = await runPipeline({ cwd: top });
    expect(p.escapeViolations.map((v) => v.file as string).sort()).toEqual(
      ['src/a.ts', ...names.map((n) => `src/${n}`)].sort(),
    );
  });

  it('an empty --base is a coded error, not a silent working-tree diff', async () => {
    const { top } = await lockedRepo('');
    const err: unknown = await runPipeline({ cwd: top, baseRef: '' }).catch((e: unknown) => e);
    expect(err instanceof PipelineError ? err.code : '').toBe('BASE_REF_EMPTY');
  });

  it('check spawns git exactly 3 times (rev-parse, diff, one tagged ls-files)', async () => {
    if (process.platform === 'win32') return; // the counting wrapper is a POSIX sh script
    const { top } = await lockedRepo('');
    const bin = mkdtempSync(join(tmpdir(), 'specode-pp-bin-'));
    tmpRoots.push(bin);
    const log = join(bin, 'calls.log');
    const realGit = whichGit();
    // A constant script: the log and git paths come in through the environment,
    // never interpolated into shell code (CWE-78).
    writeFileSync(join(bin, 'git'), '#!/bin/sh\necho "$1" >> "$SPECODE_TEST_GIT_LOG"\nexec "$SPECODE_TEST_REAL_GIT" "$@"\n', { mode: 0o755 });
    const saved = { PATH: process.env['PATH'], log: process.env['SPECODE_TEST_GIT_LOG'], real: process.env['SPECODE_TEST_REAL_GIT'] };
    process.env['PATH'] = `${bin}${delimiter}${saved.PATH ?? ''}`;
    process.env['SPECODE_TEST_GIT_LOG'] = log;
    process.env['SPECODE_TEST_REAL_GIT'] = realGit;
    try {
      const c = await cmdCheck({ cwd: top });
      expect(c.result?.exitCode).toBe(0);
    } finally {
      restoreEnv('PATH', saved.PATH);
      restoreEnv('SPECODE_TEST_GIT_LOG', saved.log);
      restoreEnv('SPECODE_TEST_REAL_GIT', saved.real);
    }
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    expect(calls).toHaveLength(3);
  });
});

describe('diff.relative=true and a specode root below the work-tree top', () => {
  const BOUNDED = `${CONFIG}boundaries:\n  - name: no-infra\n    from: ["src/**"]\n    forbidImports: ["infra/**"]\n`;

  it('changed paths stay root-relative (boundaries included); a sibling dir is outside the root', async () => {
    const { top, root } = await lockedRepo('apps/web', { 'specode.yaml': BOUNDED, 'infra/db.ts': 'export const db = 1;\n' });
    git(top, ['config', 'diff.relative', 'true']);
    write(root, 'src/x.ts', "import { db } from '../infra/db';\nexport const x = db;\n");
    write(top, 'packages/q/src/y.ts', 'export const y = 1;\n');
    commitAll(top, 'change both');
    for (const opts of [{ baseRef: 'HEAD~1' }, { baseRef: 'HEAD~1', includeWorktree: true }]) {
      const p = await runPipeline({ cwd: root, ...opts });
      expect(p.diff.files.map((f) => f.path)).toEqual(['src/x.ts']);
      expect(p.outsideRootPaths).toEqual(['../../packages/q/src/y.ts']);
      expect(p.boundaryViolations.map((v) => v.file)).toEqual(['src/x.ts']);
    }
    // Working-tree check from the same subdirectory.
    write(root, 'src/w.ts', "import { db } from '../infra/db';\nexport const w = db;\n");
    write(top, 'packages/q/src/y.ts', 'export const y = 2;\n');
    git(top, ['add', '-A']);
    const local = await runPipeline({ cwd: root });
    expect(local.diff.files.map((f) => f.path)).toEqual(['src/w.ts']);
    expect(local.boundaryViolations.map((v) => v.file)).toEqual(['src/w.ts']);
  });
});
