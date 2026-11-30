import { afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { remediateView } from '../../src/cli/views-deep.js';
import { toFailure } from '../../src/cli/errors.js';
import {
  applyTextEdits,
  filterRemediableEdits,
  isProtectedRemediationPath,
  parseRemediationState,
} from '../../src/domain/remediation.js';
import { toPosixPath } from '../../src/domain/types.js';
import { rmDirRetry } from './rm-retry.js';
import type { FixRequest, LlmFixResult } from '../../src/adapters/llm-remediation.js';
import type { FallbackReason } from '../../src/adapters/llm-transport.js';
import { readRepoFileNoFollow, writeRepoFileNoFollow } from '../../src/adapters/repo-file.js';

/** Safety specs for remediate: governance scope, repo confinement, root paths, LLM fallback. */

const cleanups: string[] = [];
afterEach(async () => {
  for (const d of cleanups.splice(0)) await rmDirRetry(d);
});

const P = (p: string) => toPosixPath(p);
const BASE_CONFIG = 'version: 1\nspecPaths: ["tests/**"]\n';
const HATCH = 'export const x = v as any;\n';
const VALID = { file: 'src/a.ts', find: 'v as any', replace: '(v as number)' };

function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(d);
  return d;
}

/** Commit `committed`, then overwrite with `dirty` (the "PR" change). */
function makeRepo(committed: Record<string, string>, dirty: Record<string, string>): string {
  const repo = tmp('specode-remsafe-');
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
  write(committed);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  write(dirty);
  return repo;
}

const simpleRepo = () => makeRepo({ 'specode.yaml': BASE_CONFIG, 'src/a.ts': 'export const x = 1;\n' }, { 'src/a.ts': HATCH });
const read = (repo: string, p: string) => readFileSync(join(repo, p), 'utf8');
const state = (repo: string) => parseRemediationState(read(repo, '.specode/remediate.json'));
const fallback = (reason: FallbackReason) => async (): Promise<LlmFixResult> => ({ status: 'fallback', reason });

describe('domain: governance paths (custom config name, presets) are protected', () => {
  const isSpec = (p: string) => p.startsWith('tests/');
  const extra = ['harness.yaml', 'presets/team.yaml'];

  it('isProtectedRemediationPath honours extra governance paths, case-insensitively', () => {
    expect(isProtectedRemediationPath(P('presets/team.yaml'), extra)).toBe(true);
    expect(isProtectedRemediationPath(P('Presets/TEAM.yaml'), extra)).toBe(true);
    expect(isProtectedRemediationPath(P('HARNESS.YAML'), extra)).toBe(true);
    expect(isProtectedRemediationPath(P('harness.yaml'), ['Harness.yaml'])).toBe(true);
    expect(isProtectedRemediationPath(P('presets/other.yaml'), extra)).toBe(false);
    expect(isProtectedRemediationPath(P('harness.yaml'))).toBe(false);
  });

  it('filterRemediableEdits rejects edits to extra governance paths', () => {
    const { allowed, rejected } = filterRemediableEdits(
      [VALID, { file: 'presets/team.yaml', find: 'x', replace: 'y' }, { file: './Harness.yaml', find: 'x', replace: 'y' }],
      (p) => isSpec(p as string),
      { governancePaths: extra },
    );
    expect(allowed.map((e) => e.file)).toEqual(['src/a.ts']);
    expect(rejected.map((v) => v.file)).toEqual(['presets/team.yaml', 'Harness.yaml']);
    expect(rejected.every((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION' && v.why.length > 0 && v.fix.length > 0)).toBe(true);
  });

  it('rejects protected names with trailing whitespace or dots (aliases on some filesystems)', () => {
    const sneaky = ['.specode.lock.json ', 'specode.yaml.', 'SPECODE.YAML \t', '.specode /remediate.json', 'tests /a.spec.ts', 'presets/team.yaml '];
    const { allowed, rejected } = filterRemediableEdits(
      sneaky.map((file) => ({ file, find: 'x', replace: 'y' })),
      (p) => isSpec(p as string),
      { governancePaths: extra },
    );
    expect(allowed).toEqual([]);
    expect(rejected).toHaveLength(sneaky.length);
    expect(isProtectedRemediationPath(P('.specode.lock.json '))).toBe(true);
  });

  it('PBT: any case variant of a governance path is rejected', () => {
    const paths = ['specode.yaml', '.specode.lock.json', '.github/workflows/ci.yml', '.gitattributes', '.specode/x.json', ...extra];
    fc.assert(
      fc.property(fc.constantFrom(...paths), fc.array(fc.boolean(), { minLength: 30, maxLength: 30 }), (p, flips) => {
        const variant = [...p].map((c, i) => (flips[i] === true ? c.toUpperCase() : c)).join('');
        const { allowed } = filterRemediableEdits([{ file: variant, find: 'x', replace: 'y' }], () => false, { governancePaths: extra });
        return allowed.length === 0;
      }),
    );
  });
});

describe('domain: applyTextEdits uniqueness and state sha width', () => {
  it('treats overlapping occurrences as ambiguous', () => {
    expect(applyTextEdits('aaa', [{ file: 'a', find: 'aa', replace: 'b' }])).toEqual({ content: 'aaa', applied: 0, skipped: 1 });
    expect(applyTextEdits('xabababx', [{ file: 'a', find: 'abab', replace: 'q' }]).applied).toBe(0);
    expect(applyTextEdits('xaax', [{ file: 'a', find: 'aa', replace: 'b' }]).content).toBe('xbx');
  });

  it('PBT: an applied edit had exactly one (possibly overlapping) occurrence', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[ab]{0,12}$/), fc.stringMatching(/^[ab]{1,3}$/), (content, find) => {
        let count = 0;
        for (let i = 0; i + find.length <= content.length; i++) if (content.startsWith(find, i)) count++;
        return applyTextEdits(content, [{ file: 'a', find, replace: 'Z' }]).applied === (count === 1 ? 1 : 0);
      }),
    );
  });

  it('accepts 40- and 64-hex shas in the state file, nothing else', () => {
    const st = (sha: string) => JSON.stringify({ version: 1, attempts: [{ sha, signature: 's', outcome: 'no_fix', at: 't' }] });
    expect(parseRemediationState(st('a'.repeat(40)))?.attempts).toHaveLength(1);
    expect(parseRemediationState(st('b'.repeat(64)))?.attempts).toHaveLength(1);
    expect(parseRemediationState(st('a'.repeat(41)))).toBeNull();
    expect(parseRemediationState(st('a'.repeat(63)))).toBeNull();
    expect(parseRemediationState(st('A'.repeat(40)))).toBeNull();
  });
});

describe('repo-file: confined to the root, never through symlinks', () => {
  it('refuses `..` traversal and absolute paths for read and write', () => {
    const parent = tmp('specode-repofile-');
    const repo = join(parent, 'repo');
    mkdirSync(repo);
    writeFileSync(join(parent, 'outside.txt'), 'OUTSIDE');
    writeFileSync(join(repo, 'in.txt'), 'IN');
    expect(readRepoFileNoFollow(repo, '../outside.txt')).toBeNull();
    expect(readRepoFileNoFollow(repo, 'sub/../../outside.txt')).toBeNull();
    expect(readRepoFileNoFollow(repo, join(parent, 'outside.txt'))).toBeNull();
    expect(readRepoFileNoFollow(repo, join(repo, 'in.txt'))).toBeNull();
    expect(writeRepoFileNoFollow(repo, '../outside.txt', 'PWNED')).toBe(false);
    expect(writeRepoFileNoFollow(repo, join(parent, 'outside.txt'), 'PWNED')).toBe(false);
    expect(readFileSync(join(parent, 'outside.txt'), 'utf8')).toBe('OUTSIDE');
    // In-root paths still work, including a harmless inner `..`.
    expect(readRepoFileNoFollow(repo, 'in.txt')).toBe('IN');
    expect(readRepoFileNoFollow(repo, 'x/../in.txt')).toBe('IN');
    expect(writeRepoFileNoFollow(repo, 'in.txt', 'NEW')).toBe(true);
    expect(readFileSync(join(repo, 'in.txt'), 'utf8')).toBe('NEW');
  });

  it('stays null/false when a parent directory is a symlink (outside or inside the root)', () => {
    const parent = tmp('specode-repofile-');
    const repo = join(parent, 'repo');
    mkdirSync(join(repo, 'tests'), { recursive: true });
    mkdirSync(join(parent, 'out'));
    writeFileSync(join(parent, 'out', 'secret.txt'), 'SECRET');
    writeFileSync(join(repo, 'tests', 'a.spec.ts'), 'SPEC');
    symlinkSync(join(parent, 'out'), join(repo, 'dirlink'));
    symlinkSync(join(repo, 'tests'), join(repo, 'alias'));
    expect(readRepoFileNoFollow(repo, 'dirlink/secret.txt')).toBeNull();
    expect(writeRepoFileNoFollow(repo, 'dirlink/secret.txt', 'x')).toBe(false);
    // An in-repo alias would dodge path-based spec protection.
    expect(readRepoFileNoFollow(repo, 'alias/a.spec.ts')).toBeNull();
    expect(writeRepoFileNoFollow(repo, 'alias/a.spec.ts', 'x')).toBe(false);
    expect(readFileSync(join(parent, 'out', 'secret.txt'), 'utf8')).toBe('SECRET');
    expect(readFileSync(join(repo, 'tests', 'a.spec.ts'), 'utf8')).toBe('SPEC');
  });
});

describe('remediate: presets and a custom --config are never shown to or edited by the LLM', () => {
  const PRESET = 'escapeHatches:\n  rules: [type_bypass]\n';

  it('rejects the whole patch when one edit targets a preset file', async () => {
    const repo = makeRepo(
      { 'specode.yaml': `${BASE_CONFIG}presets: [presets/team.yaml]\n`, 'presets/team.yaml': PRESET, 'src/a.ts': 'export const x = 1;\n' },
      { 'presets/team.yaml': `${PRESET}# touched\n`, 'src/a.ts': HATCH },
    );
    let req: FixRequest | undefined;
    const fixer = async (r: FixRequest): Promise<LlmFixResult> => {
      req = r;
      return { status: 'ok', edits: [VALID, { file: 'presets/team.yaml', find: 'rules: [type_bypass]', replace: 'rules: []' }] };
    };
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(req!.files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(result!.status).toBe('open');
    expect(result!.editsApplied).toBe(0);
    expect(result!.violations.filter((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION').map((v) => v.file)).toEqual(['presets/team.yaml']);
    expect(read(repo, 'presets/team.yaml')).toBe(`${PRESET}# touched\n`);
    expect(read(repo, 'src/a.ts')).toBe(HATCH);
    expect(state(repo)!.attempts.at(-1)!.outcome).toBe('rejected');
  });

  it('rejects edits to the config file named by --config (any case)', async () => {
    const cfg = `${BASE_CONFIG}mode: enforce\n`;
    for (const target of ['harness.yaml', 'HARNESS.yaml']) {
      const repo = makeRepo(
        { 'harness.yaml': cfg, 'src/a.ts': 'export const x = 1;\n' },
        { 'harness.yaml': `${cfg}# touched\n`, 'src/a.ts': HATCH },
      );
      let req: FixRequest | undefined;
      const fixer = async (r: FixRequest): Promise<LlmFixResult> => {
        req = r;
        return { status: 'ok', edits: [VALID, { file: target, find: 'mode: enforce', replace: 'mode: observe' }] };
      };
      const { result } = await cmdRemediate({ cwd: repo, config: 'harness.yaml' }, { generateFixesImpl: fixer });
      expect(req!.files.map((f) => f.path)).toEqual(['src/a.ts']);
      expect(JSON.stringify(req!.files)).not.toContain('mode: enforce');
      expect(result!.editsApplied).toBe(0);
      expect(result!.violations.some((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION')).toBe(true);
      expect(read(repo, 'harness.yaml')).toContain('mode: enforce');
      expect(read(repo, 'src/a.ts')).toBe(HATCH);
    }
  });
});

describe('remediate: paths are relative to the specode root, not cwd', () => {
  it('--config pkg/specode.yaml edits pkg/src/a.ts and keeps state in pkg/.specode/', async () => {
    const repo = makeRepo(
      { 'pkg/specode.yaml': BASE_CONFIG, 'pkg/src/a.ts': 'export const x = 1;\n', 'src/a.ts': HATCH },
      { 'pkg/src/a.ts': HATCH },
    );
    let req: FixRequest | undefined;
    const fixer = async (r: FixRequest): Promise<LlmFixResult> => {
      req = r;
      return { status: 'ok', edits: [VALID] };
    };
    const { result, error } = await cmdRemediate({ cwd: repo, config: 'pkg/specode.yaml' }, { generateFixesImpl: fixer });
    expect(error).toBeUndefined();
    expect(req!.files).toEqual([{ path: 'src/a.ts', content: HATCH }]);
    expect(result!.status).toBe('clean');
    expect(read(repo, 'pkg/src/a.ts')).toBe('export const x = (v as number);\n');
    expect(read(repo, 'src/a.ts')).toBe(HATCH);
    expect(existsSync(join(repo, '.specode'))).toBe(false);
    expect(parseRemediationState(read(repo, 'pkg/.specode/remediate.json'))!.attempts).toEqual([]);
  });

  it('reads the circuit-breaker state from the root too', async () => {
    const repo = makeRepo({ 'pkg/specode.yaml': BASE_CONFIG, 'pkg/src/a.ts': 'export const x = 1;\n' }, { 'pkg/src/a.ts': HATCH });
    mkdirSync(join(repo, 'pkg', '.specode'));
    writeFileSync(join(repo, 'pkg', '.specode', 'remediate.json'), '{bad');
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => {
      calls++;
      return { status: 'ok', edits: [VALID] };
    };
    const { result } = await cmdRemediate({ cwd: repo, config: 'pkg/specode.yaml' }, { generateFixesImpl: fixer });
    expect(calls).toBe(0);
    expect(result!.status).toBe('stuck');
  });
});

describe('remediate: a fallback where the LLM was never called costs no attempt', () => {
  const NOT_CALLED: readonly FallbackReason[] = ['missing_api_key', 'provider_mismatch', 'invalid_config', 'input_cap_exceeded', 'run_budget_exceeded'];
  const CALLED: readonly FallbackReason[] = ['http_error', 'timeout', 'invalid_response', 'output_truncated'];

  it.each(NOT_CALLED)('%s: repeated runs stay open, never STUCK, and record no attempt', async (reason) => {
    const repo = simpleRepo();
    for (let i = 0; i < 3; i++) {
      const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fallback(reason) });
      expect(result!.status).toBe('open');
      expect(result!.exitCode).toBe(1);
      expect(result!.attempts).toEqual([]);
      expect(result!.llmFallbackReason).toBe(reason);
      expect(result!.violations.some((v) => v.code === 'REMEDIATION_STUCK')).toBe(false);
    }
    if (reason === 'input_cap_exceeded' || reason === 'run_budget_exceeded') {
      // A cap denial records a halt (so `ci` can notify a human), never an attempt.
      expect(state(repo)).toMatchObject({ attempts: [], halt: { reason: 'budget_exhausted' } });
    } else {
      expect(existsSync(join(repo, '.specode', 'remediate.json'))).toBe(false);
    }
    // Once the LLM is reachable the loop still has its full budget.
    const fixed = await cmdRemediate({ cwd: repo }, { generateFixesImpl: async () => ({ status: 'ok', edits: [VALID] }) });
    expect(fixed.result!.status).toBe('clean');
  });

  it.each(CALLED)('%s: a real LLM attempt is recorded and the same signature then trips the breaker', async (reason) => {
    const repo = simpleRepo();
    let calls = 0;
    const fixer = async (): Promise<LlmFixResult> => {
      calls++;
      return { status: 'fallback', reason };
    };
    const first = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(first.result!.status).toBe('open');
    expect(first.result!.llmFallbackReason).toBe(reason);
    expect(state(repo)!.attempts.map((a) => a.outcome)).toEqual(['no_fix']);
    const second = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(second.result!.status).toBe('stuck');
    expect(calls).toBe(1);
  });

  it('the attempt cap (maxAttempts) still stops a fixer that keeps changing the signature', async () => {
    const repo = makeRepo(
      { 'specode.yaml': `${BASE_CONFIG}remediation:\n  maxAttempts: 3\n`, 'src/a.ts': 'export const x = 1;\n' },
      { 'src/a.ts': HATCH },
    );
    let calls = 0;
    const fixer = async (r: FixRequest): Promise<LlmFixResult> => {
      calls++;
      const content = r.files[0]!.content;
      return { status: 'ok', edits: [{ file: 'src/a.ts', find: content, replace: `${content}export const y${calls} = w${calls} as any;\n` }] };
    };
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(calls).toBe(3);
    expect(result!.status).toBe('stuck');
    expect(result!.violations.some((v) => v.code === 'REMEDIATION_STUCK')).toBe(true);
  });

  it('a missing key after a recorded attempt does not erase or extend the history', async () => {
    const repo = simpleRepo();
    await cmdRemediate({ cwd: repo }, { generateFixesImpl: fallback('invalid_response') });
    const before = read(repo, '.specode/remediate.json');
    // Same signature as the recorded attempt → breaker trips before any fallback matters.
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fallback('missing_api_key') });
    expect(result!.status).toBe('stuck');
    expect(state(repo)!.attempts[0]).toEqual(parseRemediationState(before)!.attempts[0]);
  });
});

describe('remediate view: the LLM fallback reason is visible in text and --json', () => {
  it('shows reason and detail in both modes', async () => {
    const repo = simpleRepo();
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fallback('missing_api_key') });
    const text = remediateView.text(result!, false);
    expect(text.stderr).toContain('missing_api_key');
    expect(text.stderr).toContain('SPECODE_LLM_API_KEY');
    expect(text.stderr).toContain('no attempt consumed');
    const doc: unknown = JSON.parse(remediateView.json(result!));
    expect(doc).toMatchObject({ command: 'remediate', ok: false, llmFallbackReason: 'missing_api_key', stats: { attempts: 0, editsApplied: 0 } });

    const capped = { ...result!, llmFallbackReason: 'run_budget_exceeded' as const, llmFallbackDetail: 'llm.maxCallsPerRun (1) reached' };
    expect(remediateView.text(capped, false).stderr).toContain('run_budget_exceeded: llm.maxCallsPerRun (1) reached');
    expect(JSON.parse(remediateView.json(capped))).toMatchObject({ llmFallbackReason: 'run_budget_exceeded', llmFallbackDetail: 'llm.maxCallsPerRun (1) reached' });
  });

  it('omits the fields when there was no fallback (schema stays additive)', async () => {
    const repo = simpleRepo();
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: async () => ({ status: 'ok', edits: [VALID] }) });
    const doc: unknown = JSON.parse(remediateView.json(result!));
    expect(doc).not.toHaveProperty('llmFallbackReason');
    expect(doc).not.toHaveProperty('llmFallbackDetail');
    expect(remediateView.text(result!, false).stdout).toContain('clean');
  });
});

describe('remediate: git failures carry the same codes as check', () => {
  it('an unknown --base yields REF_NOT_FOUND with a Fix', async () => {
    const repo = simpleRepo();
    const outcome = await cmdRemediate({ cwd: repo, base: 'no-such-ref' }, { generateFixesImpl: fallback('missing_api_key') });
    expect(outcome.result).toBeUndefined();
    expect(outcome.gitError).toBe('REF_NOT_FOUND');
    const failure = toFailure('remediate', outcome);
    expect(failure.code).toBe('REF_NOT_FOUND');
    expect(failure.why.length).toBeGreaterThan(0);
    expect(failure.fix).toContain('--base');
  });
});
