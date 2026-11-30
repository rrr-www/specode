import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendAttempt,
  applyTextEdits,
  decideNext,
  filterRemediableEdits,
  isProtectedRemediationPath,
  MAX_STATE_ATTEMPTS,
  parseAuditFile,
  parseRemediationState,
  violationSignature,
} from '../../src/domain/remediation.js';
import { MAX_AUDIT_FINDINGS, mergeAuditFindings } from '../../src/domain/audit.js';
import type { RemediationAttempt } from '../../src/domain/remediation.js';
import { parseConfig } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { Violation } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import type { LlmFixResult } from '../../src/adapters/llm-remediation.js';

const SHA = 'a'.repeat(40) as CommitSha;
const P = (p: string) => toPosixPath(p);

const vio = (file: string, code: Violation['code'] = 'ESCAPE_HATCH', line = 1): Violation => ({
  code,
  file: P(file),
  line,
  message: `m-${file}-${line}`,
  why: 'w',
  fix: 'f',
});

const attempt = (signature: string, outcome: RemediationAttempt['outcome'] = 'applied'): RemediationAttempt => ({
  sha: SHA,
  signature,
  outcome,
  at: '2026-01-01T00:00:00Z',
});

// ---------- violationSignature ----------

describe('violationSignature', () => {
  it('is order-independent and changes with content', () => {
    const a = violationSignature([vio('b.ts', 'ESCAPE_HATCH'), vio('a.ts', 'EVIDENCE_MISSING')]);
    const b = violationSignature([vio('a.ts', 'EVIDENCE_MISSING'), vio('b.ts', 'ESCAPE_HATCH')]);
    expect(a).toBe(b);
    expect(a).not.toBe(violationSignature([vio('a.ts')]));
  });

  const hatch = (line: number, message = 'Escape hatch `as any` added in src/a.ts', snippet?: string): Violation => ({
    code: 'ESCAPE_HATCH',
    file: P('src/a.ts'),
    line,
    message,
    why: 'w',
    fix: 'f',
    ...(snippet !== undefined ? { snippet } : {}),
  });

  it('is robust to pure line shifts (a fixer prepending lines cannot reset the breaker)', () => {
    const s1 = violationSignature([hatch(1, undefined, 'const x = v as any;')]);
    const s2 = violationSignature([hatch(2, undefined, 'const x = v as any;')]);
    const s9 = violationSignature([hatch(9, undefined, '  const x = v  as any;  ')]);
    expect(s2).toBe(s1);
    expect(s9).toBe(s1);
    // Line references inside the message text are normalised too.
    expect(violationSignature([hatch(1, 'bad at line 3 (x.ts:3:7)')])).toBe(
      violationSignature([hatch(1, 'bad at line 4 (x.ts:4:1)')]),
    );
  });

  it('distinguishes different errors at the same code/file/line', () => {
    const a = violationSignature([hatch(5, 'Escape hatch `as any` added in src/a.ts')]);
    const b = violationSignature([hatch(5, 'Escape hatch `@ts-ignore` added in src/a.ts')]);
    expect(a).not.toBe(b);
    const c = violationSignature([hatch(5, undefined, 'foo as any')]);
    const d = violationSignature([hatch(5, undefined, 'bar as any')]);
    expect(c).not.toBe(d);
  });

  it('counts multiplicity: two identical violations differ from one', () => {
    expect(violationSignature([hatch(1), hatch(2)])).not.toBe(violationSignature([hatch(1)]));
  });

  it('PBT: deterministic and order-independent', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            line: fc.integer({ min: 1, max: 500 }),
            message: fc.string({ minLength: 1 }),
            file: fc.constantFrom('src/a.ts', 'src/b.ts'),
          }),
          { maxLength: 6 },
        ),
        (rows) => {
          const vs = rows.map((r) => ({ ...hatch(r.line, r.message), file: P(r.file) }));
          return violationSignature(vs) === violationSignature([...vs].reverse());
        },
      ),
    );
  });
});

// ---------- decideNext ----------

describe('decideNext', () => {
  it('continues while under the cap with changing signatures', () => {
    expect(decideNext([], 's1', 3)).toBe('fix');
    expect(decideNext([attempt('s1')], 's2', 3)).toBe('fix');
    expect(decideNext([attempt('s1'), attempt('s2')], 's3', 3)).toBe('fix');
  });

  it('escalates at the hard attempt cap', () => {
    const at = [attempt('a'), attempt('b'), attempt('c')];
    expect(decideNext(at, 'd', 3)).toBe('stuck');
  });

  it('escalates when the same signature repeats twice in a row', () => {
    const at = [attempt('x'), attempt('s'), attempt('s')];
    expect(decideNext(at, 's', 5)).toBe('stuck');
  });

  // Charter: "same error signature twice in a row → stop immediately". The
  // previous assertion here expected 'fix' on the first repeat (defect: it
  // allowed a second LLM call on an identical signature).
  it('escalates on the first repeat: previous attempt had the same signature', () => {
    expect(decideNext([attempt('s')], 's', 3)).toBe('stuck');
    expect(decideNext([attempt('x'), attempt('s')], 's', 3)).toBe('stuck');
  });

  it('continues when the signature differs from the immediately preceding attempt', () => {
    expect(decideNext([attempt('s'), attempt('x')], 's', 3)).toBe('fix');
  });

  it('PBT: never allows two consecutive attempts with an identical signature', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('a', 'b'), { minLength: 1, maxLength: 4 }), fc.constantFrom('a', 'b'), (sigs, cur) => {
        const at = sigs.map((s) => attempt(s));
        const last = sigs[sigs.length - 1];
        return last !== cur || decideNext(at, cur, 3) === 'stuck';
      }),
    );
  });
});

// ---------- appendAttempt (bounded breaker memory) ----------

describe('appendAttempt', () => {
  it('does not append a second consecutive stuck record', () => {
    const at = [attempt('a'), attempt('a', 'stuck')];
    expect(appendAttempt(at, attempt('a', 'stuck'))).toEqual(at);
    expect(appendAttempt([attempt('a')], attempt('a', 'stuck'))).toHaveLength(2);
  });

  it('trims deterministically to the newest MAX_STATE_ATTEMPTS while keeping the breaker tripped', () => {
    const many = Array.from({ length: MAX_STATE_ATTEMPTS }, (_, i) => attempt(`s${i}`));
    const next = appendAttempt(many, attempt('new'));
    expect(next).toHaveLength(MAX_STATE_ATTEMPTS);
    expect(next[next.length - 1]!.signature).toBe('new');
    expect(next[0]!.signature).toBe('s1');
    expect(decideNext(next, 'other', 3)).toBe('stuck');
    expect(parseRemediationState(JSON.stringify({ version: 1, attempts: next }))).not.toBeNull();
  });

  it('PBT: state never exceeds MAX_STATE_ATTEMPTS no matter how many appends', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom<RemediationAttempt['outcome']>('applied', 'no_fix', 'stuck', 'rejected', 'not_applied'), { maxLength: 120 }), (outs) => {
        let at: readonly RemediationAttempt[] = [];
        for (const o of outs) at = appendAttempt(at, attempt('s', o));
        return at.length <= MAX_STATE_ATTEMPTS;
      }),
    );
  });
});

// ---------- filterRemediableEdits ----------

describe('filterRemediableEdits', () => {
  const isSpec = (p: string) => p.startsWith('tests/');

  it('allows non-spec edits and rejects spec-path edits as scope violations', () => {
    const { allowed, rejected } = filterRemediableEdits(
      [
        { file: 'src/a.ts', find: 'x', replace: 'y' },
        { file: 'tests/a.spec.ts', find: 'x', replace: 'y' },
      ],
      (p) => isSpec(p as string),
    );
    expect(allowed).toHaveLength(1);
    expect(allowed[0]!.file).toBe('src/a.ts');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.code).toBe('REMEDIATION_SCOPE_VIOLATION');
    expect(rejected[0]!.file).toBe('tests/a.spec.ts');
  });

  it('always rejects edits to the spec lock, config, CI code, and CODEOWNERS (constitution)', () => {
    const protected_ = [
      'specode.yaml',
      '.specode.lock.json',
      '.github/workflows/specode.yml',
      '.github/workflows/release.yml',
      '.github/actions/setup/action.yml',
      'action.yml',
      '.github/CODEOWNERS',
    ];
    const { allowed, rejected } = filterRemediableEdits(
      [
        ...protected_.map((file) => ({ file, find: 'x', replace: 'y' })),
        { file: 'src/ok.ts', find: 'x', replace: 'y' },
        { file: '.github/PULL_REQUEST_TEMPLATE.md', find: 'x', replace: 'y' },
      ],
      (p) => isSpec(p as string),
    );
    expect(allowed.map((e) => e.file).sort()).toEqual([
      '.github/PULL_REQUEST_TEMPLATE.md',
      'src/ok.ts',
    ]);
    expect(rejected).toHaveLength(protected_.length);
    expect(rejected.every((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION')).toBe(true);
  });

  it('matches protected paths case-insensitively and protects .gitattributes and .specode/ state', () => {
    const sneaky = [
      'SPECODE.YAML',
      'Specode.Yaml',
      '.SPECODE.LOCK.JSON',
      '.github/WORKFLOWS/ci.yml',
      '.GITHUB/workflows/ci.yml',
      '.gitattributes',
      'src/.GitAttributes',
      '.specode/remediate.json',
      '.SPECODE/audit.json',
      'TESTS/a.spec.ts',
    ];
    const { allowed, rejected } = filterRemediableEdits(
      sneaky.map((file) => ({ file, find: 'x', replace: 'y' })),
      (p) => isSpec(p as string),
    );
    expect(allowed).toEqual([]);
    expect(rejected).toHaveLength(sneaky.length);
    expect(rejected.every((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION')).toBe(true);
  });

  it('isProtectedRemediationPath leaves ordinary sources alone', () => {
    expect(isProtectedRemediationPath(P('src/specode.ts'))).toBe(false);
    expect(isProtectedRemediationPath(P('docs/gitattributes.md'))).toBe(false);
    expect(isProtectedRemediationPath(P('.github/PULL_REQUEST_TEMPLATE.md'))).toBe(false);
    expect(isProtectedRemediationPath(P('src/action.yml'))).toBe(false);
  });
});

describe('filterRemediableEdits — path safety', () => {
  const isSpec = (p: string) => p.startsWith('tests/');
  const edit = (file: string) => ({ file, find: 'x', replace: 'y' });

  it('rejects paths that normalize onto protected/spec files via ..', () => {
    const sneaky = [
      'a/../specode.yaml',
      'x/../../specode.yaml',
      'a/../.specode.lock.json',
      'a/../.github/workflows/ci.yml',
      'a/../tests/x.spec.ts',
      './a/../specode.yaml',
    ];
    const { allowed, rejected } = filterRemediableEdits(sneaky.map(edit), (p) => isSpec(p as string));
    expect(allowed).toHaveLength(0);
    expect(rejected).toHaveLength(sneaky.length);
    expect(rejected.every((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION')).toBe(true);
  });

  it('rejects repo-escaping, absolute, and .git paths', () => {
    const evil = [
      '../escape.ts',
      '../../outside/x.ts',
      '/etc/hostname',
      'C:/win/x.ts',
      '.git/config',
      '.git/hooks/pre-commit',
      'a/.git/config',
    ];
    const { allowed, rejected } = filterRemediableEdits(evil.map(edit), () => false);
    expect(allowed).toHaveLength(0);
    expect(rejected).toHaveLength(evil.length);
  });

  it('rejects edits to files that were not in the violation set sent to the LLM', () => {
    const { allowed, rejected } = filterRemediableEdits(
      [edit('src/a.ts'), edit('src/other.ts'), edit('tests/x.spec.ts')],
      (p) => isSpec(p as string),
      { allowedPaths: new Set(['src/a.ts', 'src/other.ts']) },
    );
    expect(allowed.map((e) => e.file)).toEqual(['src/a.ts', 'src/other.ts']);
    expect(rejected.map((v) => v.file)).toEqual(['tests/x.spec.ts']);
  });

  it('rejects in-scope-lookalike files absent from allowedPaths', () => {
    const { allowed, rejected } = filterRemediableEdits(
      [edit('src/injected.ts')],
      () => false,
      { allowedPaths: new Set(['src/a.ts']) },
    );
    expect(allowed).toHaveLength(0);
    expect(rejected).toHaveLength(1);
  });

  it('PBT: paths containing .. or .git segments are never allowed', () => {
    fc.assert(
      fc.property(
        fc
          .array(fc.constantFrom('a', 'b', 'src', 'x.ts', '..', '.', '.git', 'specode.yaml'), {
            minLength: 1,
            maxLength: 6,
          })
          .map((segs) => segs.join('/')),
        (p) => {
          const segs = p.split('/');
          const unsafe = segs.includes('..') || segs.includes('.git');
          const { allowed } = filterRemediableEdits([edit(p)], () => false);
          return !unsafe || allowed.length === 0;
        },
      ),
    );
  });
});

// ---------- applyTextEdits ----------

describe('applyTextEdits', () => {
  it('applies exact-match edits sequentially', () => {
    const r = applyTextEdits('const x = v as any;\nlet y = 2;', [
      { file: 'a.ts', find: 'as any', replace: 'as unknown' },
    ]);
    expect(r.applied).toBe(1);
    expect(r.content).toContain('as unknown');
  });

  it('skips edits whose find is absent or ambiguous', () => {
    const missing = applyTextEdits('abc', [{ file: 'a.ts', find: 'zzz', replace: 'q' }]);
    expect(missing.applied).toBe(0);
    expect(missing.content).toBe('abc');
    const ambiguous = applyTextEdits('aa aa', [{ file: 'a.ts', find: 'aa', replace: 'b' }]);
    expect(ambiguous.applied).toBe(0);
    expect(ambiguous.content).toBe('aa aa');
  });
});

// ---------- schemas ----------

describe('state/audit schemas', () => {
  it('round-trips state and rejects malformed input', () => {
    const st = { version: 1, attempts: [attempt('s')] };
    expect(parseRemediationState(JSON.stringify(st))?.attempts).toHaveLength(1);
    expect(parseRemediationState('{bad')).toBeNull();
    expect(parseRemediationState('{"version":2,"attempts":[]}')).toBeNull();
  });

  it('round-trips an audit file', () => {
    const af = {
      version: 1,
      sha: 'a'.repeat(40),
      source: 'deterministic',
      findings: [{ file: 'src/a.ts', severity: 'error', message: 'm', suggestion: 's' }],
    };
    expect(parseAuditFile(JSON.stringify(af))?.findings).toHaveLength(1);
    expect(parseAuditFile('{"version":9}')).toBeNull();
  });

  it('accepts the truthful outcomes rejected / not_applied', () => {
    const st = { version: 1, attempts: [attempt('s', 'rejected'), attempt('t', 'not_applied')] };
    expect(parseRemediationState(JSON.stringify(st))?.attempts).toHaveLength(2);
  });

  it('treats an over-long state as invalid (the CLI then fails closed)', () => {
    const st = { version: 1, attempts: Array.from({ length: MAX_STATE_ATTEMPTS + 1 }, () => attempt('s')) };
    expect(parseRemediationState(JSON.stringify(st))).toBeNull();
  });

  it('audit file carries an optional omitted-findings count', () => {
    const af = { version: 1, sha: 'a'.repeat(40), source: 'llm', findings: [], omitted: 3 };
    expect(parseAuditFile(JSON.stringify(af))?.omitted).toBe(3);
    expect(parseAuditFile('{bad')).toBeNull();
    expect(parseAuditFile(JSON.stringify({ ...af, findings: Array.from({ length: 51 }, () => af.findings[0] ?? { file: 'a', severity: 'info', message: 'm' }) }))).toBeNull();
  });
});

// ---------- mergeAuditFindings ----------

describe('mergeAuditFindings', () => {
  const det = (file: string, line?: number) => ({
    file,
    ...(line !== undefined ? { line } : {}),
    severity: 'error' as const,
    message: `d-${file}-${line ?? 0}`,
    suggestion: 's',
  });
  const provided = new Map([['src/a.ts', 10]]);

  it('LLM findings only add — an empty LLM reply keeps every deterministic finding', () => {
    const r = mergeAuditFindings([det('src/a.ts', 1)], [], provided);
    expect(r.findings).toEqual([det('src/a.ts', 1)]);
    expect(r.omitted).toBe(0);
  });

  it('drops LLM findings citing files not provided or lines out of range', () => {
    const r = mergeAuditFindings(
      [det('src/a.ts', 1)],
      [det('src/a.ts', 10), det('src/a.ts', 11), det('src/other.ts', 1), det('src/a.ts')],
      provided,
    );
    expect(r.findings).toEqual([det('src/a.ts', 1), det('src/a.ts', 10), det('src/a.ts')]);
    expect(r.droppedLlm).toBe(2);
  });

  it('truncates deterministically to MAX_AUDIT_FINDINGS, deterministic findings first', () => {
    const many = Array.from({ length: 60 }, (_, i) => det('src/a.ts', i + 1));
    const r = mergeAuditFindings(many, [det('src/a.ts', 2)], new Map([['src/a.ts', 100]]));
    expect(r.findings).toHaveLength(MAX_AUDIT_FINDINGS);
    expect(r.findings[0]).toEqual(det('src/a.ts', 1));
    expect(r.omitted).toBe(11);
  });
});

// ---------- config ----------

describe('config: remediation', () => {
  it('defaults maxAttempts to 3', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(res.ok && res.value.remediation.maxAttempts).toBe(3);
    expect(res.ok && res.value.remediation.maxEditsPerRun).toBe(20);
  });
  it('parses explicit config', () => {
    const res = parseConfig(
      'version: 1\nspecPaths: ["tests/**"]\nremediation:\n  maxAttempts: 2\n  maxEditsPerRun: 5\n',
    );
    expect(res.ok && res.value.remediation.maxAttempts).toBe(2);
  });
  it('rejects maxAttempts above the charter cap of 3 with a Fix', () => {
    for (const n of [4, 5]) {
      const res = parseConfig(`version: 1\nspecPaths: ["tests/**"]\nremediation:\n  maxAttempts: ${n}\n`);
      expect(res.ok).toBe(false);
      if (res.ok) continue;
      expect(res.error.issues[0]!.path).toBe('remediation.maxAttempts');
      expect(res.error.issues[0]!.fix).toContain('maxAttempts');
      expect(res.error.issues[0]!.fix).toContain('3');
    }
  });
});

// ---------- PBT ----------

describe('PBT', () => {
  it('applyTextEdits never throws and preserves content when nothing applies', () => {
    fc.assert(
      fc.property(fc.string(), fc.array(fc.string({ minLength: 1 }), { maxLength: 3 }), (src, finds) => {
        const edits = finds.map((find) => ({ file: 'a.ts', find, replace: 'R' }));
        const r = applyTextEdits(src, edits);
        return typeof r.content === 'string' && r.applied >= 0;
      }),
    );
  });

  it('decideNext is deterministic', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string(), { maxLength: 8 }),
        fc.string(),
        fc.integer({ min: 1, max: 5 }),
        (sigs, cur, max) => {
          const at = sigs.map((s) => attempt(s));
          const d1 = decideNext(at, cur, max);
          const d2 = decideNext(at, cur, max);
          return d1 === d2 && (d1 === 'fix' || d1 === 'stuck');
        },
      ),
    );
  });
});

// ---------- integration: cmdRemediate / cmdAudit on temp repos ----------

// The LLM was called but returned nothing usable. (A fallback where no call was
// made — e.g. a missing key — consumes no attempt: see remediation-safety.spec.ts.)
const noLlm = async (): Promise<LlmFixResult> => ({ status: 'fallback', reason: 'invalid_response' });

describe('remediate + audit integration', () => {
  let repo: string;

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'specode-rem-'));
    const git = (args: readonly string[]) =>
      execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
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
    // Introduce an escape hatch as the "PR" change.
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = v as any;\n');
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('audit writes deterministic findings without an LLM', async () => {
    const { result, error } = await cmdAudit(
      { cwd: repo },
      { auditImpl: async () => ({ status: 'fallback', reason: 'missing_api_key' }) },
    );
    expect(error).toBeUndefined();
    expect(result!.findings.length).toBeGreaterThan(0);
    expect(result!.source).toBe('deterministic');
    const af = parseAuditFile(readFileSync(join(repo, '.specode', 'audit.json'), 'utf8'));
    expect(af!.findings[0]!.file).toBe('src/a.ts');
  });

  it('remediate without a usable LLM reply reports no_fix and records the attempt', async () => {
    const { result } = await cmdRemediate(
      { cwd: repo },
      { generateFixesImpl: noLlm },
    );
    expect(result!.exitCode).toBe(1);
    const st = parseRemediationState(readFileSync(join(repo, '.specode', 'remediate.json'), 'utf8'));
    expect(st!.attempts.length).toBe(1);
    expect(st!.attempts[0]!.outcome).toBe('no_fix');
  });

  it('remediate escalates to REMEDIATION_STUCK after repeated identical failures', async () => {
    await cmdRemediate({ cwd: repo }, { generateFixesImpl: noLlm });
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: noLlm });
    expect(result!.status).toBe('stuck');
    expect(result!.violations.some((v) => v.code === 'REMEDIATION_STUCK')).toBe(true);
    // Source file untouched: still contains the escape hatch.
    expect(readFileSync(join(repo, 'src', 'a.ts'), 'utf8')).toContain('as any');
  });

  it('remediate applies injected LLM edits and reaches clean', async () => {
    rmSync(join(repo, '.specode', 'remediate.json'), { force: true });
    const fixer = async (): Promise<LlmFixResult> => ({
      status: 'ok',
      edits: [{ file: 'src/a.ts', find: 'v as any', replace: '(v as number)' }],
    });
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: fixer });
    expect(result!.exitCode).toBe(0);
    expect(result!.status).toBe('clean');
    expect(readFileSync(join(repo, 'src', 'a.ts'), 'utf8')).toContain('(v as number)');
    // State reset after success.
    const st = parseRemediationState(readFileSync(join(repo, '.specode', 'remediate.json'), 'utf8'));
    expect(st!.attempts).toHaveLength(0);
  });

  it('rejects edits that target spec files (scope violation, nothing applied)', async () => {
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = v as any;\n');
    rmSync(join(repo, '.specode', 'remediate.json'), { force: true });
    const evil = async (): Promise<LlmFixResult> => ({
      status: 'ok',
      edits: [{ file: 'tests/a.spec.ts', find: "it('x'", replace: "it.skip('x'" }],
    });
    const { result } = await cmdRemediate({ cwd: repo }, { generateFixesImpl: evil });
    expect(result!.violations.some((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION')).toBe(true);
    expect(readFileSync(join(repo, 'tests', 'a.spec.ts'), 'utf8')).toContain("it('x'");
    expect(result!.exitCode).toBe(1);
  });

  it('never writes through a symlink — an edit on a linked file leaves the outside target untouched', async () => {
    const symRepo = mkdtempSync(join(tmpdir(), 'specode-sym-'));
    const outside = mkdtempSync(join(tmpdir(), 'specode-sym-out-'));
    try {
      const git = (args: readonly string[]) =>
        execFileSync('git', [...args], { cwd: symRepo, shell: false, encoding: 'utf8' });
      git(['init', '-q', '-b', 'main']);
      git(['config', 'user.email', 't@t.dev']);
      git(['config', 'user.name', 't']);
      writeFileSync(join(symRepo, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      mkdirSync(join(symRepo, 'src'), { recursive: true });
      git(['add', '-A']);
      git(['commit', '-qm', 'base']);
      // Untracked symlink whose target lives outside the repo and carries an escape hatch.
      writeFileSync(join(outside, 'leak.ts'), 'export const x = v as any;\n');
      symlinkSync(join(outside, 'leak.ts'), join(symRepo, 'src', 'link.ts'));

      const fixer = async (): Promise<LlmFixResult> => ({
        status: 'ok',
        edits: [{ file: 'src/link.ts', find: 'v as any', replace: '(v as number)' }],
      });
      await cmdRemediate({ cwd: symRepo }, { generateFixesImpl: fixer });
      expect(readFileSync(join(outside, 'leak.ts'), 'utf8')).toBe('export const x = v as any;\n');
    } finally {
      rmSync(symRepo, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
