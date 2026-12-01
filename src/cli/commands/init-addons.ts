/**
 * Optional agent integrations installed by `specode init`. Kept separate
 * from the config generator: on an already-initialized project the addon-only
 * form (`init --with-hooks` / `--with-instructions`, without --force) updates
 * just these files and never rewrites specode.yaml or the lock.
 */

import { addStopHook } from './init-hooks.js';
import { installAgentInstructions } from './init-instructions.js';
import type { InitWarning } from '../hook-text.js';

type InitOptions = Record<string, string | boolean | undefined>;

/** True when the invocation asks only for agent integrations, not generated project files. */
export function addonOnlyInit(options: InitOptions): boolean {
  const wantsAddon = options['with-hooks'] === true || options['with-instructions'] === true;
  const generatesProjectFiles =
    options['greenfield'] === true ||
    options['brownfield'] === true ||
    options['with-ci'] === true ||
    options['with-skills'] === true ||
    options['factory'] === true ||
    options['with-remediation'] === true ||
    options['example'] === true;
  return wantsAddon && !generatesProjectFiles;
}

/** Install the requested agent integrations, recording written/skipped paths. */
export async function installInitAddons(
  cwd: string,
  options: InitOptions,
  written: string[],
  skipped: string[],
): Promise<InitWarning[]> {
  const warnings: InitWarning[] = options['with-hooks'] === true ? await addStopHook(cwd, written, skipped) : [];
  if (options['with-instructions'] === true) {
    const inst = await installAgentInstructions(cwd);
    written.push(...inst.written);
    skipped.push(...inst.skipped);
    warnings.push(...inst.warnings);
  }
  return warnings;
}
