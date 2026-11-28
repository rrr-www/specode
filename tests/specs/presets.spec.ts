import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../src/cli/pipeline.js';
import {
  BUILTIN_PRESETS,
  extractPresetRefs,
  isBuiltinPreset,
  presetGovernancePaths,
  isPresetPath,
  mergeConfigObjects,
  parseConfigWithPresets,
  parsePresetFile,
} from '../../src/domain/presets.js';
import { parseConfig } from '../../src/domain/config.js';

function parseP(yaml: string, presetTexts: Record<string, string> = {}) {
  return parseConfigWithPresets(yaml, presetTexts);
}

// ---------- builtin registry ----------

describe('BUILTIN_PRESETS', () => {
  it('ships the documented builtins', () => {
    expect(Object.keys(BUILTIN_PRESETS).sort()).toEqual(
      ['github-action', 'node-service', 'python-lib'].sort(),
    );
  });

  it('every builtin provides at least one specPath glob', () => {
    for (const [name, frag] of Object.entries(BUILTIN_PRESETS)) {
      expect(frag.specPaths?.length, name).toBeGreaterThan(0);
    }
  });

  it('isBuiltinPreset / isPresetPath classify names', () => {
    expect(isBuiltinPreset('node-service')).toBe(true);
    expect(isBuiltinPreset('nope')).toBe(false);
    expect(isPresetPath('./team/base.yaml')).toBe(true);
    expect(isPresetPath('base.yml')).toBe(true);
    expect(isPresetPath('node-service')).toBe(false);
  });
});

// ---------- mergeConfigObjects ----------

describe('mergeConfigObjects', () => {
  it('overlay scalars win, missing keys fall back to base', () => {
    expect(mergeConfigObjects({ a: 1, b: 2 }, { b: 3 })).toEqual({ a: 1, b: 3 });
  });

  it('arrays union with dedupe, base order first', () => {
    expect(mergeConfigObjects({ g: ['a', 'b'] }, { g: ['b', 'c'] })).toEqual({
      g: ['a', 'b', 'c'],
    });
  });

  it('objects merge recursively', () => {
    const merged = mergeConfigObjects(
      { r: { t2: ['x/**'], t1: ['s/**'] } },
      { r: { t1: ['t/**'], t0: ['d/**'] } },
    );
    expect(merged).toEqual({ r: { t2: ['x/**'], t1: ['s/**', 't/**'], t0: ['d/**'] } });
  });

  it('named objects in arrays are replaced by overlay on name match', () => {
    const base = { boundaries: [{ name: 'a', from: ['x/**'] }, { name: 'b', from: ['y/**'] }] };
    const overlay = { boundaries: [{ name: 'b', from: ['z/**'] }] };
    expect(mergeConfigObjects(base, overlay)).toEqual({
      boundaries: [{ name: 'a', from: ['x/**'] }, { name: 'b', from: ['z/**'] }],
    });
  });

  it('undefined overlay values do not clobber base', () => {
    expect(mergeConfigObjects({ a: [1] }, { a: undefined })).toEqual({ a: [1] });
  });

  it('never merges __proto__/constructor/prototype keys (prototype pollution guard)', () => {
    const hostile = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"x":1},"prototype":{"y":2},"b":2}',
    ) as Record<string, unknown>;
    const merged = mergeConfigObjects({ a: 1 }, hostile) as Record<string, unknown>;
    expect(merged['b']).toBe(2);
    expect(Object.keys(merged).sort()).toEqual(['a', 'b']);
    expect((merged as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
  });
});

// ---------- parsePresetFile ----------

describe('parsePresetFile', () => {
  it('accepts a valid fragment', () => {
    const f = parsePresetFile('specPaths: ["specs/**"]\nriskTiers:\n  tier2: ["src/**"]\n');
    expect(f).not.toBeNull();
    expect(f!.specPaths).toEqual(['specs/**']);
  });

  it('rejects unknown keys, bad YAML, and disallowed fields', () => {
    expect(parsePresetFile('bogus: 1\n')).toBeNull();
    expect(parsePresetFile('specPaths: [unclosed\n')).toBeNull();
    expect(parsePresetFile('version: 1\n')).toBeNull();
    expect(parsePresetFile('mode: enforce\n')).toBeNull();
    expect(parsePresetFile('presets: ["node-service"]\n')).toBeNull();
    expect(parsePresetFile('specPaths: []\n')).toBeNull();
  });
});

describe('extractPresetRefs', () => {
  it('returns [] for non-object, non-array, and malformed YAML', () => {
    expect(extractPresetRefs('- a\n- b\n')).toEqual([]);
    expect(extractPresetRefs('presets: 42\n')).toEqual([]);
    expect(extractPresetRefs('{{{')).toEqual([]);
  });
  it('filters non-string members out of the list', () => {
    expect(extractPresetRefs('presets: [1, "ok", null]\n')).toEqual(['ok']);
  });
});

// ---------- parseConfig with presets ----------

describe('parseConfigWithPresets', () => {
  it('a builtin preset alone satisfies specPaths', () => {
    const res = parseP('version: 1\npresets: ["node-service"]\n');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.specPaths.length).toBeGreaterThan(0);
    expect(res.value.presets).toEqual(['node-service']);
  });

  it('unions preset globs with user globs (preset first, user appended)', () => {
    const res = parseP(
      'version: 1\npresets: ["python-lib"]\nspecPaths: ["custom/**"]\n',
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.specPaths).toContain('custom/**');
    expect(res.value.specPaths).toContain('tests/**');
    // user glob comes after preset globs
    expect(res.value.specPaths.indexOf('custom/**')).toBeGreaterThan(0);
  });

  it('array settings union with preset fragments; scalars user-wins', () => {
    const res = parseP(
      'version: 1\nmode: enforce\npresets: ["python-lib"]\nescapeHatches:\n  languages: ["typescript"]\n',
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.escapeHatches.languages).toEqual(['python', 'typescript']);
    expect(res.value.mode).toBe('enforce');
  });

  it('a user `languages: auto` overrides a preset language list', () => {
    const res = parseP(
      'version: 1\npresets: ["python-lib"]\nescapeHatches:\n  languages: auto\n',
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.escapeHatches.languages).toBe('auto');
  });

  it('still rejects missing specPaths when no preset provides them', () => {
    expect(parseConfig('version: 1\n').ok).toBe(false);
    expect(parseConfig('version: 1\nspecPaths: []\n').ok).toBe(false);
    expect(parseP('version: 1\npresets: ["github-action"]\nspecPaths: []\n').ok).toBe(true);
  });

  it('unknown preset names produce CONFIG_ERROR', () => {
    const res = parseP('version: 1\npresets: ["does-not-exist"]\n');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('CONFIG_ERROR');
    expect(res.error.message).toContain('does-not-exist');
  });

  it('file presets resolve from presetTexts and merge', () => {
    const res = parseP('version: 1\npresets: ["./team.yaml"]\n', {
      './team.yaml': 'specPaths: ["team/specs/**"]\nriskTiers:\n  tier2: ["team/**"]\n',
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.specPaths).toEqual(['team/specs/**']);
    expect(res.value.riskTiers.tier2).toEqual(['team/**']);
  });

  it('invalid file preset produces CONFIG_ERROR', () => {
    const res = parseP('version: 1\npresets: ["./bad.yaml"]\n', { './bad.yaml': 'bogus: 1\n' });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('CONFIG_ERROR');
  });

  it('missing file preset text produces CONFIG_ERROR', () => {
    const res = parseP('version: 1\npresets: ["./gone.yaml"]\n', {});
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.message).toContain('./gone.yaml');
  });

  it('non-array presets value falls through to schema error', () => {
    const res = parseP('version: 1\nspecPaths: ["x/**"]\npresets: 5\n');
    expect(res.ok).toBe(false);
  });

  it('a __proto__ block in specode.yaml cannot inject invisible config keys', () => {
    const res = parseP('version: 1\npresets: ["node-service"]\n__proto__:\n  mode: enforce\n  specPaths: ["zzz/**"]\n');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Defaults/preset values win — the poisoned keys never surface.
    expect(res.value.mode).toBe('observe');
    expect(res.value.specPaths).not.toContain('zzz/**');
  });

  it('a bare __proto__ key without presets is rejected by the strict schema', () => {
    const res = parseConfig('version: 1\nspecPaths: ["x/**"]\n__proto__:\n  mode: enforce\n');
    expect(res.ok).toBe(false);
  });

  it('PBT: merging is deterministic and idempotent for identical overlays', () => {
    const obj = fc.dictionary(
      fc.string({ minLength: 1, maxLength: 6 }),
      fc.array(fc.string({ maxLength: 8 }), { maxLength: 5 }),
      { maxKeys: 5 },
    );
    fc.assert(
      fc.property(obj, (o) => {
        const once = mergeConfigObjects(o, o);
        const twice = mergeConfigObjects(once, o);
        return JSON.stringify(once) === JSON.stringify(twice);
      }),
    );
  });
});

// ---------- loadConfig: file preset resolution ----------

describe('loadConfig preset path resolution', () => {
  it('resolves file presets relative to the config file directory, not cwd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-preset-'));
    try {
      mkdirSync(join(dir, 'cfg'), { recursive: true });
      writeFileSync(join(dir, 'cfg', 'team.yaml'), 'specPaths: ["tests/**"]\n');
      writeFileSync(
        join(dir, 'cfg', 'specode.yaml'),
        'version: 1\npresets: ["./team.yaml"]\n',
      );
      const res = await loadConfig(dir, join('cfg', 'specode.yaml'));
      expect(res.specPaths).toContain('tests/**');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects preset refs that escape the config directory', async () => {
    for (const ref of ['../secret.yaml', '..\\secret.yaml', '/abs/x.yaml', 'a/../../x.yml']) {
      const dir = mkdtempSync(join(tmpdir(), 'specode-preset-'));
      try {
        writeFileSync(
          join(dir, 'specode.yaml'),
          `version: 1\npresets: ["${ref.replace(/\\/g, '\\\\')}"]\n`,
        );
        await expect(loadConfig(dir), ref).rejects.toThrow(/preset/i);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe('builtin lookup uses own properties only', () => {
  const PROTO = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];

  it('isBuiltinPreset rejects Object.prototype member names', () => {
    for (const n of PROTO) expect(isBuiltinPreset(n), n).toBe(false);
  });

  it('parseConfigWithPresets reports prototype names as unknown presets', () => {
    for (const n of PROTO) {
      const r = parseP(`version: 1\npresets: ["${n}"]\n`);
      expect(r.ok, n).toBe(false);
      if (!r.ok) expect(r.error.message).toContain('Unknown preset');
    }
  });

  it('a preset text keyed by a prototype name is still only used when supplied', () => {
    const r = parseP('version: 1\npresets: ["constructor"]\n', {});
    expect(r.ok).toBe(false);
  });
});

describe('presetGovernancePaths', () => {
  it('lists local preset files normalized relative to the config directory', () => {
    expect(
      presetGovernancePaths(['node-service', './team.yaml', 'presets/x.yml', '../evil.yaml', '/abs.yaml', 'constructor']),
    ).toEqual(['team.yaml', 'presets/x.yml']);
  });
});
