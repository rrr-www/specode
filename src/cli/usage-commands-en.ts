/**
 * Per-command help topics in English (`specode help <command>`,
 * `specode <command> --help`). Command and option names stay as typed.
 */

import { USAGE_CORE_EN } from './usage-commands-en-core.js';
import { USAGE_DEEP_EN } from './usage-commands-en-deep.js';

export const COMMAND_USAGE_EN: Record<string, string> = {
  ...USAGE_CORE_EN,
  ...USAGE_DEEP_EN,
};
