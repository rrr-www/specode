import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { parseConfig, specGlobs } from '../../src/domain/config.js';
import { DEFAULT_LLM_LIMITS } from '../../src/domain/llm-budget.js';

const VALID = `
version: 1
mode: enforce
specPaths:
  - "tests/**/*.spec.ts"
  - "docs/specs/**"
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

describe('parseConfig', () => {
  it('parses a full valid config', () => {
    const res = parseConfig(VALID);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.mode).toBe('enforce');
    expect(res.value.specPaths).toContain('tests/**/*.spec.ts');
    expect(res.value.riskTiers.tier2).toEqual(['src/domain/**']);
    expect(res.value.decisionCard.maxFilesForLlm).toBe(20);
  });

  it('applies defaults for optional sections', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.mode).toBe('observe');
    expect(res.value.escapeHatches.languages).toBe('auto');
    expect(res.value.riskTiers).toEqual({ tier2: [], tier1: [], tier0: [] });
  });

  it('rejects invalid YAML with a fix hint', () => {
    const res = parseConfig('version: "unterminated\nspecPaths: [x/**');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('CONFIG_ERROR');
    expect(res.error.issues[0]?.fix).toContain('YAML');
  });

  it('rejects wrong version', () => {
    const res = parseConfig('version: 2\nspecPaths: ["x/**"]\n');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.issues.some((i) => i.path === 'version')).toBe(true);
    expect(res.error.issues[0]?.fix).toContain('version: 1');
  });

  it('rejects unknown keys (strict)', () => {
    const res = parseConfig('version: 1\nspecPaths: ["x/**"]\nbogus: 1\n');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.issues.some((i) => i.message.toLowerCase().includes('unrecognized'))).toBe(true);
    expect(res.error.issues[0]?.fix).toContain('bogus');
  });

  it('rejects empty specPaths', () => {
    const res = parseConfig('version: 1\nspecPaths: []\n');
    expect(res.ok).toBe(false);
  });

  it('rejects non-object yaml', () => {
    expect(parseConfig('42').ok).toBe(false);
    expect(parseConfig('').ok).toBe(false);
    expect(parseConfig('- a\n- b').ok).toBe(false);
  });

  it('rejects bad mode and bad rules with guidance', () => {
    const bad1 = parseConfig('version: 1\nmode: strict\nspecPaths: ["x/**"]\n');
    expect(bad1.ok).toBe(false);
    const bad2 = parseConfig(
      'version: 1\nspecPaths: ["x/**"]\nescapeHatches: { rules: [bogus_rule] }\n',
    );
    expect(bad2.ok).toBe(false);
  });

  it('normalizes Windows-style paths to POSIX', () => {
    const res = parseConfig(
      'version: 1\nspecPaths: ["tests\\\\specs\\\\**"]\nriskTiers: { tier2: ["src\\\\domain\\\\**"] }\n',
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.specPaths[0]).toBe('tests/specs/**');
    expect(res.value.riskTiers.tier2[0]).toBe('src/domain/**');
  });

  it('specGlobs returns posix-normalized paths', () => {
    const res = parseConfig(VALID);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    for (const g of specGlobs(res.value)) expect(g).not.toContain('\\');
  });

  it('produces section-specific fix hints', () => {
    const cases: [string, string][] = [
      ['version: 1\nspecPaths: ["x/**"]\nriskTiers: {tier2: "nope"}\n', 'riskTiers'],
      ['version: 1\nspecPaths: ["x/**"]\nescapeHatches: {languages: "ts"}\n', 'escapeHatches'],
      ['version: 1\nspecPaths: ["x/**"]\ndecisionCard: {llm: "yes"}\n', 'decisionCard'],
      ['version: "one"\nspecPaths: ["x/**"]\n', 'version'],
      ['version: 1\nmode: bad\nspecPaths: ["x/**"]\n', 'mode'],
      ['42\n', 'schema'],
      ['version: 1\nspecPaths: "x"\n', 'specPaths'],
    ];
    for (const [yaml, hint] of cases) {
      const res = parseConfig(yaml);
      expect(res.ok, yaml).toBe(false);
      if (res.ok) continue;
      expect(res.error.issues[0]?.fix.toLowerCase(), yaml).toContain(hint.toLowerCase());
    }
  });

  it('PBT: every issue carries a non-empty fix hint', () => {
    fc.assert(
      fc.property(fc.string(), (yaml) => {
        const res = parseConfig(yaml);
        if (res.ok) return true;
        return (
          res.error.code === 'CONFIG_ERROR' &&
          res.error.issues.length > 0 &&
          res.error.issues.every((i) => i.fix.length > 0 && i.message.length > 0)
        );
      }),
    );
  });
});

describe('config: llm caps (additive, defaulted)', () => {
  it('defaults the llm section when omitted', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.llm).toEqual(DEFAULT_LLM_LIMITS);
  });

  it('accepts partial overrides and fills the rest with defaults', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\nllm:\n  maxCallsPerRun: 2\n  maxCostUsdPerRun: 0\n');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.llm).toEqual({ ...DEFAULT_LLM_LIMITS, maxCallsPerRun: 2, maxCostUsdPerRun: 0 });
  });

  it('rejects out-of-range or unknown llm fields with an llm-specific Fix', () => {
    for (const yaml of [
      'llm:\n  maxOutputTokensPerCall: 0\n',
      'llm:\n  maxCallsPerRun: 1000\n',
      'llm:\n  maxCostUsdPerRun: -1\n',
      'llm:\n  maxTokens: 5\n',
    ]) {
      const res = parseConfig(`version: 1\nspecPaths: ["tests/**"]\n${yaml}`);
      expect(res.ok, yaml).toBe(false);
      if (res.ok) continue;
      expect(res.error.issues[0]!.fix, yaml).toContain('llm');
    }
  });

  it('gives a remediation-specific Fix for other remediation fields', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\nremediation:\n  maxEditsPerRun: 0\n');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.issues[0]!.fix).toContain('remediation');
  });

  it('rejects remediation.maxAttempts above the charter cap (3)', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\nremediation:\n  maxAttempts: 5\n');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.issues[0]!.fix).toContain('maxAttempts');
  });
});
