/**
 * Deep Path hardening:
 *  - `lock --config <pkg>/specode.yaml` writes the lock that `check` reads;
 *  - audit / learn / mutate return the report path they actually wrote, relative to the CLI cwd.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import { cmdLearn } from '../../src/cli/commands/learn.js';
import { cmdMutate } from '../../src/cli/commands/mutate.js';
import { parseLearnFile } from '../../src/domain/learn.js';
import { parseAuditFile } from '../../src/domain/audit.js';
import { parseMutationReportFile } from '../../src/domain/mutation.js';
import { parseSpecLockManifest } from '../../src/domain/spec-lock.js';
import type { RunResult } from '../../src/adapters/runner.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function ok(over: Partial<RunResult> = {}): RunResult {
  return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null, ...over };
}

interface Repo {
  readonly top: string;
  readonly git: (args: readonly string[]) => string;
  readonly write: (rel: string, text: string | Buffer) => void;
}

function newRepo(files: Record<string, string | Buffer>): Repo {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'specode-dph-')));
  dirs.push(top);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: top, shell: false, encoding: 'utf8' }).trim();
  const write = (rel: string, text: string | Buffer) => {
    mkdirSync(dirname(join(top, rel)), { recursive: true });
    writeFileSync(join(top, rel), text);
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { top, git, write };
}

const PKG_YAML = ['version: 1', 'mode: enforce', 'specPaths: ["tests/**"]', 'riskTiers:', '  tier2: ["src/**"]',
  'mutation:', '  testCommand: ["node", "-e", "0"]', ''].join('\n');
const CONFIG = 'packages/app/specode.yaml';

describe('B6: lock --config <pkg>/specode.yaml writes the lock that check reads', () => {
  it('lock from the repo top lands next to the config, and check then accepts it', async () => {
    const r = newRepo({ [CONFIG]: PKG_YAML, 'packages/app/tests/a.spec.ts': 'it("a", () => {});\n' });
    const lock = await cmdLock({ cwd: r.top, config: CONFIG });
    expect(lock.error).toBeUndefined();
    expect(lock.result!.fileCount).toBe(1);
    expect(existsSync(join(r.top, '.specode.lock.json'))).toBe(false);
    const manifest = parseSpecLockManifest(readFileSync(join(r.top, 'packages/app/.specode.lock.json'), 'utf8'));
    expect(Object.keys(manifest?.files ?? {})).toEqual(['tests/a.spec.ts']);
    const check = await cmdCheck({ cwd: r.top, config: CONFIG });
    expect(check.result!.pipeline.manifestState.status).toBe('ok');
    expect(check.result!.pipeline.specLock?.violations ?? []).toEqual([]);
  });
});

describe('B7: report paths are the files actually written, relative to the CLI cwd', () => {
  const files = { [CONFIG]: PKG_YAML, 'packages/app/tests/a.spec.ts': 'it("a", () => {});\n', 'packages/app/src/a.ts': 'export const a = 1;\n' };

  it('from the repo top with --config, every returned path opens the written report', async () => {
    const r = newRepo(files);
    const learn = await cmdLearn({ cwd: r.top, config: CONFIG });
    expect(learn.result!.reportPath).toBe('packages/app/.specode/learn.json');
    expect(parseLearnFile(readFileSync(join(r.top, learn.result!.reportPath), 'utf8'))).not.toBeNull();

    const audit = await cmdAudit({ cwd: r.top, config: CONFIG }, { env: {} });
    expect(audit.result!.reportPath).toBe('packages/app/.specode/audit.json');
    expect(parseAuditFile(readFileSync(join(r.top, audit.result!.reportPath), 'utf8'))).not.toBeNull();

    r.write('packages/app/src/a.ts', 'export const a = 1 > 0;\n');
    let runs = 0;
    const mutate = await cmdMutate({ cwd: r.top, config: CONFIG }, { runCommandImpl: async () => ok({ exitCode: runs++ === 0 ? 0 : 1 }) });
    expect(mutate.error).toBeUndefined();
    expect(mutate.result!.reportPath).toBe('packages/app/.specode/mutation.json');
    expect(parseMutationReportFile(readFileSync(join(r.top, mutate.result!.reportPath ?? ''), 'utf8'))).not.toBeNull();
    expect(existsSync(join(r.top, '.specode'))).toBe(false);
  });

  it('unchanged when the specode root is the cwd', async () => {
    const r = newRepo({ 'specode.yaml': PKG_YAML });
    expect((await cmdLearn({ cwd: r.top })).result!.reportPath).toBe('.specode/learn.json');
    expect((await cmdAudit({ cwd: r.top }, { env: {} })).result!.reportPath).toBe('.specode/audit.json');
  });

  it('from inside the package with --config pointing back at it', async () => {
    const r = newRepo(files);
    const sub = join(r.top, 'packages/app/src');
    const learn = await cmdLearn({ cwd: sub, config: '../specode.yaml' });
    expect(learn.result!.reportPath).toBe('../.specode/learn.json');
    expect(existsSync(join(sub, learn.result!.reportPath))).toBe(true);
  });
});
