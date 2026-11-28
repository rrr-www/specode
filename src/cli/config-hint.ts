/**
 * The `--config` value to repeat in a suggested command, as the user would
 * type it: relative to the cwd, POSIX separators. Undefined for the default
 * `specode.yaml` in the cwd (the hint then needs no `--config`).
 */
import { relative, resolve } from 'node:path';

export function configHintArg(cwd: string, configPath: string | undefined): string | undefined {
  if (configPath === undefined) return undefined;
  const rel = relative(cwd, resolve(cwd, configPath)).split('\\').join('/');
  return rel === 'specode.yaml' ? undefined : rel;
}
