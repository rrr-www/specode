/**
 * Preset & plugin API: named config fragments merged under user config.
 * Builtins cover common stacks; file presets (`./team.yaml`) let orgs ship
 * their own — validated by the same strict schema. Merge rules: arrays
 * union (base first, deduped), objects merge recursively, scalars overlay
 * wins. Pure module.
 *
 * The builtin table + path safety live in preset-refs.ts and the merge
 * machinery in preset-merge.ts — re-exported here so `presets.js` keeps its
 * public surface.
 */

import { z } from 'zod/v3';
import { parseDocument } from 'yaml';
import { boundaryRuleSchema, riskTiersSchema, languageSchema, escapeHatchRuleSchema, slopRuleSchema, parseYamlObject, validateConfigObject } from './config.js';
import type { SpecodeConfig, ConfigError } from './config.js';
import { err, ok } from './types.js';
import type { Result } from './types.js';
import { BUILTIN_PRESETS, builtinPreset } from './preset-refs.js';
import { isPlainObject, mergeWithPresets } from './preset-merge.js';

export { BUILTIN_PRESETS, builtinPreset, isBuiltinPreset, isPresetPath, isSafePresetPath, presetGovernancePaths } from './preset-refs.js';
export { mergeConfigObjects, mergeWithPresets } from './preset-merge.js';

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
    slop: z
      .object({
        languages: z.union([z.literal('auto'), z.array(languageSchema).min(1)]).optional(),
        rules: z.array(slopRuleSchema).max(8).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type PresetFragment = z.infer<typeof presetFragmentSchema>;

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
        'A preset file may only set specPaths, riskTiers, boundaries, escapeHatches, and slop.',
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
