/**
 * Forge resolution for commands that may run outside a configured repo
 * (`resolve-threads`, `learn --open-issues`): `SPECODE_FORGE` wins, the
 * config's `forge` applies when present, and a missing config defaults to
 * `github`. Commands that only work against GitHub fail fast under
 * `forge: none` with FORGE_UNSUPPORTED.
 */

import { resolve } from 'node:path';
import { pathExists } from '../../adapters/fs.js';
import { loadConfig } from '../config-sources.js';
import { CONFIG_FILE, LEGACY_CONFIG_FILE } from '../pipeline-io.js';
import { forgeFromEnv, isForge, resolveForge } from '../../domain/forge.js';
import type { Forge } from '../../domain/forge.js';
import type { CliFailure } from '../errors.js';

type Env = Readonly<Record<string, string | undefined>>;

export async function commandForge(cwd: string, configPath: string | undefined, env: Env): Promise<Forge> {
  const envValue = forgeFromEnv(env);
  let configured: Forge = 'github';
  if (envValue === undefined || !isForge(envValue)) {
    const hasConfig =
      configPath !== undefined ||
      (await pathExists(resolve(cwd, CONFIG_FILE))) ||
      (await pathExists(resolve(cwd, LEGACY_CONFIG_FILE)));
    if (hasConfig) {
      try {
        configured = (await loadConfig(cwd, configPath)).forge;
      } catch {
        // A config that fails to load is reported by the command's own
        // config path with its coded error — the forge stays the default.
      }
    }
  }
  return resolveForge(configured, envValue).forge;
}

export function forgeUnsupported(command: string): CliFailure {
  return {
    code: 'FORGE_UNSUPPORTED',
    message: `${command} needs the GitHub API, but the resolved forge is "none"`,
    why: '`forge: none` (specode.yaml or SPECODE_FORGE) disables all forge publishing; this command has no remote-neutral mode.',
    fix: 'Run it against a GitHub repository (forge: github or unset SPECODE_FORGE), or perform the step with the forge’s own tooling.',
  };
}
