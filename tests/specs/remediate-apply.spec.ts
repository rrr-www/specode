/**
 * Applying a remediation patch is all-or-nothing, and an LLM call that
 * returned a patch is ALWAYS recorded as an attempt — whatever fails
 * afterwards — so a failing apply cannot be retried (and billed) forever.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { applyEditsAtomically } from '../../src/cli/commands/remediate-apply.js';
import { toFailure } from '../../src/cli/errors.js';
import { parseRemediationState } from '../../src/domain/remediation.js';
import { writeRepoFileNoFollow } from '../../src/adapters/repo-file.js';
import type { LlmFixResult } from '../../src/adapters/llm-remediation.js';

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) {
    for (const f of ['src/a.ts', 'src/b.ts']) if (existsSync(join(d, f))) chmodSync(join(d, f), 0o644);
    rmSync(d, { recursive: true, force: true });
  }
});

const A = 'export const a = v as any;\n';
const B = 'export const b = w as any;\n';
const EDITS = [
  { file: 'src/a.ts', find: 'v as any', replace: '(v as number)' },
  { file: 'src/b.ts', find: 'w as any', replace: '(w as number)' },
];

function plainDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'specode-apply-'));
  cleanups.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

function repo(): string {
  const dir = plainDir({ 'specode.yaml': 'version: 1\nspecPaths: ["tests/**"]\n', 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 1;\n' });
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  writeFileSync(join(dir, 'src/a.ts'), A);
  writeFileSync(join(dir, 'src/b.ts'), B);
  return dir;
}

const read = (dir: string, p: string) => readFileSync(join(dir, p), 'utf8');
const outcomes = (dir: string) => parseRemediationState(read(dir, '.specode/remediate.json'))!.attempts.map((a) => a.outcome);
const isRoot = process.getuid?.() === 0;

describe('applyEditsAtomically', () => {
  it('applies every matching edit and counts them', () => {
    const dir = plainDir({ 'src/a.ts': A, 'src/b.ts': B });
    expect(applyEditsAtomically(dir, EDITS)).toEqual({ ok: true, applied: 2 });
    expect(read(dir, 'src/a.ts')).toBe('export const a = (v as number);\n');
    expect(read(dir, 'src/b.ts')).toBe('export const b = (w as number);\n');
  });

  it('skips edits whose anchor is absent or ambiguous (never guesses), touching no such file', () => {
    const dir = plainDir({ 'src/a.ts': A, 'src/b.ts': 'x x\n' });
    const r = applyEditsAtomically(dir, [EDITS[0]!, { file: 'src/b.ts', find: 'x', replace: 'y' }, { file: 'src/gone.ts', find: 'x', replace: 'y' }]);
    expect(r).toEqual({ ok: true, applied: 1 });
    expect(read(dir, 'src/b.ts')).toBe('x x\n');
  });

  it('a write failing midway restores the files already written', () => {
    const dir = plainDir({ 'src/a.ts': A, 'src/b.ts': B });
    const written: string[] = [];
    const r = applyEditsAtomically(dir, EDITS, (root, rel, content) => {
      if (rel === 'src/b.ts') throw new Error('EIO: disk says no');
      written.push(rel);
      return writeRepoFileNoFollow(root, rel, content);
    });
    expect(r).toEqual({ ok: false, file: 'src/b.ts', reason: expect.stringContaining('EIO') });
    expect(written).toEqual(['src/a.ts', 'src/a.ts']); // the patch, then the rollback
    expect(read(dir, 'src/a.ts')).toBe(A);
    expect(read(dir, 'src/b.ts')).toBe(B);
  });

  it('a write that changes part of the file and then fails restores that file and the earlier ones', () => {
    const dir = plainDir({ 'src/a.ts': A, 'src/b.ts': B });
    let failed = false;
    const r = applyEditsAtomically(dir, EDITS, (root, rel, content) => {
      if (rel === 'src/b.ts' && !failed) {
        failed = true;
        // A torn write: half of the new content reaches the disk, then the write fails.
        writeFileSync(join(root, rel), content.slice(0, Math.floor(content.length / 2)));
        throw new Error('ENOSPC: no space left on device');
      }
      return writeRepoFileNoFollow(root, rel, content);
    });
    expect(failed).toBe(true);
    expect(r).toEqual({ ok: false, file: 'src/b.ts', reason: expect.stringContaining('ENOSPC') });
    expect(read(dir, 'src/a.ts')).toBe(A);
    expect(read(dir, 'src/b.ts')).toBe(B);
  });

  it('a write refused midway (file became a symlink) rolls back too', () => {
    const dir = plainDir({ 'src/a.ts': A, 'src/b.ts': B });
    const r = applyEditsAtomically(dir, EDITS, (root, rel, content) => (rel === 'src/b.ts' ? false : writeRepoFileNoFollow(root, rel, content)));
    expect(r.ok).toBe(false);
    expect(read(dir, 'src/a.ts')).toBe(A);
  });

  it('an unwritable target is detected before anything is written', () => {
    if (isRoot) return; // root ignores file modes
    const dir = plainDir({ 'src/a.ts': A, 'src/b.ts': B });
    chmodSync(join(dir, 'src/b.ts'), 0o444);
    const calls: string[] = [];
    const r = applyEditsAtomically(dir, EDITS, (root, rel, content) => {
      calls.push(rel);
      return writeRepoFileNoFollow(root, rel, content);
    });
    expect(r).toEqual({ ok: false, file: 'src/b.ts', reason: expect.stringContaining(process.platform === 'win32' ? 'EPERM' : 'EACCES') });
    expect(calls).toEqual([]);
    expect(read(dir, 'src/a.ts')).toBe(A);
  });
});

describe('remediate: an apply failure after the LLM call is recorded, not retried', () => {
  it('EACCES on one of two files: nothing is patched, one attempt recorded, next run makes no call', async () => {
    if (isRoot) return; // root ignores file modes
    const dir = repo();
    chmodSync(join(dir, 'src/b.ts'), 0o444);
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => (calls++, { status: 'ok', edits: EDITS });
    const first = await cmdRemediate({ cwd: dir }, { generateFixesImpl: fixer });
    expect(first.result).toBeUndefined();
    expect(first.code).toBe('REMEDIATION_APPLY_FAILED');
    const failure = toFailure('remediate', first);
    expect(failure.file).toBe('src/b.ts');
    expect(failure.why.length).toBeGreaterThan(0);
    expect(failure.fix.length).toBeGreaterThan(0);
    expect(read(dir, 'src/a.ts')).toBe(A); // no partial patch piles up
    expect(outcomes(dir)).toEqual(['not_applied']);

    const second = await cmdRemediate({ cwd: dir }, { generateFixesImpl: fixer });
    expect(second.result!.status).toBe('stuck');
    expect(calls).toBe(1);
    expect(read(dir, 'src/a.ts')).toBe(A);
  });

  it('a write error midway (injected) rolls back, records the attempt and reports the file', async () => {
    const dir = repo();
    let calls = 0;
    const out = await cmdRemediate(
      { cwd: dir },
      {
        generateFixesImpl: async () => (calls++, { status: 'ok', edits: EDITS }),
        writeFileImpl: (root, rel, content) => {
          if (rel === 'src/b.ts') throw new Error('ENOSPC: no space left on device');
          return writeRepoFileNoFollow(root, rel, content);
        },
      },
    );
    expect(out.code).toBe('REMEDIATION_APPLY_FAILED');
    expect(out.error).toContain('ENOSPC');
    expect(read(dir, 'src/a.ts')).toBe(A);
    expect(read(dir, 'src/b.ts')).toBe(B);
    expect(outcomes(dir)).toEqual(['not_applied']);
    expect(calls).toBe(1);
  });

  it('an unexpected exception after the LLM answered still records the attempt before propagating', async () => {
    const dir = repo();
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => {
      calls++;
      // A malformed injected result: `edits` is not iterable → the loop throws after the call.
      return JSON.parse('{"status":"ok","edits":{"length":1}}') as LlmFixResult;
    };
    await expect(cmdRemediate({ cwd: dir }, { generateFixesImpl: fixer })).rejects.toThrow();
    expect(outcomes(dir)).toEqual(['not_applied']);
    const again = await cmdRemediate({ cwd: dir }, { generateFixesImpl: fixer });
    expect(again.result!.status).toBe('stuck');
    expect(calls).toBe(1);
  });
});
