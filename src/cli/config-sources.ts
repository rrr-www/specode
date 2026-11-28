/**
 * Config + preset loading. The specode root is the config file's directory;
 * every config / preset file — and every in-root link and target a symlinked
 * one resolves through — is a governance path (a change to it changes the rules).
 */

import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseConfig } from '../domain/config.js';
import type { SpecodeConfig } from '../domain/config.js';
import {
  extractPresetRefs,
  isBuiltinPreset,
  isPresetPath,
  isSafePresetPath,
  parseConfigWithPresets,
  presetGovernancePaths,
} from '../domain/presets.js';
import { toPosixPath } from '../domain/types.js';
import { readRegularFile, symlinkHops } from '../adapters/fs.js';
import { CONFIG_FILE, LEGACY_CONFIG_FILE, PipelineError, readRepoFile } from './pipeline-io.js';

export interface ConfigSources {
  readonly config: SpecodeConfig;
  /** Specode root: the config file's directory (lock, specs, governance). */
  readonly root: string;
  /** Root-relative files that configure the harness beyond the defaults. */
  readonly governancePaths: readonly string[];
}

/** `path` as the user sees it: cwd-relative POSIX when inside cwd, else absolute. */
function displayPath(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  return toPosixPath(rel === '' || rel.startsWith('..') || isAbsolute(rel) ? path : rel);
}

/**
 * Every in-root hop between a config / preset path and the file it finally
 * reads — each link of a symlink chain (leaf, intermediate, or a parent
 * directory link) and the final target: re-pointing or editing any of them
 * changes the rules as much as editing the configured path, so all are
 * governance too.
 */
async function symlinkTargets(root: string, files: readonly string[]): Promise<string[]> {
  const hops = await Promise.all(files.map((f) => symlinkHops(join(root, f), root)));
  return hops.flat();
}

export async function loadConfigSources(cwd: string, configPath?: string): Promise<ConfigSources> {
  let path = resolve(cwd, configPath ?? CONFIG_FILE);
  let read = await readRegularFile(path, dirname(path));
  if (configPath === undefined && read.kind === 'missing') {
    // A codespec-managed repo keeps working through the upgrade: when only
    // codespec.yaml exists it is read (and stays governance-protected).
    const legacy = resolve(cwd, LEGACY_CONFIG_FILE);
    const legacyRead = await readRegularFile(legacy, dirname(legacy));
    if (legacyRead.kind !== 'missing') {
      path = legacy;
      read = legacyRead;
    }
  }
  const root = dirname(path);
  const shown = displayPath(cwd, path);
  if (read.kind === 'missing') {
    throw new PipelineError(`specode.yaml not found at ${path} (codespec.yaml is also accepted) — run \`specode init\` first.`, [], undefined, shown);
  }
  if (read.kind !== 'file') {
    const why = read.kind === 'unreadable' ? `is not readable (${read.reason})` : 'is not a regular file';
    throw new PipelineError(`${path} ${why}`, [
      { path: shown, message: `The config file ${why}.`, fix: `Replace ${shown} with a readable regular file.` },
    ], 'CONFIG_UNREADABLE');
  }
  const raw = read.content;
  const refs = extractPresetRefs(raw);
  const presetPaths = presetGovernancePaths(refs);
  const linked = await symlinkTargets(root, [basename(path), ...presetPaths]);
  const governancePaths = [...new Set([basename(path), ...presetPaths, ...linked])];
  if (refs.length === 0) {
    const res = parseConfig(raw);
    if (!res.ok) throw new PipelineError(res.error.message, res.error.issues, undefined, shown);
    return { config: res.value, root, governancePaths };
  }
  const presetTexts: Record<string, string> = {};
  for (const ref of refs) {
    if (isBuiltinPreset(ref) || !isPresetPath(ref)) continue;
    if (!isSafePresetPath(ref)) {
      throw new PipelineError(`unsafe preset path: ${ref} — presets must stay inside the config directory`, [
        {
          path: 'presets',
          message: `Preset path "${ref}" escapes the config directory (no '..' or absolute paths allowed)`,
          fix: 'Move the preset file next to specode.yaml, or reference a builtin preset by name.',
        },
      ], undefined, shown);
    }
    const text = await readRepoFile(root, ref);
    if (text === null) {
      throw new PipelineError(`preset file not found: ${ref}`, [
        {
          path: 'presets',
          message: `Preset file "${ref}" does not exist`,
          fix: 'Create the preset file, or fix the path in specode.yaml `presets`.',
        },
      ], undefined, shown);
    }
    presetTexts[ref] = text;
  }
  const res = parseConfigWithPresets(raw, presetTexts);
  if (!res.ok) throw new PipelineError(res.error.message, res.error.issues, undefined, shown);
  return { config: res.value, root, governancePaths };
}

export async function loadConfig(cwd: string, configPath?: string): Promise<SpecodeConfig> {
  return (await loadConfigSources(cwd, configPath)).config;
}
