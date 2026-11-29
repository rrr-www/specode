import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evaluateEvidence,
  parseEvidenceFile,
  parseEvidenceFileDetailed,
  rejectedEvidenceViolations,
  upsertEvidenceRecord,
} from '../../src/domain/evidence.js';
import {
  checkEvidenceRequest,
  dirtyPathsFromPorcelain,
  dirtyWorktreeRefusal,
} from '../../src/domain/evidence-recording.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { EvidenceFile, EvidenceRecord } from '../../src/domain/evidence.js';
import { parseConfig } from '../../src/domain/config.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { cmdEvidence } from '../../src/cli/commands/evidence.js';
import type { runCommand } from '../../src/adapters/runner.js';

const SHA = 'a'.repeat(40) as CommitSha;
const OTHER = 'b'.repeat(40) as CommitSha;

function rec(overrides: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    version: 1,
    kind: 'tests',
    sha: SHA,
    recordedAt: '2026-01-01T00:00:00Z',
    command: ['npm', 'test'],
    exitCode: 0,
    durationMs: 100,
    ...overrides,
  };
}

function fileWith(records: readonly EvidenceRecord[]): EvidenceFile {
  return { version: 1, records: [...records] };
}

// ---------- parseEvidenceFile ----------

describe('parseEvidenceFile', () => {
  it('round-trips a valid file and rejects malformed input', () => {
    const good = fileWith([rec()]);
    expect(parseEvidenceFile(JSON.stringify(good))?.records).toHaveLength(1);
    expect(parseEvidenceFile('{bad')).toBeNull();
    expect(parseEvidenceFile('{"version":2,"records":[]}')).toBeNull();
    // A bad record no longer discards the whole file (it used to return null).
    expect(parseEvidenceFile('{"version":1,"records":[{"kind":1}]}')).toEqual({ version: 1, records: [] });
    expect(parseEvidenceFile('[]')).toBeNull();
  });

  it('keeps valid records when one record is invalid, and reports the bad one with its line', () => {
    const text = JSON.stringify(
      { version: 1, records: [rec({ kind: 'bench' }), rec({ kind: 'k'.repeat(65) }), rec({ kind: 'tests' }), 5] },
      null,
      2,
    );
    const parsed = parseEvidenceFileDetailed(text);
    expect(parsed.file?.records.map((r) => r.kind)).toEqual(['bench', 'tests']);
    expect(parsed.rejected).toHaveLength(2);
    const [long, num] = parsed.rejected;
    expect(long).toMatchObject({ index: 1, kind: 'k'.repeat(65) });
    expect(text.split('\n')[long!.line - 1]).toContain('k'.repeat(65));
    expect(num).toMatchObject({ index: 3, kind: null, line: 1 });
    expect(num!.reason).toContain('record:');
    const v = rejectedEvidenceViolations(parsed.rejected, toPosixPath('.specode/evidence.json'));
    expect(v.map((x) => x.code)).toEqual(['EVIDENCE_INVALID', 'EVIDENCE_INVALID']);
    expect(v[0]!.file).toBe('.specode/evidence.json');
    expect(v[0]!.line).toBe(long!.line);
    expect(v[0]!.fix).toContain('--kind');
    expect(v[1]!.fix).toContain('<kind>');
  });

  it('rejects duplicate kinds (first wins) and records beyond the cap', () => {
    const many = Array.from({ length: 101 }, (_, i) => rec({ kind: `k${i}` }));
    const parsed = parseEvidenceFileDetailed(JSON.stringify({ version: 1, records: [rec(), rec({ exitCode: 1 }), ...many] }));
    expect(parsed.file?.records).toHaveLength(100);
    expect(parsed.file?.records[0]!.exitCode).toBe(0);
    expect(parsed.rejected.map((r) => r.reason)).toEqual([
      "duplicate kind 'tests'",
      'more than 100 records',
      'more than 100 records',
    ]);
  });
});

// ---------- upsertEvidenceRecord ----------

describe('upsertEvidenceRecord', () => {
  it('replaces the record of the same kind, keeps others', () => {
    const f = fileWith([rec({ kind: 'tests' }), rec({ kind: 'bench' })]);
    const next = upsertEvidenceRecord(f, rec({ kind: 'tests', exitCode: 1 }));
    expect(next.records).toHaveLength(2);
    const t = next.records.find((r) => r.kind === 'tests');
    expect(t?.exitCode).toBe(1);
    expect(next.records.find((r) => r.kind === 'bench')?.exitCode).toBe(0);
  });

  it('keeps records sorted by kind (deterministic)', () => {
    const f = fileWith([]);
    const next = upsertEvidenceRecord(
      upsertEvidenceRecord(f, rec({ kind: 'zeta' })),
      rec({ kind: 'alpha' }),
    );
    expect(next.records.map((r) => r.kind)).toEqual(['alpha', 'zeta']);
  });

  it('does not mutate the input file object', () => {
    const f = fileWith([rec({ kind: 'tests' })]);
    const before = JSON.stringify(f);
    upsertEvidenceRecord(f, rec({ kind: 'tests', exitCode: 1 }));
    expect(JSON.stringify(f)).toBe(before);
  });
});

// ---------- evaluateEvidence ----------

describe('evaluateEvidence', () => {
  it('reports nothing when no kinds are required', () => {
    const v = evaluateEvidence(null, SHA, []);
    expect(v).toEqual([]);
  });

  it('EVIDENCE_MISSING when a required kind has no record', () => {
    const v = evaluateEvidence(fileWith([rec({ kind: 'bench' })]), SHA, ['tests']);
    expect(v).toHaveLength(1);
    expect(v[0]!.code).toBe('EVIDENCE_MISSING');
    expect(v[0]!.message).toContain('tests');
  });

  it('EVIDENCE_STALE when the record SHA differs from HEAD', () => {
    const v = evaluateEvidence(fileWith([rec({ kind: 'tests', sha: OTHER })]), SHA, ['tests']);
    expect(v[0]!.code).toBe('EVIDENCE_STALE');
  });

  it('EVIDENCE_FAILED when the recorded run exited non-zero', () => {
    const v = evaluateEvidence(fileWith([rec({ kind: 'tests', exitCode: 1 })]), SHA, ['tests']);
    expect(v[0]!.code).toBe('EVIDENCE_FAILED');
  });

  it('fresh + passing required kind yields no violations', () => {
    expect(evaluateEvidence(fileWith([rec()]), SHA, ['tests'])).toEqual([]);
  });

  it('non-required kinds never produce violations', () => {
    const f = fileWith([rec({ kind: 'optional', sha: OTHER, exitCode: 1 })]);
    expect(evaluateEvidence(f, SHA, [])).toEqual([]);
  });

  it('missing file behaves like missing kinds', () => {
    const v = evaluateEvidence(null, SHA, ['tests']);
    expect(v[0]!.code).toBe('EVIDENCE_MISSING');
  });

  it('EVIDENCE_COMMAND_MISMATCH when the recorded command is not the configured one', () => {
    const f = fileWith([rec({ kind: 'tests', command: ['true'] })]);
    const v = evaluateEvidence(f, SHA, ['tests'], { tests: ['npm', 'test'] });
    expect(v.map((x) => x.code)).toEqual(['EVIDENCE_COMMAND_MISMATCH']);
    expect(v[0]!.fix).toContain('npm test');
    expect(evaluateEvidence(fileWith([rec()]), SHA, ['tests'], { tests: ['npm', 'test'] })).toEqual([]);
    expect(evaluateEvidence(fileWith([rec({ command: ['npm'] })]), SHA, ['tests'], { tests: ['npm', 'test'] })[0]!.code)
      .toBe('EVIDENCE_COMMAND_MISMATCH');
  });

  it('stale check is skipped when HEAD is unavailable', () => {
    const v = evaluateEvidence(fileWith([rec({ kind: 'tests', sha: OTHER })]), null, ['tests']);
    expect(v).toEqual([]);
    const missing = evaluateEvidence(fileWith([]), null, ['tests']);
    expect(missing[0]!.code).toBe('EVIDENCE_MISSING');
  });
});

// ---------- recording pre-checks ----------

describe('dirtyPathsFromPorcelain', () => {
  it('lists modified, untracked and renamed paths (both sides of a rename) but never specode state files', () => {
    const text = [' M src/a.ts', '?? new.txt', 'R  b2.ts', 'b1.ts', '?? .specode/evidence.json', ' M .specode/mutation.json', ''].join('\0');
    expect(dirtyPathsFromPorcelain(text)).toEqual(['src/a.ts', 'new.txt', 'b2.ts', 'b1.ts']);
    expect(dirtyPathsFromPorcelain('')).toEqual([]);
  });

  it('dirtyWorktreeRefusal is null when clean and truncates long lists', () => {
    expect(dirtyWorktreeRefusal([])).toBeNull();
    const many = Array.from({ length: 7 }, (_, i) => toPosixPath(`f${i}`));
    const r = dirtyWorktreeRefusal(many)!;
    expect(r.code).toBe('EVIDENCE_DIRTY_WORKTREE');
    expect(r.message).toContain('(+2)');
    expect(dirtyWorktreeRefusal([toPosixPath('a')])!.message).not.toContain('(+');
  });
});

describe('checkEvidenceRequest', () => {
  const ok = { kind: 'tests', argv: ['npm', 'test'], existing: null };
  it('accepts a valid request', () => {
    expect(checkEvidenceRequest(ok)).toBeNull();
    expect(checkEvidenceRequest({ ...ok, expected: ['npm', 'test'] })).toBeNull();
  });
  it.each([
    ['kind over 64 chars', { ...ok, kind: 'k'.repeat(65) }],
    ['more than 64 argv entries', { ...ok, argv: Array.from({ length: 65 }, () => 'x') }],
    ['an empty argv entry', { ...ok, argv: ['npm', ''] }],
  ])('EVIDENCE_INVALID for %s', (_l, req) => {
    expect(checkEvidenceRequest(req)?.code).toBe('EVIDENCE_INVALID');
  });
  it('EVIDENCE_TOO_MANY_KINDS only for a NEW kind at the cap', () => {
    const full = fileWith(Array.from({ length: 100 }, (_, i) => rec({ kind: `k${i}` })));
    expect(checkEvidenceRequest({ ...ok, existing: full })?.code).toBe('EVIDENCE_TOO_MANY_KINDS');
    expect(checkEvidenceRequest({ ...ok, kind: 'k5', existing: full })).toBeNull();
  });
  it('EVIDENCE_COMMAND_MISMATCH when argv differs from the configured command', () => {
    const r = checkEvidenceRequest({ ...ok, argv: ['true'], expected: ['npm', 'test'] });
    expect(r?.code).toBe('EVIDENCE_COMMAND_MISMATCH');
    expect(r?.fix).toContain('npm test');
  });
});

// ---------- config ----------

describe('config: evidence', () => {
  it('defaults required to empty', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(res.ok && res.value.evidence.required).toEqual([]);
  });
  it('parses required kinds', () => {
    const res = parseConfig(
      'version: 1\nspecPaths: ["tests/**"]\nevidence:\n  required: ["tests", "bench"]\n',
    );
    expect(res.ok && res.value.evidence.required).toEqual(['tests', 'bench']);
  });
  it('parses optional expected commands per kind (absent by default)', () => {
    const res = parseConfig(
      'version: 1\nspecPaths: ["tests/**"]\nevidence:\n  required: ["tests"]\n  commands:\n    tests: ["npm", "test"]\n',
    );
    expect(res.ok && res.value.evidence.commands).toEqual({ tests: ['npm', 'test'] });
    const bare = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(bare.ok && bare.value.evidence.commands).toBeUndefined();
  });
});

// ---------- PBT ----------

describe('PBT', () => {
  it('upsert keeps at most one record per kind and stays sorted', () => {
    const kinds = fc.string({ minLength: 1, maxLength: 8 });
    fc.assert(
      fc.property(fc.array(kinds, { maxLength: 20 }), kinds, (initial, extra) => {
        let f = fileWith([...new Set(initial)].map((kind, i) => rec({ kind, exitCode: i % 2 })));
        f = upsertEvidenceRecord(f, rec({ kind: extra }));
        const kindsList = f.records.map((r) => r.kind);
        if (new Set(kindsList).size !== kindsList.length) return false;
        const sorted = [...kindsList].sort();
        return JSON.stringify(kindsList) === JSON.stringify(sorted);
      }),
    );
  });
});

// ---------- integration: cmdEvidence on a temp repo ----------

describe('cmdEvidence integration', () => {
  let repo: string;
  let headSha: string;

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'specode-ev-'));
    const git = (args: readonly string[]) =>
      execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    writeFileSync(
      join(repo, 'specode.yaml'),
      'version: 1\nspecPaths: ["tests/**"]\nevidence:\n  required: ["smoke"]\n',
    );
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    headSha = git(['rev-parse', 'HEAD']).trim();
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('records a passing run bound to HEAD', async () => {
    const { result, error } = await cmdEvidence(
      { cwd: repo, kind: 'smoke' },
      ['node', '-e', 'process.exit(0)'],
    );
    expect(error).toBeUndefined();
    expect(result!.exitCode).toBe(0);
    const f = parseEvidenceFile(readFileSync(join(repo, '.specode', 'evidence.json'), 'utf8'));
    expect(f).not.toBeNull();
    const r = f!.records.find((x) => x.kind === 'smoke');
    expect(r?.sha).toBe(headSha);
    expect(r?.exitCode).toBe(0);
  });

  it('records a failing run honestly and exits 1', async () => {
    const { result } = await cmdEvidence(
      { cwd: repo, kind: 'broken' },
      ['node', '-e', 'process.exit(3)'],
    );
    expect(result!.exitCode).toBe(1);
    const f = parseEvidenceFile(readFileSync(join(repo, '.specode', 'evidence.json'), 'utf8'));
    expect(f!.records.find((x) => x.kind === 'broken')?.exitCode).toBe(3);
  });

  it('lists records without running anything', async () => {
    const { result, error } = await cmdEvidence({ cwd: repo }, []);
    expect(error).toBeUndefined();
    expect(result!.records.length).toBeGreaterThanOrEqual(2);
    expect(existsSync(join(repo, '.specode', 'evidence.json'))).toBe(true);
  });

  it.each(['abc', '0', '-5'])('rejects invalid --timeout %s without running', async (t) => {
    const { result, error } = await cmdEvidence(
      { cwd: repo, kind: 'never-runs', timeout: t },
      ['node', '-e', 'process.exit(0)'],
    );
    expect(result).toBeUndefined();
    expect(error).toContain('invalid --timeout');
  });
});

// ---------- integration: pipeline evidence gate ----------

describe('pipeline evidence gate', () => {
  let missing: string;
  let fresh: string;

  function makeRepo(dir: string) {
    const git = (args: readonly string[]) =>
      execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    writeFileSync(
      join(dir, 'specode.yaml'),
      'version: 1\nspecPaths: ["tests/**"]\nevidence:\n  required: ["smoke"]\n',
    );
    writeFileSync(join(dir, 'a.txt'), 'x\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    return git;
  }

  beforeAll(async () => {
    missing = mkdtempSync(join(tmpdir(), 'specode-ev-miss-'));
    fresh = mkdtempSync(join(tmpdir(), 'specode-ev-fresh-'));
    makeRepo(missing);
    makeRepo(fresh);
    await cmdEvidence({ cwd: fresh, kind: 'smoke' }, ['node', '-e', 'process.exit(0)']);
  });

  afterAll(() => {
    rmSync(missing, { recursive: true, force: true });
    rmSync(fresh, { recursive: true, force: true });
  });

  it('emits EVIDENCE_MISSING for a required kind without a record', async () => {
    const { runPipeline } = await import('../../src/cli/pipeline.js');
    const p = await runPipeline({ cwd: missing });
    const ev = p.violations.filter((v) => v.code === 'EVIDENCE_MISSING');
    expect(ev).toHaveLength(1);
  });

  it('is clean once the required kind has a fresh record', async () => {
    const { runPipeline } = await import('../../src/cli/pipeline.js');
    const p = await runPipeline({ cwd: fresh });
    expect(p.violations.filter((v) => v.code.startsWith('EVIDENCE'))).toEqual([]);
  });
});

// ---------- integration: recording is bound to what actually ran ----------

describe('cmdEvidence refusals (nothing runs, file stays parseable)', () => {
  let repo: string;
  const git = (args: readonly string[]) =>
    execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
  const evidencePath = () => join(repo, '.specode', 'evidence.json');

  beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), 'specode-ev-ref-'));
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    writeFileSync(
      join(repo, 'specode.yaml'),
      'version: 1\nspecPaths: ["tests/**"]\nevidence:\n  required: ["smoke"]\n  commands:\n    smoke: ["node", "-e", "process.exit(0)"]\n',
    );
    writeFileSync(join(repo, 'a.txt'), 'x\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    const first = await cmdEvidence({ cwd: repo, kind: 'smoke' }, ['node', '-e', 'process.exit(0)']);
    expect(first.result?.exitCode).toBe(0);
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(marker(), { force: true });
  });

  // Outside the repo (an untracked file inside would itself dirty the worktree).
  const marker = () => join(tmpdir(), `specode-ev-ran-${process.pid}.txt`);
  const touch = () => ['node', '-e', `require("fs").writeFileSync(${JSON.stringify(marker())}, "x")`];

  it.each([
    ['a 65-char kind', 'k'.repeat(65), touch()],
    ['65 argv entries', 'many', [...touch(), ...Array.from({ length: 62 }, () => 'x')]],
  ])('EVIDENCE_INVALID for %s', async (_l, kind, argv) => {
    const res = await cmdEvidence({ cwd: repo, kind }, argv);
    expect(res.code).toBe('EVIDENCE_INVALID');
    expect(res.issues?.[0]?.path).toBe('.specode/evidence.json:1');
    expect(existsSync(marker())).toBe(false);
    expect(parseEvidenceFile(readFileSync(evidencePath(), 'utf8'))?.records.map((r) => r.kind)).toEqual(['smoke']);
  });

  it('EVIDENCE_COMMAND_MISMATCH points at evidence.commands in specode.yaml', async () => {
    const before = readFileSync(evidencePath(), 'utf8');
    let runs = 0;
    const runner: typeof runCommand = async () => {
      runs += 1;
      return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null };
    };
    const res = await cmdEvidence({ cwd: repo, kind: 'smoke' }, ['true'], { runCommandImpl: runner });
    expect(res.code).toBe('EVIDENCE_COMMAND_MISMATCH');
    expect(res.issues?.[0]?.path).toBe('specode.yaml:5');
    // Refused BEFORE running: the stub was never called and the valid record is untouched.
    expect(runs).toBe(0);
    expect(readFileSync(evidencePath(), 'utf8')).toBe(before);
  });

  it('EVIDENCE_DIRTY_WORKTREE for modified tracked or untracked files', async () => {
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    const mod = await cmdEvidence({ cwd: repo, kind: 'other' }, touch());
    expect(mod.code).toBe('EVIDENCE_DIRTY_WORKTREE');
    expect(mod.issues?.[0]?.path).toBe('a.txt:1');
    expect(mod.issues?.[0]?.message).toMatch(/^Why: /);
    git(['checkout', '--', 'a.txt']);
    writeFileSync(join(repo, 'new.txt'), 'n\n');
    const untracked = await cmdEvidence({ cwd: repo, kind: 'other' }, touch());
    expect(untracked.code).toBe('EVIDENCE_DIRTY_WORKTREE');
    rmSync(join(repo, 'new.txt'));
    expect(existsSync(marker())).toBe(false);
  });

  it('a poisoned record is reported, the others survive, and the next record rewrites cleanly', async () => {
    const text = readFileSync(evidencePath(), 'utf8');
    const f = JSON.parse(text) as { records: unknown[] };
    f.records.push({ version: 1, kind: 'k'.repeat(65), sha: 'a'.repeat(40), recordedAt: 't', command: ['true'], exitCode: 0, durationMs: 1 });
    writeFileSync(evidencePath(), JSON.stringify(f, null, 2));
    const listed = await cmdEvidence({ cwd: repo }, []);
    expect(listed.result?.records.map((r) => r.kind)).toEqual(['smoke']);
    expect(listed.result?.violations.map((v) => v.code)).toEqual(['EVIDENCE_INVALID']);
    const again = await cmdEvidence({ cwd: repo, kind: 'smoke' }, ['node', '-e', 'process.exit(0)']);
    expect(again.result?.exitCode).toBe(0);
    const reread = parseEvidenceFileDetailed(readFileSync(evidencePath(), 'utf8'));
    expect(reread.rejected).toEqual([]);
    expect(reread.file?.records.map((r) => r.kind)).toEqual(['smoke']);
  });

  it('EVIDENCE_NO_GIT outside a git work tree', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'specode-ev-nogit-'));
    try {
      writeFileSync(join(plain, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      const res = await cmdEvidence({ cwd: plain, kind: 'smoke' }, ['true']);
      expect(res.code).toBe('EVIDENCE_NO_GIT');
    } finally {
      for (let attempt = 0; attempt <= 40; attempt++) {
        try {
          rmSync(plain, { recursive: true, force: true });
          break;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (process.platform !== 'win32' || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY') || attempt === 40) throw e;
          await new Promise((r) => setTimeout(r, 250));
        }
      }
    }
  });
});
