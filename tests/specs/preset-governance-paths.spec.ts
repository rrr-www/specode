/**
 * Preset governance paths are compared against diff paths, so every spelling
 * of the same file (`./`, `/./`, `//`) must normalize to the diff's spelling.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { presetGovernancePaths } from '../../src/domain/presets.js';
import { checkGovernanceChanges } from '../../src/domain/governance.js';
import { toPosixPath } from '../../src/domain/types.js';

describe('presetGovernancePaths: normalization', () => {
  it('folds "." segments and duplicate slashes', () => {
    expect(presetGovernancePaths(['presets/./team.yaml'])).toEqual(['presets/team.yaml']);
    expect(presetGovernancePaths(['presets//team.yaml'])).toEqual(['presets/team.yaml']);
    expect(presetGovernancePaths(['././presets/.//./team.yml'])).toEqual(['presets/team.yml']);
    expect(presetGovernancePaths(['presets\\.\\team.yaml'])).toEqual(['presets/team.yaml']);
  });

  it('makes a change to the preset file a governance violation', () => {
    for (const ref of ['presets/./team.yaml', 'presets//team.yaml', './presets/team.yaml']) {
      const extraPaths = presetGovernancePaths([ref]);
      expect(checkGovernanceChanges([toPosixPath('presets/team.yaml')], { extraPaths })).toHaveLength(1);
    }
  });

  it('keeps excluding builtins, absolute refs and refs that climb out with ".."', () => {
    expect(
      presetGovernancePaths(['node-service', '../evil.yaml', 'a/../../evil.yaml', '/abs.yaml', '//abs.yaml', 'C:\\x.yaml', 'constructor']),
    ).toEqual([]);
  });

  it('PBT: output has no empty or "." segment and ignores inserted "./" and "/"', () => {
    const seg = fc.string({ unit: fc.constantFrom('a', 'b', '-', '_'), minLength: 1, maxLength: 5 });
    const noise = fc.constantFrom('', './', '/', './/', '././');
    fc.assert(
      fc.property(fc.array(fc.tuple(seg, noise), { minLength: 1, maxLength: 4 }), (parts) => {
        const clean = `${parts.map(([s]) => s).join('/')}.yaml`;
        const noisy = `${parts.map(([s, n], i) => (i === 0 ? s : `${n}${s}`)).join('/')}.yaml`;
        const [out] = presetGovernancePaths([noisy]);
        return out === clean && presetGovernancePaths([clean])[0] === clean;
      }),
    );
  });
});
