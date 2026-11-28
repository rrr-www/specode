/**
 * Follow-ups to the review-hardening branch:
 *  - an interrupted specode kills the detached test-command group it started;
 *  - remediation never rewrites a file that is not valid UTF-8, and keeps a BOM;
 *  - `remediate --allow-spec-change` sees the same active set as `ci` with the
 *    `spec-change-approved` label, so an approved spec change can end clean;
 *  - `specode lock` never writes through a symlinked lock file;
 *  - a file over the LLM size cap is sent with a TRUNCATED marker, and `audit`
 *    only grounds findings on the lines that were actually sent.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { liveCommandPids, runCommand } from '../../src/adapters/runner.js';
import { readRepoFileNoFollow } from '../../src/adapters/repo-file.js';
import { capFileContent, sentLineCount, TRUNCATED, buildFilePrompt } from '../../src/adapters/llm-fit.js';
import { MAX_FILE_CHARS } from '../../src/adapters/llm-remediation.js';
import type { LlmAuditResult, LlmFixResult } from '../../src/adapters/llm-remediation.js';
import { applyEditsAtomically } from '../../src/cli/commands/remediate-apply.js';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import { parseCli } from '../../src/cli/args.js';

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(dir);
  return dir;
}

function put(dir: string, files: Record<string, string | Buffer>): void {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
}

function gitRepo(files: Record<string, string>): { dir: string; git: (args: readonly string[]) => string } {
  const dir = tmp('specode-followup-');
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  put(dir, { '.gitignore': '.specode/\n', ...files });
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { dir, git };
}

const CONFIG = 'version: 1\nspecPaths: ["tests/**"]\n';
const ANY = (name: string): string => `export const ${name}: an${'y'} = 1;\n`;

// ---------- runner: interrupt cleanup ----------

describe('runCommand: a stop signal kills the detached group', () => {
  it('SIGINT while a command runs kills it and drops the handlers', async () => {
    const before = process.listenerCount('SIGINT');
    const run = runCommand(['node', '-e', 'setInterval(() => {}, 1000)'], { cwd: tmpdir(), timeoutMs: 30_000 });
    expect(liveCommandPids()).toHaveLength(1);
    expect(process.listenerCount('SIGINT')).toBe(before + 1);
    // Stand-in for WorktreeGuard: another handler owns the exit, so the
    // runner must not re-raise the signal (that would end the test worker).
    const other = (): void => {};
    process.once('SIGINT', other);
    process.emit('SIGINT', 'SIGINT');
    process.removeListener('SIGINT', other);
    const r = await run;
    expect(r.termination).toBe('signal');
    expect(r.signal).toBe('SIGKILL');
    expect(liveCommandPids()).toEqual([]);
    expect(process.listenerCount('SIGINT')).toBe(before);
  });

  it('handlers exist only while a command is running', async () => {
    const before = process.listenerCount('SIGTERM');
    await runCommand(['node', '-e', 'process.exit(0)'], { cwd: tmpdir(), timeoutMs: 10_000 });
    expect(process.listenerCount('SIGTERM')).toBe(before);
    expect(liveCommandPids()).toEqual([]);
  });
});

// ---------- remediation: no lossy rewrite ----------

describe('remediation never rewrites a file that is not valid UTF-8', () => {
  const LATIN1 = Buffer.concat([Buffer.from('// caf'), Buffer.from([0xe9]), Buffer.from('\nexport const v = x as any;\n')]);

  it('readRepoFileNoFollow returns null for invalid UTF-8', () => {
    const dir = tmp('specode-utf8-');
    put(dir, { 'src/l1.ts': LATIN1, 'src/ok.ts': 'export const ok = 1;\n' });
    expect(readRepoFileNoFollow(dir, 'src/l1.ts')).toBeNull();
    expect(readRepoFileNoFollow(dir, 'src/ok.ts')).toBe('export const ok = 1;\n');
  });

  it('an edit to a Latin-1 file is skipped and its bytes stay untouched', () => {
    const dir = tmp('specode-utf8-');
    put(dir, { 'src/l1.ts': LATIN1 });
    const r = applyEditsAtomically(dir, [{ file: 'src/l1.ts', find: 'x as any', replace: '(x as number)' }]);
    expect(r).toEqual({ ok: true, applied: 0 });
    expect(readFileSync(join(dir, 'src/l1.ts')).equals(LATIN1)).toBe(true);
  });

  it('a UTF-8 BOM survives an applied edit', () => {
    const dir = tmp('specode-utf8-');
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    put(dir, { 'src/b.ts': Buffer.concat([bom, Buffer.from('export const v = x as any;\n')]) });
    const r = applyEditsAtomically(dir, [{ file: 'src/b.ts', find: 'x as any', replace: '(x as number)' }]);
    expect(r).toEqual({ ok: true, applied: 1 });
    expect(readFileSync(join(dir, 'src/b.ts')).equals(Buffer.concat([bom, Buffer.from('export const v = (x as number);\n')]))).toBe(true);
  });
});

// ---------- remediate: approved spec change ----------

describe('remediate --allow-spec-change matches ci with the spec-change-approved label', () => {
  /** Base has a lock; the PR changes the spec, re-locks and adds one escape hatch. */
  async function approvedSpecChangeRepo(): Promise<string> {
    const { dir, git } = gitRepo({ 'specode.yaml': CONFIG, 'tests/a.spec.ts': 'it("a", () => {});\n' });
    await cmdLock({ cwd: dir });
    git(['add', '-A']);
    git(['commit', '-qm', 'lock']);
    git(['checkout', '-q', '-b', 'pr']);
    put(dir, { 'tests/a.spec.ts': 'it("a", () => {});\nit("b", () => {});\n', 'src/f.ts': ANY('f') });
    await cmdLock({ cwd: dir, reason: 'add b' });
    git(['add', '-A']);
    git(['commit', '-qm', 'feat: spec change']);
    return dir;
  }
  const fixer = async (): Promise<LlmFixResult> => ({
    status: 'ok',
    edits: [{ file: 'src/f.ts', find: `: an${'y'}`, replace: ': number' }],
  });

  it('the flag is accepted by the argument parser', () => {
    const parsed = parseCli(['remediate', '--allow-spec-change', '--base', 'main']);
    expect(parsed.options['allow-spec-change']).toBe(true);
  });

  it('with the flag the loop ends clean once the fixable violation is gone', async () => {
    const dir = await approvedSpecChangeRepo();
    const { result, error } = await cmdRemediate({ cwd: dir, base: 'main', 'allow-spec-change': true }, { generateFixesImpl: fixer });
    expect(error).toBeUndefined();
    expect(result!.status).toBe('clean');
    expect(result!.editsApplied).toBe(1);
  });

  it('without the flag the governance change stays active and needs a human', async () => {
    const dir = await approvedSpecChangeRepo();
    const { result } = await cmdRemediate({ cwd: dir, base: 'main' }, { generateFixesImpl: fixer });
    expect(result!.status).toBe('stuck');
    expect(result!.violations[0]!.code).toBe('REMEDIATION_STUCK');
  });
});

// ---------- lock: never through a symlink ----------

describe('specode lock refuses a symlinked lock file', () => {
  it('fails with LOCK_WRITE_FAILED and leaves the link target untouched', async () => {
    const { dir } = gitRepo({ 'specode.yaml': CONFIG, 'tests/a.spec.ts': 'it("a", () => {});\n', 'src/index.ts': 'export const keep = 1;\n' });
    symlinkSync('src/index.ts', join(dir, '.specode.lock.json'));
    const out = await cmdLock({ cwd: dir });
    expect(out.result).toBeUndefined();
    expect(out.code).toBe('LOCK_WRITE_FAILED');
    expect(readFileSync(join(dir, 'src/index.ts'), 'utf8')).toBe('export const keep = 1;\n');
    expect(lstatSync(join(dir, '.specode.lock.json')).isSymbolicLink()).toBe(true);
  });
});

// ---------- LLM: truncation is visible ----------

describe('a file over the size cap is sent with a TRUNCATED marker', () => {
  it('capFileContent marks only files that were cut', () => {
    expect(capFileContent('abc', 3)).toBe('abc');
    expect(capFileContent('abcd', 3)).toBe(`abc${TRUNCATED}`);
  });

  it('sentLineCount counts the lines of the sent prefix only', () => {
    expect(sentLineCount('', 10)).toBe(0);
    expect(sentLineCount('a\nb\n', 10)).toBe(2);
    expect(sentLineCount('a\nb\nc\nd\n', 4)).toBe(2);
    expect(sentLineCount('a\nb\nc\nd\n', 5)).toBe(3);
  });

  it('buildFilePrompt carries the marker for a cut file', () => {
    const p = buildFilePrompt(
      { violations: [], files: [{ path: 'src/big.ts', content: 'x'.repeat(50) }, { path: 'src/small.ts', content: 'y' }] },
      '',
      { maxInputTokens: 100_000, maxFiles: 10, maxFileChars: 10, dropOmittedViolations: false },
    );
    expect(p.prompt).toContain(`${'x'.repeat(10)}${TRUNCATED}`);
    expect(p.prompt).not.toContain('x'.repeat(11));
    expect(p.prompt).not.toContain(`y${TRUNCATED}`);
  });

  it('audit drops an LLM finding cited past the sent prefix', async () => {
    const { dir, git } = gitRepo({ 'specode.yaml': `${CONFIG}decisionCard:\n  llm: false\n` });
    const base = git(['rev-parse', 'HEAD']);
    const lines = Array.from({ length: 3_000 }, (_, i) => `export const l${i} = ${i};`);
    put(dir, { 'src/big.ts': `${ANY('a')}${lines.join('\n')}\n` });
    git(['add', '-A']);
    git(['commit', '-qm', 'feat: big']);
    const total = 3_001;
    const sent = sentLineCount(readFileSync(join(dir, 'src/big.ts'), 'utf8'), MAX_FILE_CHARS);
    expect(sent).toBeLessThan(total);
    const finding = (line: number, message: string) => ({ file: 'src/big.ts', line, severity: 'warn' as const, message, suggestion: '' });
    const auditImpl = async (): Promise<LlmAuditResult> => ({
      status: 'ok',
      findings: [finding(sent, 'about seen'), finding(total, 'about unseen')],
      sentFiles: ['src/big.ts'],
    });
    const { result } = await cmdAudit({ cwd: dir, base }, { auditImpl, env: {} });
    const messages = (result?.findings ?? []).map((f) => f.message).filter((m) => m.startsWith('about'));
    expect(messages).toEqual(['about seen']);
  });
});
