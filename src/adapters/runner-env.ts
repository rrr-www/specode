/**
 * Secret filtering for the command runner's child environment. The command
 * is usually PR-controlled code (a test suite), so it must not inherit
 * specode's secrets or any variable named like one unless SPECODE_PASS_ENV
 * (or its legacy name) allows it. Re-exported from runner.ts.
 */

/**
 * Tokens / API keys specode reads — the codespec-era names stay secret too:
 * a key left in the environment from before the upgrade never leaks into a
 * test command unless SPECODE_PASS_ENV (or its legacy name) allows it.
 */
export const SECRET_ENV_NAMES: ReadonlySet<string> = new Set([
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'ACTIONS_RUNTIME_TOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  'SPECODE_LLM_API_KEY',
  'CODESPEC_LLM_API_KEY',
  'SPECODE_PUSH_TOKEN',
  'CODESPEC_PUSH_TOKEN',
]);

/**
 * Name parts that mark any other variable as a secret (`NPM_TOKEN`,
 * `AWS_SECRET_ACCESS_KEY`, `DB_PASSWORD`, `NPM_CONFIG__AUTH`, …). Names are
 * split on `_`; `PWD` and `SPECODE_PASS_ENV` contain no such part.
 */
const SECRET_NAME_PARTS: ReadonlySet<string> = new Set([
  'TOKEN', 'TOKENS', 'SECRET', 'SECRETS', 'KEY', 'KEYS', 'APIKEY', 'PASSWORD', 'PASSWORDS',
  'PASSWD', 'PASSPHRASE', 'CREDENTIAL', 'CREDENTIALS', 'AUTH', 'PAT',
]);

/** Suffixes caught without an underscore (`GITHUBTOKEN`, `MYAPIKEY`); bare `KEY` would hit `MONKEY`. */
const SECRET_NAME_SUFFIXES: readonly string[] = ['TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'APIKEY', 'ACCESSKEY', 'PRIVATEKEY'];

/**
 * Env-injected git config (how `actions/checkout` hands credentials to a
 * job): `GIT_CONFIG_KEY_<n>` holds a config NAME that can embed a credentialed
 * URL (`url.https://token@host/.insteadOf`), `GIT_CONFIG_VALUE_<n>` can carry
 * e.g. the base64 `http.*.extraheader` token, and `GIT_CONFIG_PARAMETERS`
 * packs name/value pairs into one variable. The whole family is withheld as
 * one unit — a `GIT_CONFIG_COUNT` orphaned from its keys makes git die on
 * `missing config key` anyway. Path/flag names (`GIT_CONFIG_NOSYSTEM`,
 * `GIT_CONFIG_GLOBAL`, …) are not part of this channel and stay plain.
 */
const GIT_CONFIG_ENV_NAME = /^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/;

/** Whether a variable is withheld from child commands by default (case-insensitive). */
export function isSecretEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  if (SECRET_ENV_NAMES.has(upper)) return true;
  if (GIT_CONFIG_ENV_NAME.test(upper)) return true;
  if (upper.split('_').some((part) => SECRET_NAME_PARTS.has(part))) return true;
  return SECRET_NAME_SUFFIXES.some((suffix) => upper.endsWith(suffix));
}

/** Parse SPECODE_PASS_ENV: comma-separated variable names (trimmed, upper-cased, blanks ignored). */
export function parsePassEnv(raw: string | undefined): ReadonlySet<string> {
  return new Set((raw ?? '').split(',').map((n) => n.trim().toUpperCase()).filter((n) => n !== ''));
}

/**
 * Environment for a child command (pure): `env` minus every secret
 * (`isSecretEnvName`) that `env.SPECODE_PASS_ENV` does not allow. Names
 * compare case-insensitively (Windows); other variables are returned untouched.
 */
export function childEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const allowed = parsePassEnv(env['SPECODE_PASS_ENV'] ?? env['CODESPEC_PASS_ENV']);
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !isSecretEnvName(name) || allowed.has(name.toUpperCase())),
  );
}
