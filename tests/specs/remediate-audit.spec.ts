/**
 * `specode audit` → `specode remediate`: LLM audit findings recorded for the
 * current HEAD are passed to the fixer as advisory context for files it may
 * already edit. They never widen the edit allow-list and never change the
 * loop's stop conditions (those follow the check violations only).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { auditHints, MAX_AUDIT_HINTS } from '../../src/domain/audit.js';
import type { AuditFile } from '../../src/domain/audit.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import type { FixRequest, LlmFixResult } from '../../src/adapters/llm-remediation.js';

const SHA = 'a'.repeat(40) as CommitSha;
const audit = (over: Partial<AuditFile> = {}): AuditFile => ({
  version: 1,
  sha: SHA,
  source: 'llm',
  findings: [
    { file: 'src/a.ts', line: 1, severity: 'error', message: 'unchecked cast', suggestion: 'narrow it' },
    { file: 'src/a.ts', severity: 'warn', message: 'missing guard', suggestion: '' },
    { file: 'src/a.ts', severity: 'info', message: 'style', suggestion: '' },
    { file: 'tests/a.spec.ts', severity: 'error', message: 'weak test', suggestion: 'x' },
  ],
  ...over,
});
const editable = new Set(['src/a.ts']);

describe('auditHints', () => {
  it('keeps warn/error findings on editable files of an LLM audit for this commit', () => {
    const hints = auditHints(audit(), SHA, editable);
    expect(hints).toEqual([
      { code: 'AUDIT_FINDING', file: 'src/a.ts', line: 1, message: 'audit (error): unchecked cast', fix: 'narrow it' },
      { code: 'AUDIT_FINDING', file: 'src/a.ts', message: 'audit (warn): missing guard', fix: 'Address the audit finding without weakening any test.' },
    ]);
  });

  it('is empty for a missing, stale or deterministic audit', () => {
    expect(auditHints(null, SHA, editable)).toEqual([]);
    expect(auditHints(audit({ sha: 'b'.repeat(40) }), SHA, editable)).toEqual([]);
    expect(auditHints(audit({ source: 'deterministic' }), SHA, editable)).toEqual([]);
  });

  it('leaves out line numbers of files changed since the audited commit, or all when unknown', () => {
    const lines = (changed: ReadonlySet<string> | null) => auditHints(audit(), SHA, editable, changed).map((h) => h.line);
    expect(lines(new Set())).toEqual([1, undefined]);
    expect(lines(new Set(['src/a.ts']))).toEqual([undefined, undefined]);
    expect(lines(null)).toEqual([undefined, undefined]);
  });

  it('is capped', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ file: 'src/a.ts', line: i + 1, severity: 'warn' as const, message: `m${i}`, suggestion: '' }));
    expect(auditHints(audit({ findings: many }), SHA, editable)).toHaveLength(MAX_AUDIT_HINTS);
  });
});

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRepo(): { repo: string; head: string } {
  const repo = mkdtempSync(join(tmpdir(), 'specode-remaudit-'));
  cleanups.push(repo);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'tests'), { recursive: true });
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'tests', 'a.spec.ts'), "import { it } from 'vitest';\nit('x', () => {});\n");
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = v as any;\n');
  return { repo, head: git(['rev-parse', 'HEAD']).trim() };
}

describe('remediate: audit findings reach the fixer', () => {
  it('sends the audit findings for HEAD alongside the violations', async () => {
    const { repo, head } = makeRepo();
    mkdirSync(join(repo, '.specode'), { recursive: true });
    writeFileSync(join(repo, '.specode', 'audit.json'), JSON.stringify(audit({ sha: head })));
    const seen: FixRequest[] = [];
    const fixer = async (req: FixRequest): Promise<LlmFixResult> => {
      seen.push(req);
      return { status: 'ok', edits: [{ file: 'src/a.ts', find: 'v as any', replace: '(v as number)' }] };
    };
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(result?.status).toBe('clean');
    const codes = seen[0]?.violations.map((v) => `${v.code}:${v.file ?? ''}`) ?? [];
    expect(codes).toContain('ESCAPE_HATCH:src/a.ts');
    expect(codes.filter((c) => c.startsWith('AUDIT_FINDING'))).toEqual(['AUDIT_FINDING:src/a.ts', 'AUDIT_FINDING:src/a.ts']);
    // src/a.ts has uncommitted changes, so the audited line number no longer applies.
    expect(seen[0]?.violations.filter((v) => v.code === 'AUDIT_FINDING').map((v) => v.line)).toEqual([undefined, undefined]);
    // Audit findings never put a spec file in front of the model.
    expect(seen[0]?.files.map((f) => f.path)).toEqual(['src/a.ts']);
  });

  it('warns about a symlinked audit file instead of following it, and still runs the loop', async () => {
    const { repo, head } = makeRepo();
    mkdirSync(join(repo, '.specode'), { recursive: true });
    const outside = join(repo, '..', `${basename(repo)}-audit.json`);
    writeFileSync(outside, JSON.stringify(audit({ sha: head })));
    cleanups.push(outside);
    symlinkSync(outside, join(repo, '.specode', 'audit.json'));
    const seen: FixRequest[] = [];
    const fixer = async (req: FixRequest): Promise<LlmFixResult> => {
      seen.push(req);
      return { status: 'ok', edits: [{ file: 'src/a.ts', find: 'v as any', replace: '(v as number)' }] };
    };
    const err: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((c) => {
      err.push(String(c));
      return true;
    });
    try {
      const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
      expect(result?.status).toBe('clean');
    } finally {
      spy.mockRestore();
    }
    expect(err.join('')).toContain('STATE_FILE_UNSAFE');
    expect(seen[0]?.violations.some((v) => v.code === 'AUDIT_FINDING')).toBe(false);
  });

  it('ignores an audit recorded for another commit', async () => {
    const { repo } = makeRepo();
    mkdirSync(join(repo, '.specode'), { recursive: true });
    writeFileSync(join(repo, '.specode', 'audit.json'), JSON.stringify(audit()));
    const seen: FixRequest[] = [];
    const fixer = async (req: FixRequest): Promise<LlmFixResult> => {
      seen.push(req);
      return { status: 'ok', edits: [{ file: 'src/a.ts', find: 'v as any', replace: '(v as number)' }] };
    };
    await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(seen[0]?.violations.some((v) => v.code === 'AUDIT_FINDING')).toBe(false);
  });

  it('with no check violations, audit findings alone never call the fixer and the loop ends clean', async () => {
    const { repo, head } = makeRepo();
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = 2;\n');
    mkdirSync(join(repo, '.specode'), { recursive: true });
    writeFileSync(join(repo, '.specode', 'audit.json'), JSON.stringify(audit({ sha: head })));
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => {
      calls += 1;
      return { status: 'ok', edits: [] };
    };
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(result).toMatchObject({ status: 'clean', exitCode: 0, attempts: [], violations: [], editsApplied: 0 });
    expect(calls).toBe(0);
  });
});
