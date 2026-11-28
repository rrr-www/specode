/**
 * `specode evidence` binds a run to HEAD, so the tree that ran must BE HEAD.
 * Only specode's own state files (known names below `<root>/.specode/`) are
 * exempt — not the whole directory — rename sources count as dirty, and the
 * tree is checked again after the command ran.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cmdEvidence } from '../../src/cli/commands/evidence.js';
import { toFailure } from '../../src/cli/errors.js';
import {
  OWN_STATE_FILES,
  dirtyPathsFromPorcelain,
  isOwnStateFile,
  parsePorcelain,
  trackedChangesFromPorcelain,
} from '../../src/domain/evidence-recording.js';
import { parseEvidenceFile } from '../../src/domain/evidence.js';
import { toPosixPath } from '../../src/domain/types.js';
import { EVIDENCE_FILE, MUTATION_REPORT_FILE } from '../../src/cli/pipeline.js';
import { REMEDIATE_FILE } from '../../src/cli/commands/remediate.js';
import { AUDIT_FILE } from '../../src/cli/commands/audit.js';
import { LEARN_FILE } from '../../src/cli/commands/learn.js';
import type { RunResult, runCommand } from '../../src/adapters/runner.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function ok(over: Partial<RunResult> = {}): RunResult {
  return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null, ...over };
}

const nul = (...entries: string[]) => [...entries, ''].join('\0');

describe('domain: porcelain parsing', () => {
  it('reports both sides of a rename / copy', () => {
    const text = nul(' M src/a.ts', '?? new.txt', 'R  b2.ts', 'b1.ts', 'C  c2.ts', 'c1.ts', 'D  gone.ts');
    expect(parsePorcelain(text)).toEqual([
      { xy: ' M', path: 'src/a.ts' },
      { xy: '??', path: 'new.txt' },
      { xy: 'R ', path: 'b2.ts', origPath: 'b1.ts' },
      { xy: 'C ', path: 'c2.ts', origPath: 'c1.ts' },
      { xy: 'D ', path: 'gone.ts' },
    ]);
    expect(dirtyPathsFromPorcelain(text)).toEqual(['src/a.ts', 'new.txt', 'b2.ts', 'b1.ts', 'c2.ts', 'c1.ts', 'gone.ts']);
    expect(trackedChangesFromPorcelain(text)).toEqual(['src/a.ts', 'b2.ts', 'b1.ts', 'c2.ts', 'c1.ts', 'gone.ts']);
  });

  it('a rename INTO `.specode/` keeps its source path dirty', () => {
    const text = nul('R  .specode/evidence.json', 'src/a.ts');
    expect(dirtyPathsFromPorcelain(text)).toEqual(['src/a.ts']);
    expect(dirtyPathsFromPorcelain(nul('R  .specode/a.ts', 'src/a.ts'))).toEqual(['.specode/a.ts', 'src/a.ts']);
  });

  it('exempts exactly the known state files, directly below `<prefix>.specode/`', () => {
    for (const name of OWN_STATE_FILES) {
      expect(isOwnStateFile(`.specode/${name}`, '')).toBe(true);
      expect(isOwnStateFile(`pkg/.specode/${name}`, 'pkg/')).toBe(true);
      // The work-tree top's `.specode/` is NOT the state of a root at `pkg/`.
      expect(isOwnStateFile(`.specode/${name}`, 'pkg/')).toBe(false);
      expect(isOwnStateFile(`pkg/.specode/${name}`, '')).toBe(false);
      expect(isOwnStateFile(`.specode/sub/${name}`, '')).toBe(false);
      expect(isOwnStateFile(`src/.specode/${name}`, '')).toBe(false);
    }
    for (const p of ['.specode/run.sh', '.specode/a.ts', '.specode/evidence.json.bak', '.specode/', '.specode', '.specode/Evidence.json']) {
      expect(isOwnStateFile(p, '')).toBe(false);
    }
    const text = nul(' M .specode/run.sh', '?? .specode/evidence.json', ' M pkg/.specode/mutation.json');
    expect(dirtyPathsFromPorcelain(text)).toEqual(['.specode/run.sh', 'pkg/.specode/mutation.json']);
    expect(dirtyPathsFromPorcelain(text, 'pkg/')).toEqual(['.specode/run.sh', '.specode/evidence.json']);
  });

  it('the exempt list is exactly the files the commands write', () => {
    const written = [EVIDENCE_FILE, MUTATION_REPORT_FILE, REMEDIATE_FILE, AUDIT_FILE, LEARN_FILE].map((p) => toPosixPath(p) as string);
    expect(OWN_STATE_FILES.map((n) => `.specode/${n}`).sort()).toEqual([...written].sort());
  });

  it('PBT: every path of every entry is dirty unless it is an own state file', () => {
    const seg = fc.constantFrom('src', '.specode', 'pkg', 'a.ts', 'evidence.json', 'run.sh', 'learn.json');
    const path = fc.array(seg, { minLength: 1, maxLength: 4 }).map((s) => s.join('/'));
    const entry = fc.oneof(
      fc.record({ xy: fc.constantFrom(' M', 'M ', '??', 'D ', 'A '), path }),
      fc.record({ xy: fc.constantFrom('R ', 'RM', 'C '), path, origPath: path }),
    );
    fc.assert(
      fc.property(fc.array(entry, { maxLength: 8 }), fc.constantFrom('', 'pkg/'), (entries, prefix) => {
        const text = nul(...entries.flatMap((e) => ('origPath' in e ? [`${e.xy} ${e.path}`, e.origPath] : [`${e.xy} ${e.path}`])));
        const all = entries.flatMap((e) => ('origPath' in e ? [e.path, e.origPath] : [e.path]));
        expect(dirtyPathsFromPorcelain(text, prefix)).toEqual(all.filter((p) => !isOwnStateFile(p, prefix)));
      }),
    );
  });
});

interface Fixture {
  readonly top: string;
  readonly git: (args: readonly string[]) => string;
  readonly write: (rel: string, text: string) => void;
}

function repo(files: Record<string, string>): Fixture {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'specode-evdirty-')));
  dirs.push(top);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: top, shell: false, encoding: 'utf8' }).trim();
  const write = (rel: string, text: string) => {
    mkdirSync(dirname(join(top, rel)), { recursive: true });
    writeFileSync(join(top, rel), text);
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { top, git, write };
}

const CONFIG = 'version: 1\nspecPaths: ["tests/**"]\n';
const counting = () => {
  const state = { runs: 0 };
  const runner: typeof runCommand = async () => (state.runs++, ok());
  return { state, runner };
};

describe('evidence: only known state files are exempt from the dirty check', () => {
  it('(a) a modified tracked script below `.specode/` refuses the recording', async () => {
    const f = repo({ 'specode.yaml': CONFIG, '.specode/run.sh': 'exit 1\n' });
    f.write('.specode/run.sh', 'exit 0\n');
    const { state, runner } = counting();
    const res = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['sh', '.specode/run.sh'], { runCommandImpl: runner });
    expect(res.code).toBe('EVIDENCE_DIRTY_WORKTREE');
    expect(res.issues?.[0]?.path).toBe('.specode/run.sh:1');
    expect(state.runs).toBe(0);
    expect(existsSync(join(f.top, '.specode', 'evidence.json'))).toBe(false);
  });

  it('(b) a staged rename into `.specode/` refuses the recording (source and target are dirty)', async () => {
    const f = repo({ 'specode.yaml': CONFIG, 'src/a.ts': 'export const a = 1;\n' });
    mkdirSync(join(f.top, '.specode'));
    f.git(['mv', 'src/a.ts', '.specode/a.ts']);
    const { state, runner } = counting();
    const res = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(res.code).toBe('EVIDENCE_DIRTY_WORKTREE');
    expect(res.error).toContain('src/a.ts');
    expect(state.runs).toBe(0);
  });

  it('(b) a staged rename onto a state file name still reports the deleted source', async () => {
    const f = repo({ 'specode.yaml': CONFIG, 'src/a.json': '{}\n' });
    mkdirSync(join(f.top, '.specode'));
    f.git(['mv', 'src/a.json', '.specode/audit.json']);
    const res = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['node', '-e', '0'], { runCommandImpl: counting().runner });
    expect(res.code).toBe('EVIDENCE_DIRTY_WORKTREE');
    expect(res.issues?.[0]?.path).toBe('src/a.json:1');
  });

  it('(c) with the root at `pkg/`, the top-level `.specode/` is not exempt — `pkg/.specode/` state is', async () => {
    const f = repo({ 'pkg/specode.yaml': CONFIG, '.specode/evidence.json': '{}\n' });
    const config = join('pkg', 'specode.yaml');
    const { state, runner } = counting();
    const first = await cmdEvidence({ cwd: f.top, config, kind: 'tests' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(first.error).toBeUndefined();
    f.write('pkg/.specode/learn.json', '{}\n');
    const second = await cmdEvidence({ cwd: f.top, config, kind: 'lint' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(second.error).toBeUndefined();
    expect(state.runs).toBe(2);
    f.write('.specode/evidence.json', '{"edited":true}\n');
    const third = await cmdEvidence({ cwd: f.top, config, kind: 'e2e' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(third.code).toBe('EVIDENCE_DIRTY_WORKTREE');
    expect(third.issues?.[0]?.path).toBe('.specode/evidence.json:1');
    expect(state.runs).toBe(2);
  });

  it('every known state file (tracked-modified or untracked) is exempt', async () => {
    const f = repo({ 'specode.yaml': CONFIG, '.specode/audit.json': '{}\n' });
    f.write('.specode/audit.json', '{"v":2}\n');
    for (const name of ['remediate.json', 'learn.json', 'mutation.json']) f.write(`.specode/${name}`, '{}\n');
    const res = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['node', '-e', '0'], { runCommandImpl: counting().runner });
    expect(res.error).toBeUndefined();
    expect(res.result!.recorded!.kind).toBe('tests');
  });
});

describe('evidence: the tree is re-checked after the command ran', () => {
  it('a tracked file changed during the run: EVIDENCE_TREE_CHANGED, nothing recorded', async () => {
    const f = repo({ 'specode.yaml': CONFIG, 'src/a.ts': 'export const a = 1;\n' });
    const runner: typeof runCommand = async () => {
      f.write('src/a.ts', 'export const a = 2;\n');
      return ok();
    };
    const res = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(res.result).toBeUndefined();
    expect(res.code).toBe('EVIDENCE_TREE_CHANGED');
    const failure = toFailure('evidence', res);
    expect(failure.file).toBe('src/a.ts');
    expect(failure.line).toBe(1);
    expect(failure.why.length).toBeGreaterThan(0);
    expect(failure.fix.length).toBeGreaterThan(0);
    expect(existsSync(join(f.top, '.specode', 'evidence.json'))).toBe(false);
  });

  it('a tracked file deleted or staged during the run is refused as well', async () => {
    const f = repo({ 'specode.yaml': CONFIG, 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 1;\n' });
    const del = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['node', '-e', '0'], {
      runCommandImpl: async () => (rmSync(join(f.top, 'src/a.ts')), ok()),
    });
    expect(del.code).toBe('EVIDENCE_TREE_CHANGED');
    f.git(['checkout', '--', 'src/a.ts']);
    const staged = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['node', '-e', '0'], {
      runCommandImpl: async () => (f.write('src/c.ts', 'export const c = 1;\n'), f.git(['add', 'src/c.ts']), ok()),
    });
    expect(staged.code).toBe('EVIDENCE_TREE_CHANGED');
    expect(staged.error).toContain('src/c.ts');
  });

  it('untracked files the command itself produced do not block THIS record (they block the next run)', async () => {
    const f = repo({ 'specode.yaml': CONFIG, 'src/a.ts': 'export const a = 1;\n' });
    const runner: typeof runCommand = async () => (f.write('coverage/out.txt', 'x\n'), ok());
    const first = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(first.error).toBeUndefined();
    expect(parseEvidenceFile(readFileSync(join(f.top, '.specode', 'evidence.json'), 'utf8'))!.records.map((r) => r.kind)).toEqual(['tests']);
    const second = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(second.code).toBe('EVIDENCE_DIRTY_WORKTREE');
  });

  it('a clean run still records, bound to HEAD', async () => {
    const f = repo({ 'specode.yaml': CONFIG });
    const res = await cmdEvidence({ cwd: f.top, kind: 'tests' }, ['node', '-e', '0'], { runCommandImpl: async () => ok() });
    expect(res.result!.recorded!.sha).toBe(f.git(['rev-parse', 'HEAD']));
  });
});
