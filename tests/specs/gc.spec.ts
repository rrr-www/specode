import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectEntropy } from '../../src/domain/gc.js';
import type { GcState } from '../../src/domain/gc.js';
import { parseConfig } from '../../src/domain/config.js';
import type { SpecodeConfig } from '../../src/domain/config.js';
import type { SpecLockManifest } from '../../src/domain/spec-lock.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { cmdGc } from '../../src/cli/commands/gc.js';

const SHA = 'a'.repeat(40) as CommitSha;
const OTHER = 'b'.repeat(40) as CommitSha;

function cfg(yaml: string): SpecodeConfig {
  const res = parseConfig(yaml);
  if (!res.ok) throw new Error(`config failed: ${res.error.message}`);
  return res.value;
}

const EMPTY_STATE: GcState = { mutation: null, audit: null, evidence: null, remediation: null, learn: null };

function manifestFor(paths: readonly string[]): SpecLockManifest {
  const files: Record<string, { sha256: string; lines: number }> = {};
  for (const p of paths) files[p] = { sha256: 'f'.repeat(64), lines: 10 };
  return { version: 1, lockedAt: '2026-01-01T00:00:00Z', reason: '', files };
}

// ---------- dead globs ----------

describe('collectEntropy: dead_glob', () => {
  const c = cfg(
    'version: 1\nspecPaths: ["tests/**", "schemas/**"]\nriskTiers:\n  tier2: ["src/domain/**", "legacy/**"]\n  tier0: ["docs/**"]\n',
  );
  const files = ['tests/a.spec.ts', 'src/domain/x.ts', 'docs/readme.md'].map(toPosixPath);

  it('flags globs that match no repo file', () => {
    const findings = collectEntropy({ config: c, files, manifest: null, state: EMPTY_STATE, headSha: SHA });
    const dead = findings.filter((f) => f.kind === 'dead_glob').map((f) => f.subject);
    expect(dead).toContain('schemas/**');
    expect(dead).toContain('legacy/**');
    expect(dead).not.toContain('tests/**');
    expect(dead).not.toContain('src/domain/**');
    expect(dead).not.toContain('docs/**');
  });

  it('flags boundary `from` globs that match nothing', () => {
    const cb = cfg(
      'version: 1\nspecPaths: ["tests/**"]\nboundaries:\n  - name: b\n    from: ["src/edge/**"]\n    forbidImports: ["node:fs"]\n',
    );
    const findings = collectEntropy({
      config: cb,
      files: ['tests/a.spec.ts'].map(toPosixPath),
      manifest: null,
      state: EMPTY_STATE,
      headSha: SHA,
    });
    const dead = findings.filter((f) => f.kind === 'dead_glob').map((f) => f.subject);
    expect(dead).toContain('src/edge/**');
  });

  it('emits no dead_glob when every glob matches', () => {
    const ok = cfg('version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier1: ["src/**"]\n');
    const findings = collectEntropy({
      config: ok,
      files: ['tests/a.spec.ts', 'src/x.ts'].map(toPosixPath),
      manifest: null,
      state: EMPTY_STATE,
      headSha: SHA,
    });
    expect(findings.filter((f) => f.kind === 'dead_glob')).toEqual([]);
  });
});

// ---------- lock hygiene ----------

describe('collectEntropy: lock hygiene', () => {
  const c = cfg('version: 1\nspecPaths: ["tests/**"]\n');
  const files = ['tests/a.spec.ts'].map(toPosixPath);

  it('missing_lock when spec files exist but no manifest', () => {
    const findings = collectEntropy({ config: c, files, manifest: null, state: EMPTY_STATE, headSha: SHA });
    const m = findings.filter((f) => f.kind === 'missing_lock');
    expect(m).toHaveLength(1);
    expect(m[0]!.fix).toContain('specode lock');
  });

  it('no missing_lock when nothing matches specPaths', () => {
    const findings = collectEntropy({
      config: c,
      files: ['src/x.ts'].map(toPosixPath),
      manifest: null,
      state: EMPTY_STATE,
      headSha: SHA,
    });
    expect(findings.filter((f) => f.kind === 'missing_lock')).toEqual([]);
  });

  it('stale_lock_entry for manifest paths outside current specPaths', () => {
    const m = manifestFor(['tests/a.spec.ts', 'tests/old.spec.ts']);
    const narrower = cfg('version: 1\nspecPaths: ["tests/a.spec.ts"]\n');
    const findings = collectEntropy({
      config: narrower,
      files: ['tests/a.spec.ts'].map(toPosixPath),
      manifest: m,
      state: EMPTY_STATE,
      headSha: SHA,
    });
    const stale = findings.filter((f) => f.kind === 'stale_lock_entry').map((f) => f.subject);
    expect(stale).toEqual(['tests/old.spec.ts']);
  });
});

// ---------- stale state files ----------

describe('collectEntropy: stale state', () => {
  const c = cfg('version: 1\nspecPaths: ["tests/**"]\nevidence:\n  required: ["smoke"]\n');
  const files = ['tests/a.spec.ts'].map(toPosixPath);
  const manifest = manifestFor(['tests/a.spec.ts']);

  it('flags audit/mutation reports bound to a different SHA', () => {
    const state: GcState = {
      mutation: { version: 1, sha: OTHER, recordedAt: 't', score: 1, killed: 0, survived: 0, timeouts: 0, survivors: [] },
      audit: { version: 1, sha: OTHER, source: 'deterministic', findings: [] },
      evidence: null,
      remediation: null,
      learn: null,
    };
    const findings = collectEntropy({ config: c, files, manifest, state, headSha: SHA });
    const stale = findings.filter((f) => f.kind === 'stale_state').map((f) => f.subject);
    expect(stale).toContain('.specode/mutation.json');
    expect(stale).toContain('.specode/audit.json');
  });

  it('flags a learn report bound to a different SHA, pointing at the file', () => {
    const state: GcState = {
      mutation: null,
      audit: null,
      evidence: null,
      remediation: null,
      learn: { version: 1, sha: OTHER, recordedAt: 't', scanned: 10, incidents: [], proposals: [] },
    };
    const findings = collectEntropy({ config: c, files, manifest, state, headSha: SHA });
    const stale = findings.filter((f) => f.kind === 'stale_state');
    expect(stale.map((f) => f.subject)).toContain('.specode/learn.json');
    const learnFinding = stale.find((f) => f.subject === '.specode/learn.json');
    expect(learnFinding!.file).toBe('.specode/learn.json');
  });

  it('skips staleness when headSha is unknown', () => {
    const state: GcState = {
      mutation: { version: 1, sha: OTHER, recordedAt: 't', score: 1, killed: 0, survived: 0, timeouts: 0, survivors: [] },
      audit: null,
      evidence: null,
      remediation: null,
      learn: null,
    };
    const findings = collectEntropy({ config: c, files, manifest, state, headSha: null });
    expect(findings.filter((f) => f.kind === 'stale_state')).toEqual([]);
  });

  it('flags leftover remediation attempts', () => {
    const state: GcState = {
      mutation: null,
      audit: null,
      evidence: null,
      remediation: {
        version: 1,
        attempts: [{ sha: SHA, signature: 's', outcome: 'no_fix', at: 't' }],
      },
      learn: null,
    };
    const findings = collectEntropy({ config: c, files, manifest, state, headSha: SHA });
    const leftover = findings.filter((f) => f.kind === 'stale_state').map((f) => f.subject);
    expect(leftover).toContain('.specode/remediate.json');
  });

  it('flags evidence records for kinds no longer required', () => {
    const state: GcState = {
      mutation: null,
      audit: null,
      evidence: {
        version: 1,
        records: [
          { version: 1, kind: 'smoke', sha: SHA, recordedAt: 't', command: ['true'], exitCode: 0, durationMs: 1 },
          { version: 1, kind: 'obsolete', sha: SHA, recordedAt: 't', command: ['true'], exitCode: 0, durationMs: 1 },
        ],
      },
      remediation: null,
      learn: null,
    };
    const findings = collectEntropy({ config: c, files, manifest, state, headSha: SHA });
    const orphans = findings.filter((f) => f.kind === 'orphan_evidence').map((f) => f.subject);
    expect(orphans).toEqual(['obsolete']);
  });
});

// ---------- ordering & cleanliness ----------

describe('collectEntropy: determinism', () => {
  it('clean repo yields zero findings', () => {
    const c = cfg('version: 1\nspecPaths: ["tests/**"]\n');
    const findings = collectEntropy({
      config: c,
      files: ['tests/a.spec.ts'].map(toPosixPath),
      manifest: manifestFor(['tests/a.spec.ts']),
      state: EMPTY_STATE,
      headSha: SHA,
    });
    expect(findings).toEqual([]);
  });

  it('findings are sorted by kind then subject', () => {
    const c = cfg('version: 1\nspecPaths: ["zzz/**", "aaa/**"]\n');
    const findings = collectEntropy({ config: c, files: [], manifest: null, state: EMPTY_STATE, headSha: SHA });
    const keys = findings.map((f) => `${f.kind}:${f.subject}`);
    const sorted = [...keys].sort();
    expect(keys).toEqual(sorted);
  });

  it('PBT: dead_glob findings are a subset of configured globs', () => {
    const globs = fc.array(fc.stringMatching(/^[a-z]{1,8}\/\*\*$/), { minLength: 1, maxLength: 6 });
    fc.assert(
      fc.property(globs, fc.array(fc.stringMatching(/^[a-z]{1,8}\/[a-z]{1,8}\.ts$/), { maxLength: 10 }), (gs, fs_) => {
        const res = parseConfig(`version: 1\nspecPaths: ${JSON.stringify([...new Set(gs)])}\n`);
        if (!res.ok) return true;
        const findings = collectEntropy({
          config: res.value,
          files: fs_.map(toPosixPath),
          manifest: null,
          state: EMPTY_STATE,
          headSha: SHA,
        });
        return findings.every((f) => f.kind !== 'dead_glob' || gs.includes(f.subject));
      }),
    );
  });
});

// ---------- integration: cmdGc ----------

describe('cmdGc integration', () => {
  let repo: string;
  function git(dir: string, args: readonly string[]): string {
    return execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' });
  }

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'specode-gc-'));
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.email', 't@t.dev']);
    git(repo, ['config', 'user.name', 't']);
    mkdirSync(join(repo, 'tests'), { recursive: true });
    writeFileSync(join(repo, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
    // dead glob: legacy/** matches nothing; enforce mode → exit 1
    writeFileSync(
      join(repo, 'specode.yaml'),
      'version: 1\nmode: enforce\nspecPaths: ["tests/**", "legacy/**"]\n',
    );
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'base']);
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('reports entropy and exits 1 in enforce mode', async () => {
    const { result, error } = await cmdGc({ cwd: repo });
    expect(error).toBeUndefined();
    expect(result!.exitCode).toBe(1);
    const kinds = result!.findings.map((f) => f.kind);
    expect(kinds).toContain('dead_glob');
    expect(kinds).toContain('missing_lock');
  });

  it('exits 0 in observe mode even with findings', async () => {
    writeFileSync(
      join(repo, 'specode.yaml'),
      'version: 1\nmode: observe\nspecPaths: ["tests/**", "legacy/**"]\n',
    );
    const { result } = await cmdGc({ cwd: repo });
    expect(result!.exitCode).toBe(0);
    expect(result!.findings.length).toBeGreaterThan(0);
    // restore enforce for other checks
    writeFileSync(
      join(repo, 'specode.yaml'),
      'version: 1\nmode: enforce\nspecPaths: ["tests/**", "legacy/**"]\n',
    );
  });

  it('a clean repo exits 0', async () => {
    const clean = mkdtempSync(join(tmpdir(), 'specode-gc-clean-'));
    try {
      git(clean, ['init', '-q', '-b', 'main']);
      git(clean, ['config', 'user.email', 't@t.dev']);
      git(clean, ['config', 'user.name', 't']);
      mkdirSync(join(clean, 'tests'), { recursive: true });
      writeFileSync(join(clean, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
      writeFileSync(join(clean, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n');
      git(clean, ['add', '-A']);
      git(clean, ['commit', '-qm', 'base']);
      // A truly clean repo also has a fresh spec-lock manifest.
      await cmdLock({ cwd: clean });
      const { result } = await cmdGc({ cwd: clean });
      expect(result!.exitCode).toBe(0);
      expect(result!.findings).toEqual([]);
    } finally {
      rmSync(clean, { recursive: true, force: true });
    }
  });
});
