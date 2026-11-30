/**
 * `forge` — which code forge `specode ci` publishes to.
 *
 * `github` (default) keeps every existing behaviour; `none` runs the same
 * pipeline but publishes nothing: the Decision Card goes to stdout so any
 * CI system (GitLab, Bitbucket, Jenkins, …) can gate on the exit code.
 *
 * Pure module. `SPECODE_FORGE` overrides the config (the legacy
 * `CODESPEC_FORGE` alias still applies); an unknown env value warns and
 * falls back to the configured forge.
 */

export const FORGES = ['github', 'none'] as const;
export type Forge = (typeof FORGES)[number];

export interface ForgeWarning {
  readonly code: 'FORGE_ENV_INVALID';
  readonly message: string;
  readonly why: string;
  readonly fix: string;
}

export function isForge(v: string): v is Forge {
  return (FORGES as readonly string[]).includes(v);
}

/** The raw SPECODE_FORGE / CODESPEC_FORGE env value (new name wins). */
export function forgeFromEnv(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const v = env['SPECODE_FORGE'] ?? env['CODESPEC_FORGE'];
  return v !== undefined && v.trim() !== '' ? v.trim() : undefined;
}

/** The effective forge: the env value when valid, else the configured one. */
export function resolveForge(configured: Forge, envValue: string | undefined): { forge: Forge; warning?: ForgeWarning } {
  if (envValue === undefined) return { forge: configured };
  if (isForge(envValue)) return { forge: envValue };
  return {
    forge: configured,
    warning: {
      code: 'FORGE_ENV_INVALID',
      message: `SPECODE_FORGE="${envValue}" is not a known forge — using the configured forge "${configured}"`,
      why: `forge must be one of: ${FORGES.join(', ')}. An unrecognised value cannot select a publishing target.`,
      fix: `Set SPECODE_FORGE to one of ${FORGES.join(', ')}, or unset it to use the \`forge\` field in specode.yaml.`,
    },
  };
}
