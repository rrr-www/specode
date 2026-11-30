/**
 * CI code outside `.github/workflows/` (composite actions, a root action) and
 * CODEOWNERS decide what runs with the repository's secrets and who must
 * review. They are governance paths, and the `node-service` preset never
 * rates `.github/**` tier0, so a PR touching them is never auto-merged.
 */
import { describe, expect, it } from 'vitest';
import { checkGovernanceChanges, isGovernancePath } from '../../src/domain/governance.js';
import { parseConfigWithPresets } from '../../src/domain/presets.js';
import { evaluateRiskTier } from '../../src/domain/risk-tier.js';
import { tier0AutoMergeAllowed } from '../../src/domain/tier0-gate.js';
import { toPosixPath } from '../../src/domain/types.js';

const gov = (p: string) => isGovernancePath(toPosixPath(p));

describe('isGovernancePath — CI code and CODEOWNERS', () => {
  it('protects composite actions and a root action', () => {
    expect(gov('.github/actions/setup/action.yml')).toBe(true);
    expect(gov('.github/actions/release/scripts/publish.sh')).toBe(true);
    expect(gov('action.yml')).toBe(true);
    expect(gov('action.yaml')).toBe(true);
    expect(gov('.GitHub/Actions/x/Action.YML')).toBe(true);
  });

  it('protects every location GitHub reads CODEOWNERS from', () => {
    expect(gov('CODEOWNERS')).toBe(true);
    expect(gov('.github/CODEOWNERS')).toBe(true);
    expect(gov('docs/CODEOWNERS')).toBe(true);
  });

  it('protects ancestor CI code and CODEOWNERS outside the specode root', () => {
    expect(gov('../.github/actions/setup/action.yml')).toBe(true);
    expect(gov('../../action.yml')).toBe(true);
    expect(gov('../.github/CODEOWNERS')).toBe(true);
    expect(gov('../CODEOWNERS')).toBe(true);
    expect(gov('../q/action.yml')).toBe(false);
    expect(gov('../q/.github/actions/a/action.yml')).toBe(false);
  });

  it('does not widen to unrelated files', () => {
    expect(gov('src/action.yml')).toBe(false);
    expect(gov('src/CODEOWNERS')).toBe(false);
    expect(gov('action.yml.bak')).toBe(false);
    expect(gov('github/actions/a/action.yml')).toBe(false);
    expect(gov('.github/PULL_REQUEST_TEMPLATE.md')).toBe(false);
    expect(gov('.github/ISSUE_TEMPLATE/bug.md')).toBe(false);
  });

  it('checkGovernanceChanges flags each CI/CODEOWNERS path as a governance violation', () => {
    const v = checkGovernanceChanges(
      ['.github/actions/setup/action.yml', '.github/CODEOWNERS', 'action.yml', 'src/a.ts'].map(toPosixPath),
    );
    expect(v.map((x) => x.file)).toEqual(['.github/CODEOWNERS', '.github/actions/setup/action.yml', 'action.yml']);
    expect(v.every((x) => x.code === 'SPEC_LOCK_VIOLATION' && x.kind === 'governance')).toBe(true);
  });
});

describe('node-service preset — .github/** is never tier0', () => {
  const res = parseConfigWithPresets('version: 1\npresets: [node-service]\nfactory:\n  tier0AutoMerge: true\n', {});
  if (!res.ok) throw new Error('node-service config must parse');
  const config = res.value;

  it('moves .github/** from tier0 to tier2', () => {
    expect(config.riskTiers.tier0).not.toContain('.github/**');
    expect(config.riskTiers.tier2).toContain('.github/**');
  });

  for (const path of ['.github/actions/x/action.yml', '.github/CODEOWNERS', '.github/dependabot.yml']) {
    it(`rates ${path} tier2`, () => {
      expect(evaluateRiskTier([path], config.riskTiers).tier).toBe('tier2');
    });
  }

  it('docs-only changes stay tier0', () => {
    expect(evaluateRiskTier(['docs/a.md', 'README.md'], config.riskTiers).tier).toBe('tier0');
  });

  it('a non-governance .github path still closes the tier0 gate — via tier2 alone, zero violations', () => {
    const paths = ['.github/PULL_REQUEST_TEMPLATE.md'];
    const violations = checkGovernanceChanges(paths.map(toPosixPath));
    expect(violations).toHaveLength(0);
    const risk = evaluateRiskTier(paths, config.riskTiers);
    expect(risk.tier).toBe('tier2');
    const allowed = tier0AutoMergeAllowed({
      enabled: config.factory.tier0AutoMerge === true,
      pullRequest: true,
      certified: true,
      riskTier: risk.tier,
      verdict: 'pass',
      exitCode: 0,
      violations: violations.length,
      filesChanged: paths.length,
      filesOutsideRoot: 0,
    });
    expect(allowed).toBe(false);
  });

  for (const paths of [['.github/actions/x/action.yml'], ['.github/CODEOWNERS'], ['.github/actions/setup/action.yml', '.github/CODEOWNERS']]) {
    it(`closes the tier0 auto-merge gate for ${paths.join(' + ')}`, () => {
      const violations = checkGovernanceChanges(paths.map(toPosixPath));
      expect(violations.length).toBeGreaterThan(0);
      const allowed = tier0AutoMergeAllowed({
        enabled: config.factory.tier0AutoMerge === true,
        pullRequest: true,
        certified: true,
        riskTier: evaluateRiskTier(paths, config.riskTiers).tier,
        verdict: 'pass',
        exitCode: 0,
        violations: violations.length,
        filesChanged: paths.length,
        filesOutsideRoot: 0,
      });
      expect(allowed).toBe(false);
    });
  }
});
