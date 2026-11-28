/**
 * Preset & plugin API: named config fragments merged under user config.
 * Builtins cover common stacks; file presets (`./team.yaml`) let orgs ship
 * their own — validated by the same strict schema. Merge rules: arrays
 * union (base first, deduped), objects merge recursively, scalars overlay
 * wins. Pure module.
 */

import { z } from 'zod/v3';
import { parseDocument } from 'yaml';
import { boundaryRuleSchema, riskTiersSchema, languageSchema, escapeHatchRuleSchema, parseYamlObject, validateConfigObject } from './config.js';
import type { SpecodeConfig, ConfigError } from './config.js';
import { err, ok, toPosixPath } from './types.js';
import type { Result } from './types.js';

export const presetFragmentSchema = z
  .object({
    specPaths: z.array(z.string().min(1)).min(1).optional(),
    riskTiers: riskTiersSchema.partial().optional(),
    boundaries: z.array(boundaryRuleSchema).optional(),
    escapeHatches: z
      .object({
        languages: z.union([z.literal('auto'), z.array(languageSchema).min(1)]).optional(),
        rules: z.array(escapeHatchRuleSchema).min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type PresetFragment = z.infer<typeof presetFragmentSchema>;

export const BUILTIN_PRESETS: Record<string, PresetFragment> = {
  'node-service': {
    specPaths: ['tests/**', '**/*.spec.ts', '**/*.test.ts'],
    riskTiers: {
      tier2: ['src/domain/**', 'src/core/**', '**/schemas/**', '**/migrations/**', '**/auth/**'],
      tier1: ['src/**', 'app/**', 'lib/**', 'tests/**'],
      tier0: ['docs/**', '*.md', '.github/**'],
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

function builtinPreset(name: string): PresetFragment | undefined {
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

/** Parse + validate a preset YAML file; null on any malformed input. */
export function parsePresetFile(text: string): PresetFragment | null {
  try {
    const doc = parseDocument(text, { uniqueKeys: true, strict: true, logLevel: 'silent' });
    if (doc.errors.length > 0) return null;
    const res = presetFragmentSchema.safeParse(doc.toJS());
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNamedObject(v: unknown): v is { name: string } {
  return isPlainObject(v) && typeof v['name'] === 'string';
}

function mergeArrays(base: readonly unknown[], overlay: readonly unknown[]): unknown[] {
  const out: unknown[] = [...base];
  for (const item of overlay) {
    if (isNamedObject(item)) {
      const idx = out.findIndex((o) => isNamedObject(o) && o.name === item.name);
      if (idx >= 0) {
        out[idx] = item;
        continue;
      }
    }
    if (!out.some((o) => JSON.stringify(o) === JSON.stringify(item))) out.push(item);
  }
  return out;
}

/** Keys that must never be copied from untrusted config/preset objects. */
const BLOCKED_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Deep-merge two config fragments: arrays union (deduped, base order first;
 * same-`name` objects replaced by overlay), objects merge recursively,
 * scalars and undefined-in-overlay fall back correctly. Prototype-polluting
 * keys are dropped on every level.
 */
export function mergeConfigObjects(base: unknown, overlay: unknown): unknown {
  if (isPlainObject(base) && isPlainObject(overlay)) {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(overlay)) {
      if (BLOCKED_MERGE_KEYS.has(k)) continue;
      out[k] = k in out ? mergeConfigObjects(out[k], v) : v;
    }
    return out;
  }
  if (Array.isArray(base) && Array.isArray(overlay)) return mergeArrays(base, overlay);
  return overlay === undefined ? base : overlay;
}

/** Fold preset fragments under the user object (user wins). */
export function mergeWithPresets(userObj: unknown, fragments: readonly unknown[]): unknown {
  let merged: unknown = {};
  for (const f of fragments) merged = mergeConfigObjects(merged, f);
  return mergeConfigObjects(merged, userObj);
}

/** Read the `presets` name list out of raw YAML text; [] when absent/invalid. */
export function extractPresetRefs(rawYaml: string): string[] {
  try {
    const doc = parseDocument(rawYaml, { uniqueKeys: true, strict: true, logLevel: 'silent' });
    if (doc.errors.length > 0) return [];
    const obj: unknown = doc.toJS();
    if (!isPlainObject(obj)) return [];
    const p = obj['presets'];
    if (!Array.isArray(p)) return [];
    return p.filter((x): x is string => typeof x === 'string' && x.length > 0);
  } catch {
    return [];
  }
}

function presetError(name: string, message: string, fix: string): ConfigError {
  return {
    code: 'CONFIG_ERROR',
    message,
    issues: [{ path: 'presets', message: `${name}: ${message}`, fix }],
  };
}

/**
 * Resolve one preset reference to a validated fragment. Builtin names come
 * from `BUILTIN_PRESETS`; other references are looked up in `presetTexts`
 * (file contents supplied by the caller — presets does no I/O).
 */
export function resolvePreset(
  name: string,
  presetTexts: Record<string, string>,
): Result<PresetFragment, ConfigError> {
  const builtin = builtinPreset(name);
  if (builtin !== undefined) return ok(builtin);
  const text = Object.hasOwn(presetTexts, name) ? presetTexts[name] : undefined;
  if (text === undefined) {
    return err(
      presetError(
        name,
        `Unknown preset "${name}"`,
        `Use a builtin (${Object.keys(BUILTIN_PRESETS).join(', ')}) or a path to a preset .yaml file.`,
      ),
    );
  }
  const frag = parsePresetFile(text);
  if (frag === null) {
    return err(
      presetError(
        name,
        `Preset file "${name}" failed validation`,
        'A preset file may only set specPaths, riskTiers, boundaries, and escapeHatches.',
      ),
    );
  }
  return ok(frag);
}

/**
 * specode.yaml parse with preset expansion: resolve every name in
 * `presets`, merge fragments under the user object (user wins), then
 * validate. `presetTexts` holds the contents of file presets, keyed by the
 * exact reference string.
 */
export function parseConfigWithPresets(
  rawYaml: string,
  presetTexts: Record<string, string>,
): Result<SpecodeConfig, ConfigError> {
  const obj = parseYamlObject(rawYaml);
  if (!obj.ok) return obj;
  const raw = obj.value;
  const names =
    isPlainObject(raw) && Array.isArray(raw['presets'])
      ? raw['presets'].filter((x): x is string => typeof x === 'string')
      : [];
  const fragments: PresetFragment[] = [];
  for (const name of names) {
    const frag = resolvePreset(name, presetTexts);
    if (!frag.ok) return frag;
    fragments.push(frag.value);
  }
  return validateConfigObject(mergeWithPresets(raw, fragments));
}
