/**
 * Legacy `codespec` identifiers: the names a codespec-managed repository
 * still carries after upgrading to `specode`. They are read as fallbacks so
 * the upgrade loses no state — the spec lock, remediation memory, posted
 * cards and env settings keep working — but only the specode names are ever
 * written. Pure module.
 */

export const LEGACY_CONFIG_FILE = 'codespec.yaml';
export const LEGACY_LOCK_FILE = '.codespec.lock.json';
export const LEGACY_STATE_DIR = '.codespec';
export const CURRENT_STATE_DIR = '.specode';
export const LEGACY_VERIFY_STATUS_CONTEXT = 'codespec/verify';
export const LEGACY_ENV_PREFIX = 'CODESPEC_';
export const CURRENT_ENV_PREFIX = 'SPECODE_';

/** `env.SPECODE_<name>` when set, else the legacy `env.CODESPEC_<name>`. */
export function compatEnv(env: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
  return env[`${CURRENT_ENV_PREFIX}${name}`] ?? env[`${LEGACY_ENV_PREFIX}${name}`];
}

/**
 * The codespec-era twin of a `.specode/` state path (`pkg/.specode/audit.json`
 * → `pkg/.codespec/audit.json`); null when `rel` names no `.specode/` state
 * directory — `.specode.lock.json` is a file, not the state dir.
 */
export function legacyStatePath(rel: string): string | null {
  // Both separators: state paths built with node:path use `\` on Windows.
  const segs = rel.split(/[\\/]/);
  const i = segs.findIndex((s, idx) => s === CURRENT_STATE_DIR && idx < segs.length - 1);
  if (i < 0) return null;
  segs[i] = LEGACY_STATE_DIR;
  return segs.join('/');
}
