import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  evaluateRiskTier,
  evaluateRiskTierForChanges,
  riskResultKey,
  UNMATCHED_DEFAULT_TIER,
} from '../../src/domain/risk-tier.js';
import type { RiskTiers } from '../../src/domain/config.js';

const TIERS: RiskTiers = {
  tier2: ['src/domain/**', '**/auth/**', '*.lock.json'],
  tier1: ['src/**', 'tests/**'],
  tier0: ['docs/**', '*.md'],
};

describe('evaluateRiskTier', () => {
  it('returns tier2 when any file matches a tier2 pattern', () => {
    const r = evaluateRiskTier(['docs/readme.md', 'src/domain/core.ts'], TIERS);
    expect(r.tier).toBe('tier2');
    const dom = r.files.find((f) => f.file === 'src/domain/core.ts');
    expect(dom?.matches[0]?.pattern).toBe('src/domain/**');
  });

  it('returns tier1 for unmatched files (conservative default)', () => {
    const r = evaluateRiskTier(['scripts/build.sh'], TIERS);
    expect(r.tier).toBe(UNMATCHED_DEFAULT_TIER);
    expect(r.files[0]?.matches).toEqual([]);
  });

  it('returns tier0 when all files are docs', () => {
    const r = evaluateRiskTier(['docs/a.md', 'guide.md'], TIERS);
    expect(r.tier).toBe('tier0');
  });

  it('empty diff is tier0', () => {
    expect(evaluateRiskTier([], TIERS).tier).toBe('tier0');
  });

  it('normalizes windows separators before matching', () => {
    const r = evaluateRiskTier(['src\\domain\\x.ts'], TIERS);
    expect(r.tier).toBe('tier2');
  });

  it('prefers tier2 over tier1 when a file matches both', () => {
    const r = evaluateRiskTier(['src/domain/x.ts'], TIERS);
    expect(r.files[0]?.tier).toBe('tier2');
    expect(r.files[0]?.matches.length).toBe(2);
  });

  it('PBT: result is invariant to input ordering', () => {
    const fileArb = fc.array(
      fc.constantFrom(
        'src/domain/a.ts',
        'src/cli/b.ts',
        'docs/c.md',
        'tests/d.spec.ts',
        'lib/e.py',
        'other/f.txt',
      ),
      { minLength: 0, maxLength: 8 },
    );
    fc.assert(
      fc.property(fileArb, fc.nat(), (files, rot) => {
        const rotated =
          files.length === 0
            ? files
            : [...files.slice(rot % files.length), ...files.slice(0, rot % files.length)];
        const reversed = [...files].reverse();
        const key = riskResultKey(evaluateRiskTier(files, TIERS));
        return (
          key === riskResultKey(evaluateRiskTier(rotated, TIERS)) &&
          key === riskResultKey(evaluateRiskTier(reversed, TIERS))
        );
      }),
    );
  });

  it('PBT: adding a tier2 file always yields tier2 (monotonicity)', () => {
    const fileArb = fc.array(fc.constantFrom('docs/a.md', 'src/b.ts', 'x/y.z'), {
      maxLength: 6,
    });
    fc.assert(
      fc.property(fileArb, (files) => {
        const r = evaluateRiskTier([...files, 'src/domain/pinned.ts'], TIERS);
        return r.tier === 'tier2';
      }),
    );
  });

  it('PBT: removing files never increases the tier', () => {
    const rank = { tier0: 0, tier1: 1, tier2: 2 } as const;
    const fileArb = fc.array(fc.constantFrom('src/domain/a.ts', 'docs/a.md', 'src/x.ts'), {
      minLength: 1,
      maxLength: 6,
    });
    fc.assert(
      fc.property(fileArb, fc.nat(), (files, dropIdx) => {
        const full = evaluateRiskTier(files, TIERS).tier;
        const rest = files.filter((_, i) => i !== dropIdx % files.length);
        const reduced = evaluateRiskTier(rest, TIERS).tier;
        return rank[reduced] <= rank[full];
      }),
    );
  });
});

describe('evaluateRiskTierForChanges — renames are rated by both sides', () => {
  it('moving a file out of a tier2 glob keeps tier2', () => {
    const r = evaluateRiskTierForChanges([{ path: 'docs/core.md', oldPath: 'src/domain/core.ts' }], TIERS);
    expect(r.tier).toBe('tier2');
    expect(r.files).toHaveLength(1);
    expect(r.files[0]?.file).toBe('docs/core.md');
    expect(r.files[0]?.matches.map((m) => m.pattern)).toEqual(['src/domain/**', 'src/**', 'docs/**']);
  });

  it('moving into a tier2 glob is tier2 too', () => {
    const r = evaluateRiskTierForChanges([{ path: 'src/domain/x.ts', oldPath: 'docs/x.md' }], TIERS);
    expect(r.tier).toBe('tier2');
  });

  it('without oldPath it equals evaluateRiskTier', () => {
    const paths = ['docs/a.md', 'src/x.ts', 'scripts/b.sh'];
    expect(riskResultKey(evaluateRiskTierForChanges(paths.map((path) => ({ path })), TIERS))).toBe(
      riskResultKey(evaluateRiskTier(paths, TIERS)),
    );
  });

  it('an unmatched rename of two unmatched paths stays at the default tier', () => {
    const r = evaluateRiskTierForChanges([{ path: 'a/x', oldPath: 'b/x' }], TIERS);
    expect(r.tier).toBe(UNMATCHED_DEFAULT_TIER);
  });

  it('PBT: a rename is never rated below either of its sides', () => {
    const p = fc.constantFrom('src/domain/a.ts', 'src/a.ts', 'docs/a.md', 'x/y', 'README.md', 'a.lock.json');
    fc.assert(
      fc.property(p, p, (path, oldPath) => {
        const rank = { tier0: 0, tier1: 1, tier2: 2 } as const;
        const both = rank[evaluateRiskTierForChanges([{ path, oldPath }], TIERS).tier];
        return (
          both >= rank[evaluateRiskTier([path], TIERS).tier] &&
          both >= rank[evaluateRiskTier([oldPath], TIERS).tier]
        );
      }),
    );
  });
});
