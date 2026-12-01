import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/domain/config.js';
import { DEFAULT_LLM_LIMITS } from '../../src/domain/llm-budget.js';
import { parseSpecLockManifest, verifySpecLock } from '../../src/domain/spec-lock.js';
import { evaluateEvidence } from '../../src/domain/evidence.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';

/**
 * v0.1.0 backward-compatibility regression: the minimal v0.1 config must
 * keep working unmodified and warning-free (Additive-Only schema invariant),
 * and Phase-2 artifacts absent from a v0.1 repo must not produce violations.
 */

// The exact v0.1.0 minimal config shape (no Phase-2 fields).
const V01_CONFIG = `
version: 1
mode: enforce
specPaths:
  - "tests/**/*.spec.ts"
riskTiers:
  tier2: ["src/domain/**"]
  tier1: ["src/**", "tests/**"]
  tier0: ["docs/**", "*.md"]
escapeHatches:
  languages: auto
  rules: [type_bypass, lint_bypass, test_skip]
decisionCard:
  llm: true
  maxFilesForLlm: 20
`;

describe('v0.1.0 backward compatibility', () => {
  it('minimal v0.1 config parses and materializes all Phase-2 defaults', () => {
    const res = parseConfig(V01_CONFIG);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const c = res.value;
    // Phase-2 sections all default — no warnings, no required migration.
    expect(c.boundaries).toEqual([]);
    expect(c.mutation).toEqual({
      maxMutantsPerPr: 20,
      minScore: 0.8,
      timeoutSec: 15,
      budgetSec: 90,
      testCommand: [],
    });
    expect(c.evidence).toEqual({ required: [], requiredWhen: [] });
    expect(c.remediation).toEqual({ maxAttempts: 3, maxEditsPerRun: 20, auto: false });
    // LLM token/cost caps are additive and defaulted — a v0.1 config gets them for free.
    expect(c.llm).toEqual(DEFAULT_LLM_LIMITS);
    expect(c.factory).toEqual({
      tier0AutoMerge: false,
      botLogins: ['github-actions[bot]', 'specode[bot]'],
    });
    // v0.1 semantics preserved.
    expect(c.mode).toBe('enforce');
    expect(c.riskTiers.tier2).toEqual(['src/domain/**']);
    expect(c.escapeHatches.languages).toBe('auto');
    expect(c.slop).toEqual({ languages: 'auto', rules: [] });
  });

  it('the bare-minimum v0.1 config (version + specPaths only) still works', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.mode).toBe('observe');
    expect(res.value.factory.tier0AutoMerge).toBe(false);
  });

  it('unknown top-level keys are still rejected (strict schema)', () => {
    const res = parseConfig(`${V01_CONFIG}unknownKey: true\n`);
    expect(res.ok).toBe(false);
  });

  it('a v0.1 manifest parses and verifies with v0.3 semantics', () => {
    // Manifest as serialized by v0.1 `specode lock`.
    const manifestText = JSON.stringify({
      version: 1,
      lockedAt: '2026-01-01T00:00:00Z',
      reason: 'v0.1 lock',
      files: {
        'tests/a.spec.ts': { sha256: 'f'.repeat(64), lines: 10, testCount: 3 },
      },
    });
    const manifest = parseSpecLockManifest(manifestText);
    expect(manifest).not.toBeNull();
    const r = verifySpecLock(
      manifest!,
      [{ path: toPosixPath('tests/a.spec.ts'), sha256: 'f'.repeat(64), lines: 10, testCount: 3 }],
      {},
    );
    expect(r.violations).toEqual([]);
    // Test-count decrease still flagged, same as v0.1.
    const r2 = verifySpecLock(
      manifest!,
      [{ path: toPosixPath('tests/a.spec.ts'), sha256: 'e'.repeat(64), lines: 8, testCount: 2 }],
      {},
    );
    expect(r2.violations.length).toBeGreaterThan(0);
  });

  it('absent Phase-2 artifacts produce no violations on a v0.1 repo', () => {
    // No evidence.json, no mutation.json, empty required kinds → silent.
    expect(evaluateEvidence(null, 'a'.repeat(40) as CommitSha, [])).toEqual([]);
  });
});
