/**
 * Error-code propagation specs:
 * - a coded PipelineError keeps its code structurally (`outcome.code`) through
 *   every command — no registry of known codes, no parsing of the message;
 * - an out-of-range numeric flag is INVALID_FLAG_VALUE (exit 2) naming the
 *   flag, the received value and the accepted range.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorOutcome, failureFromError, toFailure } from '../../src/cli/errors.js';
import { renderFailure } from '../../src/cli/dispatch.js';
import { rmDirRetry } from './rm-retry.js';
import { PipelineError } from '../../src/cli/pipeline.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { cmdEvidence } from '../../src/cli/commands/evidence.js';
import { cmdLearn } from '../../src/cli/commands/learn.js';
import { cmdGc } from '../../src/cli/commands/gc.js';

const YAML = 'version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/**"]\n';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rmDirRetry(d);
});

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'specode-errcode-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'specode.yaml'), YAML);
  mkdirSync(join(dir, 'tests'));
  writeFileSync(join(dir, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return dir;
}

const codeArb = fc.stringMatching(/^[A-Z][A-Z0-9_]{0,30}$/);
const pathArb = fc.stringMatching(/^[a-z][a-z0-9_/.-]{0,30}$/).filter((p) => !/:\d+$/.test(p));
const textArb = fc.string({ minLength: 1, maxLength: 40 }).filter((s) => !s.startsWith('Why:'));

describe('a coded PipelineError keeps its code without being registered anywhere', () => {
  it('PBT: any code survives errorOutcome → toFailure and failureFromError, with file / Why / Fix', () => {
    fc.assert(
      fc.property(codeArb, pathArb, textArb, textArb, textArb, (code, path, detail, why, fix) => {
        const e = new PipelineError(detail, [{ path, message: why, fix }], code);
        const expected = { code, message: `${code}: ${detail}`, file: path, why, fix };
        expect(failureFromError(e)).toEqual(expected);
        const outcome = errorOutcome(e);
        expect(outcome?.code).toBe(code);
        expect(toFailure('check', outcome ?? {})).toEqual(expected);
        const doc: unknown = JSON.parse(renderFailure('check', toFailure('check', outcome ?? {}), { json: true, color: false }).stdout);
        expect(doc).toMatchObject({ ok: false, code, file: path, why, fix });
      }),
    );
  });

  it('PBT: an issue that names a flag yields no file location', () => {
    fc.assert(
      fc.property(codeArb, textArb, textArb, (code, why, fix) => {
        const e = new PipelineError('bad flag', [{ path: '--base', message: why, fix }], code);
        for (const f of [failureFromError(e), toFailure('check', errorOutcome(e) ?? {})]) {
          expect(f).toMatchObject({ code, why, fix });
          expect(f?.file).toBeUndefined();
        }
      }),
    );
  });

  it('the code is never read back out of the message', () => {
    const issues = [{ path: 'mode', message: 'm', fix: 'f' }];
    for (const prefix of ['BASE_REF_EMPTY', 'LOCK_WRITE_FAILED', 'FILE_UNREADABLE', 'CONFIG_UNREADABLE', 'BRAND_NEW_CODE']) {
      expect(toFailure('check', { error: `${prefix}: something`, issues }).code).toBe('CONFIG_INVALID');
    }
  });

  it('`check --base ""` returns the code on the outcome itself', async () => {
    const out = await cmdCheck({ cwd: repo(), base: '' });
    expect(out.result).toBeUndefined();
    expect(out.code).toBe('BASE_REF_EMPTY');
    const f = toFailure('check', out);
    expect(f).toMatchObject({ code: 'BASE_REF_EMPTY', message: 'BASE_REF_EMPTY: --base was given an empty value' });
    expect(f.file).toBeUndefined();
    expect(f.why).toBe('An empty base ref would silently fall back to the working-tree diff.');
    expect(f.fix).toBe('Pass a branch, tag or commit, e.g. `--base origin/main`.');
  });

  it('`check` with an unknown --base still reports the git code', async () => {
    const out = await cmdCheck({ cwd: repo(), base: 'no-such-ref' });
    expect(out.gitError).toBe('REF_NOT_FOUND');
    expect(toFailure('check', out).code).toBe('REF_NOT_FOUND');
  });

  it('`lock` that cannot write returns LOCK_WRITE_FAILED on the outcome itself', async () => {
    const dir = repo();
    mkdirSync(join(dir, '.specode.lock.json')); // a directory: the lock cannot be written
    const out = await cmdLock({ cwd: dir });
    expect(out.result).toBeUndefined();
    expect(out.code).toBe('LOCK_WRITE_FAILED');
    const f = toFailure('lock', out);
    expect(f).toMatchObject({ code: 'LOCK_WRITE_FAILED', file: '.specode.lock.json' });
    expect(f.why).toContain('could not be written');
    expect(f.fix).toBe('Make .specode.lock.json a writable regular file.');
  });

  it('uncoded config errors from check / lock stay config failures', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-errcode-'));
    dirs.push(dir);
    for (const out of [await cmdCheck({ cwd: dir }), await cmdLock({ cwd: dir })]) {
      expect(out.code).toBeUndefined();
      expect(toFailure('check', out).code).toBe('CONFIG_NOT_FOUND');
    }
  });
});

describe('numeric flags: an invalid value is INVALID_FLAG_VALUE (exit 2)', () => {
  const never = async (): Promise<never> => {
    throw new Error('the command must not run');
  };

  it.each(['abc', '0', '-5', '', 'Infinity', '86401', '1e99'])('evidence --timeout %j', async (value) => {
    const out = await cmdEvidence({ cwd: repo(), kind: 'tests', timeout: value }, ['node', '-e', '0'], { runCommandImpl: never });
    expect(out.result).toBeUndefined();
    const f = toFailure('evidence', out);
    expect(f.code).toBe('INVALID_FLAG_VALUE');
    expect(f.message).toContain(`invalid --timeout ${JSON.stringify(value)}`);
    expect(f.why).toContain('--timeout');
    expect(f.why).toContain(JSON.stringify(value));
    expect(f.why).toContain('a positive number of seconds, at most 86400');
    expect(f.fix).toContain('--timeout');
    expect(f.file).toBeUndefined();
    const rendered = renderFailure('evidence', f, { json: true, color: false });
    expect(rendered.code).toBe(2);
    expect(JSON.parse(rendered.stdout)).toMatchObject({ ok: false, code: 'INVALID_FLAG_VALUE' });
  });

  it('evidence accepts the bounds of the --timeout range', async () => {
    const ran: number[] = [];
    for (const value of ['1', '86400', '0.5']) {
      const out = await cmdEvidence({ cwd: repo(), kind: 'tests', timeout: value }, ['node', '-e', '0'], {
        runCommandImpl: async (_argv, opts) => {
          ran.push(opts.timeoutMs);
          return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null };
        },
      });
      expect(out.error).toBeUndefined();
    }
    expect(ran).toEqual([1000, 86_400_000, 500]);
  });

  it.each(['nope', '0', '-1', '1.5', '5001', ''])('learn --max %j', async (value) => {
    const out = await cmdLearn({ cwd: repo(), max: value });
    expect(out.result).toBeUndefined();
    const f = toFailure('learn', out);
    expect(f.code).toBe('INVALID_FLAG_VALUE');
    expect(f.message).toContain(`invalid --max ${JSON.stringify(value)}`);
    expect(f.why).toContain('--max');
    expect(f.why).toContain('an integer between 1 and 5000');
    expect(f.why).toContain(JSON.stringify(value));
    expect(f.fix).toContain('--max');
    expect(renderFailure('learn', f, { json: false, color: false }).code).toBe(2);
  });

  it('learn accepts the bounds of the --max range', async () => {
    for (const value of ['1', '5000']) {
      const out = await cmdLearn({ cwd: repo(), max: value });
      expect(out.error).toBeUndefined();
      expect(out.result?.exitCode).toBe(0);
    }
  });
});

describe('config errors name the config file that was actually read (--config)', () => {
  const cases = [
    { name: 'check', run: (cwd: string, config: string) => cmdCheck({ cwd, config }) },
    { name: 'lock', run: (cwd: string, config: string) => cmdLock({ cwd, config }) },
    { name: 'gc', run: (cwd: string, config: string) => cmdGc({ cwd, config }) },
  ];

  it.each(cases)('$name: a missing --config is CONFIG_NOT_FOUND at that path (POSIX, cwd-relative)', async ({ name, run }) => {
    const f = toFailure(name, await run(repo(), join('conf', 'ci.yaml')));
    expect(f).toMatchObject({ code: 'CONFIG_NOT_FOUND', file: 'conf/ci.yaml' });
  });

  it.each(cases)('$name: an invalid --config is CONFIG_INVALID at that path', async ({ name, run }) => {
    const dir = repo();
    writeFileSync(join(dir, 'ci.yaml'), 'version: 1\nmode: sometimes\nspecPaths: []\n');
    const f = toFailure(name, await run(dir, 'ci.yaml'));
    expect(f).toMatchObject({ code: 'CONFIG_INVALID', file: 'ci.yaml' });
    expect(f.issues?.length).toBeGreaterThan(0);
    const doc: unknown = JSON.parse(renderFailure(name, f, { json: true, color: false }).stdout);
    expect(doc).toMatchObject({ ok: false, code: 'CONFIG_INVALID', file: 'ci.yaml' });
  });

  it('a thrown config error keeps the file through failureFromError too', () => {
    const e = new PipelineError('specode.yaml not found at /x/ci.yaml', [], undefined, 'ci.yaml');
    expect(failureFromError(e)).toMatchObject({ code: 'CONFIG_NOT_FOUND', file: 'ci.yaml' });
  });

  it('without --config the file stays specode.yaml', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-errcode-'));
    dirs.push(dir);
    expect(toFailure('check', await cmdCheck({ cwd: dir })).file).toBe('specode.yaml');
  });
});
