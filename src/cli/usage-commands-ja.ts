/**
 * Per-command help topics in the output language
 * (`specode help <command>`, `specode <command> --help`). Command and option
 * names stay as typed. Falls back to the global usage for an unknown name.
 */

import { USAGE } from './args.js';
import { COMMAND_USAGE_EN } from './usage-commands-en.js';
import { USAGE_CORE_JA } from './usage-commands-ja-core.js';
import { USAGE_DEEP_JA } from './usage-commands-ja-deep.js';
import { USAGE_JA } from './usage-ja.js';
import type { Locale } from '../domain/locale.js';

export function commandUsageText(command: string, locale: Locale): string {
  if (locale === 'ja') return COMMAND_USAGE_JA[command] ?? USAGE_JA;
  return COMMAND_USAGE_EN[command] ?? USAGE;
}

const COMMAND_USAGE_JA: Record<string, string> = {
  ...USAGE_CORE_JA,
  ...USAGE_DEEP_JA,
};
