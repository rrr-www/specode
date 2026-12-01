import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  cardView,
  checkView,
  ciView,
  completionView,
  initView,
  lockView,
} from '../../src/cli/views-core.js';
import { renderFailure, runView } from '../../src/cli/dispatch.js';
import type { View } from '../../src/cli/dispatch.js';
import { CliError } from '../../src/cli/errors.js';
import type { CliFailure, CommandOutcome } from '../../src/cli/errors.js';
import { configSchema } from '../../src/domain/config-schema.js';
import type { SpecodeConfig } from '../../src/domain/config-schema.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { Violation } from '../../src/domain/types.js';
import type { PipelineResult } from '../../src/cli/pipeline.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import type { CheckResult } from '../../src/cli/commands/check.js';
import type { InitResult } from '../../src/cli/commands/init.js';
import type { LockResult } from '../../src/cli/commands/lock.js';
import type { CardResult } from '../../src/cli/commands/card.js';
import type { CiResult } from '../../src/cli/commands/ci.js';
import type { CompletionResult } from '../../src/cli/commands/completion.js';
import type { InitWarning } from '../../src/cli/hook-text.js';

const SHA = 'a'.repeat(40) as CommitSha;

const config = (mode: 'enforce' | 'observe' = 'enforce', specSeparation?: 'tier2'): SpecodeConfig =>
  configSchema.parse({ version: 1, mode, ...(specSeparation !== undefined ? { specSeparation } : {}) });

const vio = (overrides: Partial<Violation> = {}): Violation => ({
  code: 'ESCAPE_HATCH',
  file: toPosixPath('src/a.ts'),
  line: 1,
  message: 'm',
  why: 'w',
  fix: 'f',
  ...overrides,
});

const warning = (): InitWarning => ({
  code: 'CLAUDE_SETTINGS_INVALID',
  file: '.claude/settings.json',
  reason: 'bad json',
  message: 'settings invalid',
  why: 'w',
  fix: 'f',
});

const pipeline = (overrides: Partial<PipelineResult> = {}): PipelineResult => ({
  config: config(),
  root: '/repo',
  headSha: SHA,
  diff: { files: [] },
  outsideRootPaths: [],
  risk: { tier: 'tier1', files: [] },
  escapeViolations: [],
  boundaryViolations: [],
  evidenceViolations: [],
  specSeparationViolations: [],
  slopViolations: [],
  specLock: null,
  manifest: null,
  manifestState: { status: 'absent' },
  mutationReport: null,
  mutationSourceMatches: undefined,
  evidence: null,
  unsafeStateFiles: [],
  specFiles: [],
  changedSpecFiles: [],
  uncoveredSpecFiles: [],
  addedTestNames: [],
  sha: { status: 'unverified', violations: [] },
  violations: [],
  durationMs: 12,
  fileLineCounts: new Map(),
  existingSpecFiles: new Set(),
  ...overrides,
});

const check = (overrides: Partial<PipelineResult> = {}, exitCode: 0 | 1 = 0): CheckResult => ({
  pipeline: pipeline(overrides),
  exitCode,
});

const json = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>;

describe('initView', () => {
  const base: InitResult = {
    mode: 'greenfield',
    configPath: 'specode.yaml',
    written: ['specode.yaml', '.specode.lock.json'],
    skipped: [],
    languages: [],
    specPaths: ['tests/**'],
    warnings: [],
  };

  it('json reports ok, mode and written/skipped stats', () => {
    const r = { ...base, skipped: ['README.md'] };
    const doc = json(initView.json(r));
    expect(doc).toMatchObject({ version: 1, command: 'init', ok: true, mode: 'greenfield', stats: { filesWritten: 2, filesSkipped: 1 } });
    expect(doc.warnings).toBeUndefined();
  });

  it('json emits warnings only when init produced some', () => {
    const doc = json(initView.json({ ...base, warnings: [warning()] }));
    expect(doc.warnings).toEqual([{ code: 'CLAUDE_SETTINGS_INVALID', message: 'settings invalid', why: 'w', fix: 'f' }]);
  });

  it('text points at lock when the lock file was written, check otherwise', () => {
    expect(initView.text(base, false, 'en').stdout).toContain('specs are already locked');
    expect(initView.text({ ...base, written: ['specode.yaml'] }, false, 'en').stdout).toContain('run specode lock then specode check');
  });

  it('text lists skipped files and renders warnings on stderr', () => {
    const out = initView.text({ ...base, skipped: ['a'], warnings: [warning()] }, false, 'en');
    expect(out.stdout).toContain('skipped existing: a');
    expect(out.stderr).toContain('CLAUDE_SETTINGS_INVALID');
    expect(out.stderr).toContain('.claude/settings.json');
  });

  it('text renders warnings as warnings (⚠), never as the error marker (✖)', () => {
    // init exits 0 with warnings; an ✖ block on a successful run reads as a failure.
    const out = initView.text({ ...base, warnings: [warning()] }, false, 'en');
    expect(out.stderr).toContain('⚠');
    expect(out.stderr).not.toContain('✖');
    expect(out.stderr).toContain('Why');
    expect(out.stderr).toContain('Fix');
  });

  it('text ends with a Next block a newcomer can follow: check, then help', () => {
    const out = initView.text(base, false, 'en').stdout ?? '';
    expect(out).toContain('Next');
    expect(out).toContain('specode check');
    expect(out).toContain('specode help');
  });

  it('the Japanese Next block says the same', () => {
    const out = initView.text(base, false, 'ja').stdout ?? '';
    expect(out).toContain('次の手順');
    expect(out).toContain('specode check');
    expect(out).toContain('specode help');
  });

  it('without a lock file the Next block still leads with `specode lock`', () => {
    const out = initView.text({ ...base, written: ['specode.yaml'] }, false, 'en').stdout ?? '';
    expect(out).toContain('specode lock');
    expect(out).toContain('specode help');
  });

  it('exitCode is always 0', () => {
    expect(initView.exitCode(base)).toBe(0);
  });
});

describe('lockView', () => {
  const base: LockResult = { path: '.specode.lock.json', fileCount: 3, testTotal: 9, added: ['a'], removed: ['b'], changed: ['c'], reason: 'why', unchanged: false };

  it('json reports counts, deltas and the reason', () => {
    const doc = json(lockView.json(base));
    expect(doc).toMatchObject({ command: 'lock', ok: true, path: '.specode.lock.json', stats: { fileCount: 3, testTotal: 9 }, added: ['a'], removed: ['b'], changed: ['c'], reason: 'why' });
  });

  it('json omits reason when empty', () => {
    expect(json(lockView.json({ ...base, reason: '' })).reason).toBeUndefined();
  });

  it('text shows the delta and warns on an empty lock', () => {
    expect(lockView.text(base, false, 'en').stdout).toContain('+1 / -1 / ~1');
    expect(lockView.text({ ...base, fileCount: 0 }, false, 'en').stdout).toContain('No spec files matched');
  });

  it('exitCode is always 0', () => {
    expect(lockView.exitCode(base)).toBe(0);
  });
});

describe('checkView', () => {
  it('json: ok follows exitCode and headSha is emitted only when known', () => {
    expect(json(checkView.json(check())).headSha).toBe(SHA);
    expect(json(checkView.json(check({ headSha: null }))).headSha).toBeUndefined();
    expect(json(checkView.json(check({}, 1))).ok).toBe(false);
  });

  it('json: stats count each violation family', () => {
    const p = check({
      escapeViolations: [vio()],
      boundaryViolations: [{ rule: 'x', file: toPosixPath('a'), imported: toPosixPath('b'), line: 1, message: 'm', why: 'w', fix: 'f', code: 'BOUNDARY_VIOLATION' }],
      evidenceViolations: [vio()],
      specSeparationViolations: [vio()],
      specLock: {
        violations: [{ ...vio(), code: 'SPEC_LOCK_VIOLATION', kind: 'modified', file: toPosixPath('tests/a.spec.ts') }],
        addedSpecFiles: [],
        acknowledged: false,
      },
    });
    const stats = json(checkView.json(p)).stats as Record<string, unknown>;
    expect(stats).toMatchObject({ escapeHatches: 1, boundaryViolations: 1, evidenceViolations: 1, specLockViolations: 1 });
    expect(stats.specSeparationViolations).toBeUndefined();
  });

  it('json: specSeparationViolations appears only when the policy is configured', () => {
    const p = check({ config: config('enforce', 'tier2'), specSeparationViolations: [vio()] });
    expect((json(checkView.json(p)).stats as Record<string, unknown>).specSeparationViolations).toBe(1);
  });

  it('json: slopViolations appears only when slop rules are configured', () => {
    const withSlop = configSchema.parse({ version: 1, mode: 'enforce', slop: { rules: ['debug_leftover'] } });
    const on = check({ config: withSlop, slopViolations: [vio({ code: 'SLOP' })] });
    expect((json(checkView.json(on)).stats as Record<string, unknown>).slopViolations).toBe(1);
    const off = check({ slopViolations: [] });
    expect((json(checkView.json(off)).stats as Record<string, unknown>).slopViolations).toBeUndefined();
  });

  it('json: specWeakening is always present (empty when clean); uncoveredSpecFiles only when present', () => {
    const withReport = check({
      specWeakening: { findings: [], files: [{ file: toPosixPath('tests/a.spec.ts'), assertionsRemoved: 1, assertionsAdded: 0 }] },
      uncoveredSpecFiles: [toPosixPath('src/x.spec.ts')],
    });
    const doc = json(checkView.json(withReport));
    expect(doc.specWeakening).toEqual({ findings: [], files: [{ file: 'tests/a.spec.ts', assertionsRemoved: 1, assertionsAdded: 0 }] });
    expect(doc.uncoveredSpecFiles).toEqual(['src/x.spec.ts']);
    // Consumers must not branch on key presence: a clean run emits the empty report.
    const empty = json(checkView.json(check()));
    expect(empty.specWeakening).toEqual({ findings: [], files: [] });
    expect(empty.uncoveredSpecFiles).toBeUndefined();
  });

  it('text: passing run prints ✓ and the observe suffix only in observe mode', () => {
    expect(checkView.text(check(), false, 'en').stdout).toContain('specode check passed');
    const observe = checkView.text(check({ config: config('observe') }), false, 'en').stdout;
    expect(observe).toContain('(mode=observe)');
  });

  it('text: acknowledged violations do not count as active', () => {
    const p = check({ violations: [vio({ acknowledged: true }), vio()] });
    expect(p.pipeline.violations).toHaveLength(2);
    expect(checkView.text(p, false, 'en').stdout).toContain('1 violation');
  });

  it('text: observe mode explains whether violations block', () => {
    const observing = { config: config('observe'), violations: [vio()] };
    expect(checkView.text(check(observing, 0), false, 'en').stdout).toContain('not blocking');
    expect(checkView.text(check(observing, 1), false, 'en').stdout).toContain('block regardless of mode');
  });

  it('text: a weakening report appends the advisory notice', () => {
    const p = check({
      specWeakening: {
        findings: [{ file: toPosixPath('tests/a.spec.ts'), line: 3, kind: 'assertions_removed', detail: '-1 / +0' }],
        files: [{ file: toPosixPath('tests/a.spec.ts'), assertionsRemoved: 1, assertionsAdded: 0 }],
      },
    });
    expect(checkView.text(p, false, 'en').stdout).toContain('spec weakening');
  });

  it('exitCode passes through the command result', () => {
    expect(checkView.exitCode(check({}, 1))).toBe(1);
  });
});

describe('cardView', () => {
  const base: CardResult = { markdown: '# card', verdict: 'pass', headSha: SHA, llm: 'llm', exitCode: 0, violations: [vio()] };

  it('json: markdown body and stats', () => {
    const doc = json(cardView.json(base));
    expect(doc).toMatchObject({ command: 'card', ok: true, verdict: 'pass', headSha: SHA, markdown: '# card', stats: { llm: 1 } });
    expect(doc.outputPath).toBeUndefined();
  });

  it('json: outputPath replaces markdown and llm counts only the llm path', () => {
    const doc = json(cardView.json({ ...base, llm: 'fallback', outputPath: 'out/card.md' }));
    expect(doc).toMatchObject({ outputPath: 'out/card.md', stats: { llm: 0 } });
    expect(doc.markdown).toBeUndefined();
    expect(json(cardView.json({ ...base, headSha: null })).headSha).toBeUndefined();
  });

  it('text: markdown passthrough or the written-to confirmation', () => {
    expect(cardView.text(base, false, 'en').stdout).toBe('# card');
    expect(cardView.text({ ...base, outputPath: 'out/c.md' }, false, 'en').stdout).toContain('decision card → out/c.md (pass)');
  });

  it('exitCode passes through the command result', () => {
    expect(cardView.exitCode({ ...base, exitCode: 1 })).toBe(1);
  });
});

describe('ciView', () => {
  const base: CiResult = {
    verdict: 'pass',
    exitCode: 0,
    comment: 'created',
    cardState: 'ready',
    baseRef: 'main',
    certifiedSha: SHA,
    allowSpecChange: false,
    riskTier: 'tier1',
    autoMerge: true,
    commitStatus: 'posted',
    violations: [vio()],
    warnings: [{ code: 'X', message: 'm', why: 'w', fix: 'f' }],
  };

  it('json: full report shape', () => {
    const doc = json(ciView.json(base));
    expect(doc).toMatchObject({
      command: 'ci', ok: true, verdict: 'pass', comment: 'created', cardState: 'ready',
      baseRef: 'main', certifiedSha: SHA, allowSpecChange: false, riskTier: 'tier1',
      autoMerge: true, commitStatus: 'posted', stats: { commentCreated: 1 },
    });
    expect(doc.violations).toHaveLength(1);
    expect(doc.warnings).toHaveLength(1);
  });

  it('json: commentCreated counts only a fresh comment; optional keys stay absent', () => {
    const doc = json(ciView.json({ ...base, comment: 'skipped' }));
    expect(doc.stats).toEqual({ commentCreated: 0 });
    expect(doc.commentAction).toBeUndefined();
    expect(doc.autoMergeDisarm).toBeUndefined();
  });

  it('json: commentAction and autoMergeDisarm are emitted when present', () => {
    const doc = json(ciView.json({
      ...base,
      commentAction: 'created',
      autoMergeDisarm: 'disarmed',
    }));
    expect(doc.commentAction).toBe('created');
    expect(doc.autoMergeDisarm).toBe('disarmed');
  });

  it('text: one-line summary with the verdict', () => {
    expect(ciView.text(base, false, 'en').stdout).toContain('specode ci — verdict pass');
  });

  it('exitCode passes through the command result', () => {
    expect(ciView.exitCode({ ...base, exitCode: 1 })).toBe(1);
  });
});

describe('completionView', () => {
  const base: CompletionResult = { shellName: 'bash', script: 'complete -F _specode specode\n' };

  it('json and text carry the script', () => {
    expect(json(completionView.json(base))).toMatchObject({ command: 'completion', ok: true, shellName: 'bash', script: base.script });
    expect(completionView.text(base, false, 'en').stdout).toBe(base.script);
    expect(completionView.exitCode(base)).toBe(0);
  });
});

describe('runView + renderFailure', () => {
  const view: View<number> = {
    json: (n) => `{"n":${n}}`,
    text: (n) => (n === 0 ? { stderr: 'warn' } : { stdout: `n=${n}` }),
    exitCode: (n) => n,
  };

  const failure: CliFailure = { code: 'SPEC_LOCK_VIOLATION', message: 'bad', why: 'w', fix: 'f', file: 'tests/a.spec.ts', line: 3, issues: [{ path: 'p', message: 'm', fix: 'fx' }] };

  it('success + --json renders the view json with the view exit code', async () => {
    const r = await runView('check', async () => ({ result: 1 }), view, { json: true, color: false });
    expect(r).toEqual({ code: 1, stdout: '{"n":1}', stderr: '' });
  });

  it('success + text renders stdout/stderr with undefined coerced to empty', async () => {
    const r = await runView('check', async () => ({ result: 7 }), view, { json: false, color: false });
    expect(r).toEqual({ code: 7, stdout: 'n=7', stderr: '' });
    const e = await runView('check', async () => ({ result: 0 }), view, { json: false, color: false });
    expect(e).toEqual({ code: 0, stdout: '', stderr: 'warn' });
  });

  it('an outcome without a result becomes a coded failure (exit 2)', async () => {
    const outcome: CommandOutcome<number> = { error: 'boom', code: 'SHA_MISMATCH' };
    const r = await runView('check', async () => outcome, view, { json: true, color: false });
    const doc = json(r.stdout);
    expect(r.code).toBe(2);
    expect(doc).toMatchObject({ command: 'check', ok: false, code: 'SHA_MISMATCH', error: 'boom' });
  });

  it('a thrown CliError renders its failure instead of crashing', async () => {
    const r = await runView('check', async () => { throw new CliError(failure); }, view, { json: true, color: false });
    const doc = json(r.stdout);
    expect(r.code).toBe(2);
    expect(doc).toMatchObject({ code: 'SPEC_LOCK_VIOLATION', file: 'tests/a.spec.ts', line: 3 });
    expect(doc.issues).toEqual([{ path: 'p', message: 'm', fix: 'fx' }]);
  });

  it('an unknown thrown error propagates', async () => {
    await expect(runView('check', async () => { throw new Error('nope'); }, view, { json: true, color: false })).rejects.toThrow('nope');
  });

  it('renderFailure text writes code, location, Why and Fix to stderr', () => {
    const r = renderFailure('check', failure, { json: false, color: false });
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('SPEC_LOCK_VIOLATION');
    expect(r.stderr).toContain('tests/a.spec.ts:3');
    expect(r.stderr).toContain('Why');
    expect(r.stderr).toContain('Fix');
  });

  it('PBT: any failure fields still produce a schema-valid error document', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.string(), fc.string(), fc.string(), (code, message, why, fix) => {
        const doc = json(renderFailure('check', { code, message, why, fix }, { json: true, color: false }).stdout);
        expect(doc.command).toBe('check');
        expect(doc.ok).toBe(false);
        expect(doc.code).toBe(code);
        expect(doc.error).toBe(message);
      }),
    );
  });
});
