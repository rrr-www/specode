/**
 * Case-insensitive filesystems (macOS, Windows) open `Specode.yaml` and
 * `specode.yaml` as the same file, so governance detection must not depend on
 * letter case, and a case variant must never earn a lower risk tier than the
 * spelling the config names.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import picomatch from 'picomatch';
import { checkGovernanceChanges, isGovernancePath } from '../../src/domain/governance.js';
import { evaluateRiskTier, evaluateRiskTierForChanges } from '../../src/domain/risk-tier.js';
import type { RiskTier } from '../../src/domain/risk-tier.js';
import type { RiskTiers } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';

const gov = (p: string, extra: readonly string[] = []) => isGovernancePath(toPosixPath(p), extra);

/** A copy of `s` with the letters selected by `flips` case-swapped. */
function caseVariant(s: string, flips: readonly boolean[]): string {
  return [...s]
    .map((c, i) => {
      if (flips[i % flips.length] !== true) return c;
      return c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase();
    })
    .join('');
}

const flipsArb = fc.array(fc.boolean(), { minLength: 1, maxLength: 40 });

describe('isGovernancePath — letter case', () => {
  it('matches the default governance files in any case', () => {
    expect(gov('Specode.yaml')).toBe(true);
    expect(gov('SPECODE.YAML')).toBe(true);
    expect(gov('.Specode.Lock.JSON')).toBe(true);
  });

  it('matches workflows and .gitattributes in any case', () => {
    expect(gov('.GitHub/workflows/ci.yml')).toBe(true);
    expect(gov('.github/WORKFLOWS/ci.yml')).toBe(true);
    expect(gov('.GitAttributes')).toBe(true);
    expect(gov('src/deep/.GITATTRIBUTES')).toBe(true);
  });

  it('matches extraPaths in any case, on either side', () => {
    expect(gov('Presets/Team.yaml', ['presets/team.yaml'])).toBe(true);
    expect(gov('presets/team.yaml', ['Presets/Team.YAML'])).toBe(true);
    expect(gov('presets/other.yaml', ['presets/team.yaml'])).toBe(false);
  });

  it('keeps the outside-the-root rule in any case', () => {
    expect(gov('../../.GitHub/Workflows/ci.yml')).toBe(true);
    expect(gov('../.GITATTRIBUTES')).toBe(true);
    expect(gov('../Specode.yaml')).toBe(false);
    expect(gov('../q/.GitAttributes')).toBe(false);
  });

  it('does not widen what counts as governance', () => {
    expect(gov('src/Specode.yaml')).toBe(false);
    expect(gov('specode.yaml.bak')).toBe(false);
    expect(gov('src/x.GitAttributes')).toBe(false);
    expect(gov('GitHub/workflows/ci.yml')).toBe(false);
  });

  it('checkGovernanceChanges reports the path as written', () => {
    const v = checkGovernanceChanges(['Specode.yaml', 'src/a.ts', '.GitHub/workflows/ci.yml'].map(toPosixPath));
    expect(v.map((x) => x.file)).toEqual(['.GitHub/workflows/ci.yml', 'Specode.yaml']);
    expect(v.every((x) => x.code === 'SPEC_LOCK_VIOLATION' && x.kind === 'governance')).toBe(true);
  });

  it('PBT: any case variant gets the same verdict as the original path', () => {
    const pathArb = fc.constantFrom(
      'specode.yaml',
      '.specode.lock.json',
      '.github/workflows/ci.yml',
      '.github/workflows/nested/release.yaml',
      '.gitattributes',
      'src/deep/.gitattributes',
      '../.gitattributes',
      '../../.github/workflows/ci.yml',
      'presets/team.yaml',
      'config/custom.yaml',
      '../specode.yaml',
      '../q/.gitattributes',
      'src/a.ts',
      'src/specode.yaml',
      'docs/readme.md',
      'github/workflows/ci.yml',
    );
    const extraArb = fc.subarray(['presets/team.yaml', 'config/custom.yaml']);
    fc.assert(
      fc.property(pathArb, extraArb, flipsArb, flipsArb, (p, extra, f1, f2) => {
        const expected = gov(p, extra);
        expect(gov(caseVariant(p, f1), extra)).toBe(expected);
        expect(gov(p, extra.map((e) => caseVariant(e, f2)))).toBe(expected);
        expect(gov(caseVariant(p, f1), extra.map((e) => caseVariant(e, f2)))).toBe(expected);
      }),
    );
  });
});

const TIERS: RiskTiers = {
  tier2: ['src/domain/**', '**/auth/**', '*.lock.json'],
  tier1: ['src/**', 'tests/**'],
  tier0: ['docs/**', '*.md'],
};
const RANK: Record<RiskTier, number> = { tier0: 0, tier1: 1, tier2: 2 };

/** The pre-fix, case-sensitive rating: the oracle the new rating may never go below. */
function caseSensitiveTier(file: string, tiers: RiskTiers): RiskTier {
  for (const t of ['tier2', 'tier1', 'tier0'] as const) {
    if (tiers[t].some((g) => picomatch.isMatch(file, g, { dot: true }))) return t;
  }
  return 'tier1';
}

describe('risk tier — letter case', () => {
  it('a case variant of a tier2 path is still tier2', () => {
    expect(evaluateRiskTier(['SRC/domain/a.ts'], TIERS).tier).toBe('tier2');
    expect(evaluateRiskTier(['src/Domain/A.TS'], TIERS).tier).toBe('tier2');
    expect(evaluateRiskTier(['lib/AUTH/login.ts'], TIERS).tier).toBe('tier2');
    expect(evaluateRiskTier(['Specode.Lock.JSON'], TIERS).tier).toBe('tier2');
  });

  it('records the pattern that raised the tier as evidence', () => {
    const r = evaluateRiskTier(['SRC/domain/a.ts'], TIERS);
    expect(r.files[0]?.matches).toEqual([{ pattern: 'src/domain/**', tier: 'tier2' }]);
  });

  it('a case-insensitive match never lowers a tier', () => {
    // Unmatched as written (tier1 default); only a tier0 glob matches when case is ignored.
    expect(evaluateRiskTier(['DOCS/a.md'], TIERS).tier).toBe('tier1');
    expect(evaluateRiskTier(['DOCS/a.md'], TIERS).files[0]?.matches).toEqual([]);
    expect(evaluateRiskTier(['Scripts/README.MD'], TIERS).tier).toBe('tier1');
  });

  it('leaves exactly-matching paths unchanged', () => {
    const r = evaluateRiskTier(['src/domain/x.ts', 'docs/a.md', 'scripts/b.sh'], TIERS);
    expect(r.files.map((f) => f.tier)).toEqual(['tier2', 'tier0', 'tier1']);
    expect(r.files[0]?.matches.length).toBe(2);
    expect(r.files[2]?.matches).toEqual([]);
  });

  it('a config pattern written in upper case still protects the lower-case path', () => {
    const tiers: RiskTiers = { tier2: ['SRC/Core/**'], tier1: [], tier0: ['**'] };
    expect(evaluateRiskTier(['src/core/a.ts'], tiers).tier).toBe('tier2');
  });

  it('applies to the old path of a rename too', () => {
    const r = evaluateRiskTierForChanges([{ path: 'docs/moved.md', oldPath: 'SRC/Domain/core.ts' }], TIERS);
    expect(r.tier).toBe('tier2');
  });

  const canonicalArb = fc.constantFrom(
    'src/domain/a.ts',
    'src/domain/deep/b.ts',
    'lib/auth/login.ts',
    'app.lock.json',
    'src/cli/c.ts',
    'tests/d.spec.ts',
    'docs/e.md',
    'readme.md',
    'scripts/f.sh',
  );

  it('PBT: a case variant is never rated below the spelling the config matches', () => {
    fc.assert(
      fc.property(canonicalArb, flipsArb, (p, flips) => {
        const original = evaluateRiskTier([p], TIERS).tier;
        const variant = evaluateRiskTier([caseVariant(p, flips)], TIERS).tier;
        expect(RANK[variant]).toBeGreaterThanOrEqual(RANK[original]);
      }),
    );
  });

  it('PBT: the rating is the higher of the case-sensitive and the case-insensitive rating', () => {
    const globArb = fc.constantFrom('src/**', 'SRC/**', 'src/domain/**', 'docs/**', 'Docs/**', '*.md', '**/auth/**', '**');
    const tiersArb = fc.record({
      tier2: fc.array(globArb, { maxLength: 3 }),
      tier1: fc.array(globArb, { maxLength: 3 }),
      tier0: fc.array(globArb, { maxLength: 3 }),
    });
    fc.assert(
      fc.property(canonicalArb, flipsArb, tiersArb, (p, flips, tiers) => {
        const file = caseVariant(p, flips);
        const got = evaluateRiskTier([file], tiers).tier;
        const sensitive = caseSensitiveTier(file, tiers);
        const insensitive = caseInsensitiveTier(file, tiers);
        expect(RANK[got]).toBeGreaterThanOrEqual(RANK[sensitive]);
        expect(RANK[got]).toBe(Math.max(RANK[sensitive], insensitive === null ? 0 : RANK[insensitive]));
      }),
    );
  });
});

/** Highest tier with a glob matching when letter case is ignored; null when none does. */
function caseInsensitiveTier(file: string, tiers: RiskTiers): RiskTier | null {
  for (const t of ['tier2', 'tier1', 'tier0'] as const) {
    if (tiers[t].some((g) => picomatch.isMatch(file, g, { dot: true, nocase: true }))) return t;
  }
  return null;
}
