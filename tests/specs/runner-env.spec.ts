/**
 * Test commands run PR-controlled code, so they must not inherit the secrets
 * specode itself uses, nor any other variable named like a secret
 * (NPM_TOKEN, AWS_SECRET_ACCESS_KEY, …), nor the env-injected git config
 * family (`GIT_CONFIG_COUNT` / `GIT_CONFIG_PARAMETERS` / `GIT_CONFIG_KEY_<n>`
 * / `GIT_CONFIG_VALUE_<n>`) whose names and values can carry credentials.
 * `childEnv` decides what a child sees: secret variables are withheld unless
 * named in SPECODE_PASS_ENV; everything else passes through untouched.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { childEnv, isSecretEnvName, parsePassEnv, runCommand, SECRET_ENV_NAMES } from '../../src/adapters/runner.js';

const dir = mkdtempSync(join(tmpdir(), 'specode-runner-env-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SECRETS = [...SECRET_ENV_NAMES];
/** Secrets of other tools, caught by name pattern rather than by the fixed list. */
const PATTERN_SECRETS = [
  'NPM_TOKEN',
  'NODE_AUTH_TOKEN',
  'NPM_CONFIG__AUTH',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_SESSION_TOKEN',
  'AZURE_CLIENT_SECRET',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'OPENAI_API_KEY',
  'STRIPE_SECRET',
  'SSH_PRIVATE_KEY',
  'DB_PASSWORD',
  'PGPASSWORD',
  'MYSQL_PASSWD',
  'GPG_PASSPHRASE',
  'GH_PAT',
  'SECRET',
  'TOKEN',
  'GITHUBTOKEN',
  'MYAPIKEY',
];
const PLAIN = ['PATH', 'HOME', 'PWD', 'OLDPWD', 'CI', 'NODE_ENV', 'NODE_OPTIONS', 'GITHUB_REPOSITORY', 'MONKEY', 'KEYBOARD', 'TOKENIZER_MODE', 'SPECODE_PASS_ENV', 'CODESPEC_PASS_ENV', 'SPECODE_LLM_MODEL', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_VALUE_X', 'GIT_CONFIG_COUNT_1'];

/**
 * The documented rule, restated inside the spec so a misclassification in
 * production code fails here instead of being mirrored: a `_`-separated part
 * in SECRET_PARTS or a trailing SECRET_SUFFIXES marks a name as secret — and
 * so does the whole env-injected git config family: a KEY_<n> NAME can embed
 * a credentialed URL (`url.<token>@host.insteadOf`), a VALUE_<n> can carry
 * e.g. the base64 `http.*.extraheader` token, and COUNT / PARAMETERS belong
 * to the same channel. Only the exact names git reads are secret;
 * GIT_CONFIG_NOSYSTEM / GIT_CONFIG_GLOBAL paths stay plain.
 */
const SECRET_PARTS: ReadonlySet<string> = new Set([
  'TOKEN', 'TOKENS', 'SECRET', 'SECRETS', 'KEY', 'KEYS', 'APIKEY', 'PASSWORD', 'PASSWORDS',
  'PASSWD', 'PASSPHRASE', 'CREDENTIAL', 'CREDENTIALS', 'AUTH', 'PAT',
]);
const SECRET_SUFFIXES: readonly string[] = ['TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'APIKEY', 'ACCESSKEY', 'PRIVATEKEY'];
const GIT_CONFIG_ENV = /^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/;
const specSecretName = (name: string): boolean => {
  const upper = name.toUpperCase();
  if (GIT_CONFIG_ENV.test(upper)) return true;
  return SECRETS.includes(upper) || upper.split('_').some((part) => SECRET_PARTS.has(part)) || SECRET_SUFFIXES.some((suffix) => upper.endsWith(suffix));
};

/** Words with no secret meaning: no SECRET_PARTS member, no SECRET_SUFFIXES ending — so joined names stay plain, and inserting one secret word makes them secret. */
const NEUTRAL_WORDS = ['APP', 'CI', 'COLOR', 'DATA', 'DIR', 'ENV', 'HOME', 'HOST', 'ID', 'LANG', 'LEVEL', 'LOG', 'MODE', 'NAME', 'NODE', 'PATH', 'PWD', 'REGION', 'SHELL', 'TERM', 'TMP', 'USER', 'WORK', 'X', 'ZONE'];
const neutralWordArb = fc.constantFrom(...NEUTRAL_WORDS);
/** Secret by construction: fixed lists, neutral words around one secret part, or a neutral word fused with a secret suffix. */
const secretNameArb = fc.oneof(
  fc.constantFrom(...SECRETS, ...PATTERN_SECRETS),
  fc.tuple(fc.array(neutralWordArb, { maxLength: 2 }), fc.constantFrom(...SECRET_PARTS), fc.array(neutralWordArb, { maxLength: 2 })).map(([pre, word, post]) => [...pre, word, ...post].join('_')),
  fc.tuple(neutralWordArb, fc.constantFrom(...SECRET_SUFFIXES)).map(([word, suffix]) => `${word}${suffix}`),
);
/** Plain by construction: neutral words only. */
const plainNameArb = fc.array(neutralWordArb, { minLength: 1, maxLength: 3 }).map((words) => words.join('_'));
const nameArb = fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_]{0,20}$/).filter((n) => n !== "__proto__");
const envArb = fc.dictionary(fc.oneof(nameArb, secretNameArb, plainNameArb), fc.string({ maxLength: 20 }), { maxKeys: 12 });

describe('SECRET_ENV_NAMES', () => {
  it('lists every token / API key specode reads — new and codespec-era names — plus the GitHub Actions tokens', () => {
    expect(SECRETS.sort()).toEqual(
      [
        'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
        'ACTIONS_RUNTIME_TOKEN',
        'CODESPEC_LLM_API_KEY',
        'CODESPEC_PUSH_TOKEN',
        'SPECODE_LLM_API_KEY',
        'SPECODE_PUSH_TOKEN',
        'GH_TOKEN',
        'GITHUB_TOKEN',
      ].sort(),
    );
  });
});

describe('isSecretEnvName', () => {
  it('flags the fixed list and any name with a TOKEN / SECRET / KEY / PASSWORD / … part, in any case', () => {
    for (const name of [...SECRETS, ...PATTERN_SECRETS]) {
      expect(isSecretEnvName(name), name).toBe(true);
      expect(isSecretEnvName(name.toLowerCase()), name).toBe(true);
    }
  });

  it('leaves ordinary variables alone — PWD, SPECODE_PASS_ENV and names that only contain KEY / TOKEN inside a word', () => {
    for (const name of PLAIN) expect(isSecretEnvName(name), name).toBe(false);
  });

  it('withholds the env-injected git config family — a KEY_<n> name or VALUE_<n> can carry a token — in any case', () => {
    for (const name of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_KEY_12', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_VALUE_7', 'git_config_count', 'git_config_key_3', 'git_config_value_3', 'git_config_parameters']) {
      expect(isSecretEnvName(name), name).toBe(true);
    }
    // look-alikes outside the exact family stay as the general rule says
    for (const name of ['GIT_CONFIG_KEY', 'GIT_CONFIG_KEYS_0', 'GIT_CONFIG_KEY_X', 'GIT_CONFIG_KEY_0_EXTRA', 'MY_GIT_CONFIG_KEY_0']) {
      expect(isSecretEnvName(name), name).toBe(true);
    }
    for (const name of ['GIT_CONFIG', 'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_VALUE_X', 'GIT_CONFIG_COUNT_1']) {
      expect(isSecretEnvName(name), name).toBe(false);
    }
  });

  it('PBT: agrees with the restated spec rule on arbitrary names — a misclassification here is a bug, not a mirrored expectation', () => {
    fc.assert(
      fc.property(nameArb, (name) => {
        expect(isSecretEnvName(name), name).toBe(specSecretName(name));
      }),
    );
  });

  it('PBT: names built secret or plain by construction classify accordingly', () => {
    fc.assert(
      fc.property(secretNameArb, (name) => {
        expect(isSecretEnvName(name), name).toBe(true);
      }),
    );
    fc.assert(
      fc.property(plainNameArb, (name) => {
        expect(isSecretEnvName(name), name).toBe(false);
      }),
    );
  });
});

describe('parsePassEnv', () => {
  it('splits on commas, trims, and ignores empty entries', () => {
    expect([...parsePassEnv(' GITHUB_TOKEN , ,GH_TOKEN,')].sort()).toEqual(['GH_TOKEN', 'GITHUB_TOKEN']);
    expect(parsePassEnv(undefined).size).toBe(0);
    expect(parsePassEnv('').size).toBe(0);
  });
});

describe('childEnv', () => {
  it('withholds the secrets by default and keeps ordinary variables', () => {
    const env = {
      PATH: '/usr/bin',
      HOME: '/path/to/home',
      CI: 'true',
      NODE_OPTIONS: '--max-old-space-size=512',
      NODE_ENV: 'test',
      GITHUB_REPOSITORY: 'o/r',
      SPECODE_LLM_MODEL: 'm',
      GITHUB_TOKEN: 'ghs_1',
      GH_TOKEN: 'ghs_2',
      ACTIONS_RUNTIME_TOKEN: 'rt',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'idt',
      SPECODE_LLM_API_KEY: 'sk',
    };
    expect(childEnv(env)).toEqual({
      PATH: '/usr/bin',
      HOME: '/path/to/home',
      CI: 'true',
      NODE_OPTIONS: '--max-old-space-size=512',
      NODE_ENV: 'test',
      GITHUB_REPOSITORY: 'o/r',
      SPECODE_LLM_MODEL: 'm',
    });
  });

  it('withholds secrets of other tools (NPM_TOKEN, AWS_SECRET_ACCESS_KEY, …) by default', () => {
    const env = Object.fromEntries([...PATTERN_SECRETS, ...PLAIN].map((n) => [n, `v-${n}`]));
    delete env['SPECODE_PASS_ENV'];
    delete env['CODESPEC_PASS_ENV'];
    const out = childEnv(env);
    for (const name of PATTERN_SECRETS) expect(out[name], name).toBeUndefined();
    for (const name of Object.keys(env)) if (PLAIN.includes(name)) expect(out[name], name).toBe(`v-${name}`);
    expect(childEnv({ npm_token: 'x', Aws_Secret_Access_Key: 'y', Path: 'p' })).toEqual({ Path: 'p' });
  });

  it('SPECODE_PASS_ENV opts a pattern-matched secret back in, and only that one', () => {
    const env = { NPM_TOKEN: 'n', AWS_SECRET_ACCESS_KEY: 'a', DB_PASSWORD: 'd', SPECODE_PASS_ENV: 'NPM_TOKEN' };
    expect(childEnv(env)).toEqual({ NPM_TOKEN: 'n', SPECODE_PASS_ENV: 'NPM_TOKEN' });
  });

  it('SPECODE_PASS_ENV lets exactly the named secrets through', () => {
    const env = { GITHUB_TOKEN: 'a', GH_TOKEN: 'b', SPECODE_LLM_API_KEY: 'c', SPECODE_PASS_ENV: 'GITHUB_TOKEN, SPECODE_LLM_API_KEY' };
    expect(childEnv(env)).toEqual({ GITHUB_TOKEN: 'a', SPECODE_LLM_API_KEY: 'c', SPECODE_PASS_ENV: env.SPECODE_PASS_ENV });
  });

  it('a differently-cased secret name (Windows env is case-insensitive) is withheld too', () => {
    expect(childEnv({ github_token: 'x', Gh_Token: 'y', Path: 'p' })).toEqual({ Path: 'p' });
    expect(childEnv({ github_token: 'x', SPECODE_PASS_ENV: 'GITHUB_TOKEN' })).toMatchObject({ github_token: 'x' });
  });

  it('withholds the whole GIT_CONFIG_* env-config family as one unit, even when a config name carries a credential', () => {
    const env = {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_PARAMETERS: "'core.quotepath' 'false'",
      GIT_CONFIG_KEY_0: 'core.quotepath',
      GIT_CONFIG_VALUE_0: 'false',
      GIT_CONFIG_KEY_1: 'url.https://<token>@example.com/.insteadOf',
      GIT_CONFIG_VALUE_1: 'AUTHORIZATION: basic ZXhhbXBsZQ==',
      GIT_CONFIG_NOSYSTEM: 'true',
    };
    expect(childEnv(env)).toEqual({ GIT_CONFIG_NOSYSTEM: 'true' });
  });

  it('SPECODE_PASS_ENV opts a named GIT_CONFIG_* variable back in, and only that one', () => {
    const env = {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'specode.runnerenvtest',
      GIT_CONFIG_VALUE_0: 'yes',
      SPECODE_PASS_ENV: 'GIT_CONFIG_COUNT, GIT_CONFIG_KEY_0, GIT_CONFIG_VALUE_0',
    };
    expect(childEnv(env)).toEqual(env);
  });

  it('PBT: a secret that is not on the allow-list never reaches the child', () => {
    fc.assert(
      fc.property(envArb, fc.subarray([...SECRETS, ...PATTERN_SECRETS]), (env, allowed) => {
        const out = childEnv({ ...env, SPECODE_PASS_ENV: allowed.join(',') });
        for (const name of Object.keys(out)) {
          if (specSecretName(name)) expect(allowed).toContain(name.toUpperCase());
        }
      }),
    );
  });

  it('PBT: a name built plain by construction always reaches the child; one built secret never does', () => {
    fc.assert(
      fc.property(plainNameArb, secretNameArb, fc.string({ maxLength: 20 }), (plain, secret, value) => {
        const out = childEnv({ [plain]: value, [secret]: `s-${value}` });
        expect(out[plain], plain).toBe(value);
        expect(out[secret], secret).toBeUndefined();
      }),
    );
  });

  it('PBT: non-secret variables are never dropped or altered, and nothing is invented', () => {
    fc.assert(
      fc.property(envArb, fc.option(fc.subarray(SECRETS), { nil: undefined }), (env, allowed) => {
        const input = allowed === undefined ? env : { ...env, SPECODE_PASS_ENV: allowed.join(',') };
        const out = childEnv(input);
        for (const [name, value] of Object.entries(input)) {
          if (!specSecretName(name)) expect(out[name]).toBe(value);
        }
        for (const [name, value] of Object.entries(out)) expect(input[name]).toBe(value);
      }),
    );
  });

  it('PBT: allow-listed secrets pass through unchanged', () => {
    fc.assert(
      fc.property(fc.subarray(SECRETS, { minLength: 1 }), fc.string({ maxLength: 20 }), (allowed, value) => {
        const env = Object.fromEntries(SECRETS.map((s) => [s, value]));
        const out = childEnv({ ...env, SPECODE_PASS_ENV: allowed.join(',') });
        expect(Object.keys(out).filter(specSecretName).sort()).toEqual([...allowed].sort());
        for (const name of allowed) expect(out[name]).toBe(value);
      }),
    );
  });
});

describe('runCommand applies childEnv to the real child process', () => {
  const KEYS = [
    ...SECRETS,
    'NPM_TOKEN',
    'AWS_SECRET_ACCESS_KEY',
    'SPECODE_PASS_ENV',
    'SPECODE_RUNNER_ENV_PLAIN',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_PARAMETERS',
    'GIT_CONFIG_KEY_0',
    'GIT_CONFIG_VALUE_0',
  ];
  const ALL_SECRETS = [...SECRETS, 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY'];
  const saved = new Map(KEYS.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const dump = ['node', '-e', `process.stdout.write(JSON.stringify(Object.fromEntries(${JSON.stringify(KEYS)}.map((k) => [k, process.env[k] ?? null]))))`];
  const seenByChild = async (env?: Record<string, string | undefined>): Promise<Record<string, string | null>> => {
    const r = await runCommand(dump, { cwd: dir, timeoutMs: 10_000, ...(env !== undefined ? { env } : {}) });
    expect(r).toMatchObject({ termination: 'exit', exitCode: 0 });
    const parsed: Record<string, string | null> = JSON.parse(r.stdout);
    return parsed;
  };

  it('the child sees PATH and ordinary variables but none of the secrets', async () => {
    for (const s of ALL_SECRETS) process.env[s] = `secret-${s}`;
    process.env['SPECODE_RUNNER_ENV_PLAIN'] = 'plain';
    delete process.env['SPECODE_PASS_ENV'];
    const seen = await seenByChild();
    for (const s of ALL_SECRETS) expect(seen[s], s).toBeNull();
    expect(seen['SPECODE_RUNNER_ENV_PLAIN']).toBe('plain');
    // spawning `node` by name proves PATH was inherited
  });

  it('SPECODE_PASS_ENV in the parent environment opts a secret back in', async () => {
    for (const s of ALL_SECRETS) process.env[s] = `secret-${s}`;
    process.env['SPECODE_PASS_ENV'] = 'GH_TOKEN,NPM_TOKEN';
    const seen = await seenByChild();
    expect(seen['GH_TOKEN']).toBe('secret-GH_TOKEN');
    expect(seen['NPM_TOKEN']).toBe('secret-NPM_TOKEN');
    expect(seen['AWS_SECRET_ACCESS_KEY']).toBeNull();
    expect(seen['GITHUB_TOKEN']).toBeNull();
    expect(seen['SPECODE_LLM_API_KEY']).toBeNull();
  });

  it('variables a caller sets explicitly via opts.env are passed as given', async () => {
    process.env['GITHUB_TOKEN'] = 'inherited';
    delete process.env['SPECODE_PASS_ENV'];
    const seen = await seenByChild({ SPECODE_RUNNER_ENV_PLAIN: 'explicit' });
    expect(seen['SPECODE_RUNNER_ENV_PLAIN']).toBe('explicit');
    expect(seen['GITHUB_TOKEN']).toBeNull();
  });

  /**
   * Charter §1: git is launched only via `execFile('git', …, { shell: false })`.
   * `undefined` env values are dropped so the child gets clean strings only.
   */
  const git = (args: string[], env: Readonly<Record<string, string | undefined>>) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const clean = Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));
      execFile('git', args, { cwd: dir, shell: false, env: clean }, (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === 'number' ? error.code : null;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      });
    });

  it('a git child sees none of the env-injected config — and git still starts cleanly without the broken triple', async () => {
    delete process.env['SPECODE_PASS_ENV'];
    process.env['GIT_CONFIG_COUNT'] = '1';
    process.env['GIT_CONFIG_KEY_0'] = 'specode.runnerenvtest';
    process.env['GIT_CONFIG_VALUE_0'] = 'yes';
    process.env['GIT_CONFIG_PARAMETERS'] = "'specode.runnerenvparam=via-params'";
    // Control: when the family reaches git, it really does inject the config.
    const control = await git(['config', '--get', 'specode.runnerenvtest'], process.env);
    expect(control.code).toBe(0);
    expect(control.stdout.trim()).toBe('yes');
    const controlParams = await git(['config', '--get', 'specode.runnerenvparam'], process.env);
    expect(controlParams).toMatchObject({ code: 0, stderr: '' });
    expect(controlParams.stdout.trim()).toBe('via-params');
    // Filtered: the whole family is withheld as one unit — git exits 1
    // ("not set"), never 128 ("missing config key" from an orphaned COUNT).
    const filtered = await git(['config', '--get', 'specode.runnerenvtest'], childEnv(process.env));
    expect(filtered).toMatchObject({ code: 1, stderr: '' });
    const filteredParams = await git(['config', '--get', 'specode.runnerenvparam'], childEnv(process.env));
    expect(filteredParams).toMatchObject({ code: 1, stderr: '' });
    const seen = await seenByChild();
    for (const name of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) {
      expect(seen[name], name).toBeNull();
    }
  });
});
