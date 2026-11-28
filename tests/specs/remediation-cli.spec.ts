import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import { parseAuditFile, parseRemediationState } from '../../src/domain/remediation.js';
import type { RemediationAttempt } from '../../src/domain/remediation.js';
import type { AuditReviewRequest, FixRequest, LlmFixResult } from '../../src/adapters/llm-remediation.js';
import type { LlmCallOptions } from '../../src/adapters/llm-transport.js';
import { readRepoFileNoFollow, writeRepoFileNoFollow } from '../../src/adapters/repo-file.js';

/** Integration specs for the remediate/audit hardening (circuit breaker, scope, symlinks). */

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRepo(config = 'version: 1\nspecPaths: ["tests/**"]\n', src = 'export const x = v as any;\n'): string {
  const repo = mkdtempSync(join(tmpdir(), 'specode-remcli-'));
  cleanups.push(repo);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'specode.yaml'), config);
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, 'tests'), { recursive: true });
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'tests', 'a.spec.ts'), "import { it } from 'vitest';\nit('x', () => {});\n");
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  writeFileSync(join(repo, 'src', 'a.ts'), src);
  return repo;
}

const read = (repo: string, p: string) => readFileSync(join(repo, p), 'utf8');
const state = (repo: string) => parseRemediationState(read(repo, '.specode/remediate.json'));
const lastOutcome = (repo: string): RemediationAttempt['outcome'] | undefined => state(repo)?.attempts.at(-1)?.outcome;
const VALID = { file: 'src/a.ts', find: 'v as any', replace: '(v as number)' };

describe('remediate: a patch with any protected edit is rejected as a whole', () => {
  it('applies nothing when one of three edits targets a spec and one specode.yaml', async () => {
    const repo = makeRepo();
    const fixer = async (): Promise<LlmFixResult> => ({
      status: 'ok',
      edits: [VALID, { file: 'tests/a.spec.ts', find: "it('x'", replace: "it.skip('x'" }, { file: 'specode.yaml', find: 'version', replace: 'version' }],
    });
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(result!.status).toBe('open');
    expect(result!.exitCode).toBe(1);
    expect(result!.editsApplied).toBe(0);
    const scope = result!.violations.filter((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION');
    expect(scope.map((v) => v.file).sort()).toEqual(['specode.yaml', 'tests/a.spec.ts']);
    expect(read(repo, 'src/a.ts')).toContain('v as any');
    expect(lastOutcome(repo)).toBe('rejected');
  });

  it('rejects case-variant governance paths (SPECODE.YAML) the same way', async () => {
    const repo = makeRepo();
    const fixer = async (): Promise<LlmFixResult> => ({
      status: 'ok',
      edits: [VALID, { file: 'SPECODE.YAML', find: 'x', replace: 'y' }],
    });
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(result!.editsApplied).toBe(0);
    expect(result!.violations.some((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION')).toBe(true);
    expect(read(repo, 'src/a.ts')).toContain('v as any');
  });

  it('scans the whole patch, not just the first maxEditsPerRun edits', async () => {
    const repo = makeRepo('version: 1\nspecPaths: ["tests/**"]\nremediation:\n  maxEditsPerRun: 1\n');
    const fixer = async (): Promise<LlmFixResult> => ({
      status: 'ok',
      edits: [VALID, { file: '.github/workflows/ci.yml', find: 'x', replace: 'y' }],
    });
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(result!.editsApplied).toBe(0);
    expect(result!.violations.some((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION')).toBe(true);
    expect(read(repo, 'src/a.ts')).toContain('v as any');
  });
});

describe('remediate: circuit breaker', () => {
  it('records not_applied when every anchor misses (no progress, no loop)', async () => {
    const repo = makeRepo();
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => {
      calls++;
      return { status: 'ok', edits: [{ file: 'src/a.ts', find: 'NOT PRESENT', replace: 'y' }] };
    };
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(calls).toBe(1);
    expect(result!.status).toBe('open');
    expect(result!.editsApplied).toBe(0);
    expect(lastOutcome(repo)).toBe('not_applied');
    // The next invocation sees the same signature right after → stuck, no LLM call.
    const again = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(again.result!.status).toBe('stuck');
    expect(calls).toBe(1);
  });

  it('a fixer that only shifts lines is stopped after one LLM call', async () => {
    const repo = makeRepo();
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => {
      calls++;
      return { status: 'ok', edits: [{ file: 'src/a.ts', find: 'export const x', replace: '// shim\nexport const x' }] };
    };
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(calls).toBe(1);
    expect(result!.status).toBe('stuck');
    expect(result!.violations.some((v) => v.code === 'REMEDIATION_STUCK')).toBe(true);
  });

  it('repeated stuck invocations do not grow the state file', async () => {
    const repo = makeRepo();
    // A fallback AFTER a real LLM call (a missing key no longer consumes attempts — see remediation-safety.spec.ts).
    const noLlm = async (): Promise<LlmFixResult> => ({ status: 'fallback', reason: 'invalid_response' });
    for (let i = 0; i < 6; i++) await cmdRemediate({ cwd: repo }, { generateFixesImpl: noLlm });
    expect(state(repo)!.attempts.length).toBeLessThanOrEqual(2);
    expect(lastOutcome(repo)).toBe('stuck');
  });

  it.each([
    ['corrupt JSON', '{bad'],
    ['schema-invalid (over-long) state', JSON.stringify({ version: 1, attempts: Array.from({ length: 51 }, () => ({ sha: 'a'.repeat(40), signature: 's', outcome: 'no_fix', at: 't' })) })],
  ])('fails closed on a present-but-invalid state file (%s)', async (_label, text) => {
    const repo = makeRepo();
    mkdirSync(join(repo, '.specode'), { recursive: true });
    writeFileSync(join(repo, '.specode', 'remediate.json'), text);
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => {
      calls++;
      return { status: 'ok', edits: [VALID] };
    };
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(calls).toBe(0);
    expect(result!.status).toBe('stuck');
    expect(result!.exitCode).toBe(1);
    const stuck = result!.violations.find((v) => v.code === 'REMEDIATION_STUCK');
    expect(stuck!.file).toBe('.specode/remediate.json');
    expect(stuck!.fix.length).toBeGreaterThan(0);
    expect(read(repo, '.specode/remediate.json')).toBe(text);
    expect(read(repo, 'src/a.ts')).toContain('v as any');
  });

  it('passes a run budget built from specode.yaml llm limits to the fixer', async () => {
    const repo = makeRepo('version: 1\nspecPaths: ["tests/**"]\nllm:\n  maxCallsPerRun: 1\n');
    let seen: LlmCallOptions | undefined;
    const fixer = async (_r: FixRequest, _e: Record<string, string | undefined>, opts?: LlmCallOptions): Promise<LlmFixResult> => {
      seen = opts;
      return { status: 'fallback', reason: 'missing_api_key' };
    };
    await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(seen?.budget?.limits.maxCallsPerRun).toBe(1);
  });
});

describe('remediate/audit: never read through symlinks for the LLM prompt', () => {
  function symRepo(): { repo: string; outside: string } {
    const repo = makeRepo();
    const outside = mkdtempSync(join(tmpdir(), 'specode-remcli-out-'));
    cleanups.push(outside);
    writeFileSync(join(outside, 'secret.ts'), 'export const s = v as any; // SECRET\n');
    symlinkSync(join(outside, 'secret.ts'), join(repo, 'src', 'link.ts'));
    return { repo, outside };
  }

  it('readRepoFileNoFollow refuses symlinked files and files under symlinked directories', () => {
    const { repo, outside } = symRepo();
    // Not added via the pipeline: an untracked symlinked dir trips the pipeline itself (EISDIR).
    symlinkSync(outside, join(repo, 'dirlink'));
    expect(readRepoFileNoFollow(repo, 'src/a.ts')).toContain('v as any');
    expect(readRepoFileNoFollow(repo, 'src/link.ts')).toBeNull();
    expect(readRepoFileNoFollow(repo, 'dirlink/secret.ts')).toBeNull();
    expect(readRepoFileNoFollow(repo, 'src')).toBeNull();
    expect(readRepoFileNoFollow(repo, 'missing.ts')).toBeNull();
    expect(writeRepoFileNoFollow(repo, 'dirlink/secret.ts', 'x')).toBe(false);
    expect(writeRepoFileNoFollow(repo, 'src/link.ts', 'x')).toBe(false);
    expect(readFileSync(join(outside, 'secret.ts'), 'utf8')).toContain('SECRET');
  });

  it('remediate sends no content from symlinked files or directories', async () => {
    const { repo } = symRepo();
    let req: FixRequest | undefined;
    const fixer = async (r: FixRequest): Promise<LlmFixResult> => {
      req = r;
      return { status: 'fallback', reason: 'missing_api_key' };
    };
    await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(req!.files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(JSON.stringify(req)).not.toContain('SECRET');
  });

  it('audit sends no content from symlinked files', async () => {
    const { repo } = symRepo();
    let req: AuditReviewRequest | undefined;
    await cmdAudit({ cwd: repo }, {
      auditImpl: async (r) => {
        req = r;
        return { status: 'fallback', reason: 'missing_api_key' };
      },
    });
    expect(JSON.stringify(req!.files)).not.toContain('SECRET');
  });
});

describe('audit: findings stay within the schema and LLM only adds', () => {
  it('60 violations → 50 findings + omitted count, and the file re-parses', async () => {
    const repo = makeRepo(undefined, Array.from({ length: 60 }, (_, i) => `export const x${i} = v as any;`).join('\n') + '\n');
    const { result } = await cmdAudit({ cwd: repo }, { auditImpl: async () => ({ status: 'fallback', reason: 'missing_api_key' }) });
    expect(result!.findings).toHaveLength(50);
    expect(result!.omitted).toBe(10);
    const af = parseAuditFile(read(repo, '.specode/audit.json'));
    expect(af).not.toBeNull();
    expect(af!.omitted).toBe(10);
  });

  it('an empty LLM reply keeps deterministic findings; hallucinated citations are dropped', async () => {
    const repo = makeRepo();
    const empty = await cmdAudit({ cwd: repo }, { auditImpl: async () => ({ status: 'ok', findings: [] }) });
    expect(empty.result!.findings.length).toBeGreaterThan(0);
    expect(empty.result!.findings[0]!.file).toBe('src/a.ts');

    const { result } = await cmdAudit({ cwd: repo }, {
      auditImpl: async () => ({
        status: 'ok',
        findings: [
          { file: 'src/a.ts', line: 1, severity: 'warn', message: 'real', suggestion: '' },
          { file: 'src/a.ts', line: 99, severity: 'warn', message: 'bad line', suggestion: '' },
          { file: 'src/ghost.ts', line: 1, severity: 'warn', message: 'ghost', suggestion: '' },
        ],
      }),
    });
    const msgs = result!.findings.map((f) => f.message);
    expect(msgs).toContain('real');
    expect(msgs).not.toContain('bad line');
    expect(msgs).not.toContain('ghost');
    expect(msgs.some((m) => m.startsWith('ESCAPE_HATCH'))).toBe(true);
    expect(result!.source).toBe('llm');
  });
});
