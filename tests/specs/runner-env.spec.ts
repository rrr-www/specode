/**
 * Test commands run PR-controlled code, so they must not inherit the secrets
 * specode itself uses, nor any other variable named like a secret
 * (NPM_TOKEN, AWS_SECRET_ACCESS_KEY, …). `childEnv` decides what a child
 * sees: secret variables are withheld unless named in SPECODE_PASS_ENV;
 * everything else passes through untouched.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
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
const PLAIN = ['PATH', 'HOME', 'PWD', 'OLDPWD', 'CI', 'NODE_ENV', 'NODE_OPTIONS', 'GITHUB_REPOSITORY', 'MONKEY', 'KEYBOARD', 'TOKENIZER_MODE', 'SPECODE_PASS_ENV', 'CODESPEC_PASS_ENV', 'SPECODE_LLM_MODEL'];
const nameArb = fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_]{0,20}$/).filter((n) => n !== "__proto__");
const secretArb = fc.constantFrom(...SECRETS, ...PATTERN_SECRETS);
const envArb = fc.dictionary(fc.oneof(nameArb, secretArb), fc.string({ maxLength: 20 }), { maxKeys: 12 });
const isSecret = (name: string) => SECRETS.includes(name.toUpperCase()) || PATTERN_SECRETS.includes(name.toUpperCase()) || isSecretEnvName(name);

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

  it('PBT: a secret that is not on the allow-list never reaches the child', () => {
    fc.assert(
      fc.property(envArb, fc.subarray([...SECRETS, ...PATTERN_SECRETS]), (env, allowed) => {
        const out = childEnv({ ...env, SPECODE_PASS_ENV: allowed.join(',') });
        for (const name of Object.keys(out)) {
          if (isSecret(name)) expect(allowed).toContain(name.toUpperCase());
        }
      }),
    );
  });

  it('PBT: non-secret variables are never dropped or altered, and nothing is invented', () => {
    fc.assert(
      fc.property(envArb, fc.option(fc.subarray(SECRETS), { nil: undefined }), (env, allowed) => {
        const input = allowed === undefined ? env : { ...env, SPECODE_PASS_ENV: allowed.join(',') };
        const out = childEnv(input);
        for (const [name, value] of Object.entries(input)) {
          if (!isSecret(name)) expect(out[name]).toBe(value);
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
        expect(Object.keys(out).filter(isSecret).sort()).toEqual([...allowed].sort());
        for (const name of allowed) expect(out[name]).toBe(value);
      }),
    );
  });
});

describe('runCommand applies childEnv to the real child process', () => {
  const KEYS = [...SECRETS, 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'SPECODE_PASS_ENV', 'SPECODE_RUNNER_ENV_PLAIN'];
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
});
