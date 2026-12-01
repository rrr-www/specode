/**
 * Preset references: the builtin preset table and the path-safety rules for
 * file presets (`./team.yaml`). File presets stay inside the config file's
 * directory tree and count as governance paths — they can switch off
 * escape-hatch rules. Pure module.
 */

import { toPosixPath } from './types.js';
import type { PresetFragment } from './presets.js';

export const BUILTIN_PRESETS: Record<string, PresetFragment> = {
  'node-service': {
    specPaths: ['tests/**', '**/*.spec.ts', '**/*.test.ts'],
    riskTiers: {
      tier2: ['src/domain/**', 'src/core/**', '**/schemas/**', '**/migrations/**', '**/auth/**', '.github/**'],
      tier1: ['src/**', 'app/**', 'lib/**', 'tests/**'],
      tier0: ['docs/**', '*.md'],
    },
    escapeHatches: { languages: ['typescript'] },
  },
  'python-lib': {
    specPaths: ['tests/**', '**/test_*.py', '**/*_test.py'],
    riskTiers: {
      tier2: ['src/**', '**/models/**', '**/migrations/**'],
      tier1: ['**/*.py'],
      tier0: ['docs/**', '*.md'],
    },
    escapeHatches: { languages: ['python'] },
  },
  'github-action': {
    specPaths: ['tests/**'],
    riskTiers: {
      tier2: ['.github/workflows/**', 'action.yml', 'action.yaml'],
      tier1: ['src/**'],
      tier0: ['docs/**', '*.md'],
    },
  },
};

/** Own-property lookup: `constructor`, `__proto__` etc. are not presets. */
export function isBuiltinPreset(name: string): boolean {
  return Object.hasOwn(BUILTIN_PRESETS, name);
}

export function builtinPreset(name: string): PresetFragment | undefined {
  return isBuiltinPreset(name) ? BUILTIN_PRESETS[name] : undefined;
}

/** File presets are referenced by a .yaml/.yml path; other names are builtins. */
export function isPresetPath(name: string): boolean {
  return name.endsWith('.yaml') || name.endsWith('.yml');
}

/** File preset refs must stay inside the config file's directory tree. */
export function isSafePresetPath(name: string): boolean {
  if (!isPresetPath(name)) return false;
  if (name.startsWith('/') || /^[A-Za-z]:[\\/]/.test(name) || name.startsWith('\\\\')) return false;
  return !name.split(/[\\/]/).includes('..');
}

/** Fold `.` segments and repeated slashes so a ref compares equal to the diff's spelling of the path. */
function canonicalRef(ref: string): string {
  return (toPosixPath(ref) as string)
    .split('/')
    .filter((seg) => seg !== '' && seg !== '.')
    .join('/');
}

/**
 * Local preset files are part of the harness contract (they can switch off
 * escape-hatch rules), so their paths — relative to the config directory —
 * are governance paths. Builtins and unsafe refs are excluded.
 */
export function presetGovernancePaths(refs: readonly string[]): string[] {
  return refs.filter((r) => !isBuiltinPreset(r) && isSafePresetPath(r)).map(canonicalRef);
}
