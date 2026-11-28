/**
 * Output language for a CLI run: SPECODE_LANG, then `language` in
 * specode.yaml (`--config`, relative to `--cwd`), then the OS locale.
 * Detected once per run (index.ts) and handed to the commands.
 *
 * The config is read with the loader's guards (`readRegularFile`): a FIFO,
 * device, directory or symlink leaving the specode root is never opened.
 * Anything but a readable regular file decides nothing about language; the
 * command itself reports a missing or broken config.
 */

import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import { readRegularFile } from '../adapters/fs.js';
import { LEGACY_CONFIG_FILE } from '../domain/legacy.js';
import { parseLocaleTag, resolveLocale } from '../domain/locale.js';
import type { Locale } from '../domain/locale.js';

export interface LocaleSource {
  readonly cwd: string;
  readonly configPath?: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** The `language` of specode.yaml when it is a supported value; undefined otherwise. */
async function configuredLanguage(cwd: string, configPath: string | undefined): Promise<Locale | undefined> {
  const path = resolve(cwd, configPath ?? 'specode.yaml');
  let read = await readRegularFile(path, dirname(path));
  if (configPath === undefined && read.kind === 'missing') {
    // Same fallback as the config loader: a codespec-era repo keeps its language.
    const legacy = resolve(cwd, LEGACY_CONFIG_FILE);
    read = await readRegularFile(legacy, dirname(legacy));
  }
  if (read.kind !== 'file') return undefined;
  try {
    const doc: unknown = parse(read.content);
    if (typeof doc !== 'object' || doc === null || !('language' in doc)) return undefined;
    return doc.language === 'en' || doc.language === 'ja' ? doc.language : undefined;
  } catch {
    return undefined;
  }
}

export async function detectLocale(src: LocaleSource): Promise<Locale> {
  // SPECODE_LANG wins over the file, so a supported value skips the read.
  const override = parseLocaleTag(src.env['SPECODE_LANG'] ?? src.env['CODESPEC_LANG']);
  if (override !== null) return override;
  return resolveLocale(src.env, await configuredLanguage(src.cwd, src.configPath));
}
