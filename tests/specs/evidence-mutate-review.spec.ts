/**
 * Review fixes for evidence / mutate:
 * - `mutate` only refuses a baseline that rewrote a file it will mutate;
 * - evidence Fix hints carry `--config` when check ran with a non-default one;
 * - a duplicate evidence record is reported at ITS line, not the accepted one's.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdMutate } from '../../src/cli/commands/mutate.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdEvidence } from '../../src/cli/commands/evidence.js';
import { parseCli } from '../../src/cli/args.js';
import { toFailure } from '../../src/cli/errors.js';
import { configHintArg } from '../../src/cli/config-hint.js';
import { generateMutants } from '../../src/domain/mutation.js';
import {
  evaluateEvidence,
  evidenceCommandHint,
  parseEvidenceFileDetailed,
  rejectedEvidenceViolations,
} from '../../src/domain/evidence.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { RunResult } from '../../src/adapters/runner.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function ok(over: Partial<RunResult> = {}): RunResult {
  return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null, ...over };
}

function gitRepo(prefix: string): { dir: string; git: (args: readonly string[]) => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  const git = (args: readonly string[]) => {
    execFileSync('git', [...args], { cwd: dir, shell: false });
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  return { dir, git };
}

describe('mutate: the baseline may rewrite files no mutant touches', () => {
  const GEN_BASE = '// generated: v1\n';
  const GEN_CHANGE = '// generated: v2\n';

  it('mutants still run (and the report is written) when only an unpicked file moved', async () => {
    expect(generateMutants(toPosixPath('src/gen.ts'), GEN_CHANGE, new Set([1]), 'typescript')).toEqual([]);
    const { dir, git } = gitRepo('specode-mut-unpicked-');
    mkdirSync(join(dir, 'src'));
    writeFileSync(
      join(dir, 'specode.yaml'),
      'version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/**"]\nmutation:\n  testCommand: ["x"]\n',
    );
    writeFileSync(join(dir, 'src/calc.ts'), 'export const pos = (x: number) => x > 0;\n');
    writeFileSync(join(dir, 'src/gen.ts'), GEN_BASE);
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    writeFileSync(join(dir, 'src/calc.ts'), 'export const pos = (x: number) => x >= 0 && true;\n');
    writeFileSync(join(dir, 'src/gen.ts'), GEN_CHANGE);
    const regenerated = '// generated: v3 (by the suite)\n';
    let runs = 0;
    const res = await cmdMutate({ cwd: dir }, {
      runCommandImpl: async () => {
        runs += 1;
        if (runs === 1) writeFileSync(join(dir, 'src/gen.ts'), regenerated);
        return ok({ exitCode: runs === 1 ? 0 : 1 });
      },
    });
    expect(res.code).toBeUndefined();
    expect(runs).toBeGreaterThan(1);
    expect(existsSync(join(dir, '.specode', 'mutation.json'))).toBe(true);
    // The suite's own output is left alone.
    expect(readFileSync(join(dir, 'src/gen.ts'), 'utf8')).toBe(regenerated);
  });
});

describe('evidence hints name the config check ran with', () => {
  it('domain: --config goes before `--`, shell-quoted, only when given', () => {
    expect(evidenceCommandHint('tests', ['npm', 'test'])).toBe('specode evidence --kind tests -- npm test');
    expect(evidenceCommandHint('tests', ['npm', 'test'], 'packages/app/specode.yaml')).toBe(
      'specode evidence --config packages/app/specode.yaml --kind tests -- npm test',
    );
    expect(evidenceCommandHint('tests', undefined, 'my app/specode.yaml')).toBe(
      "specode evidence --config 'my app/specode.yaml' --kind tests -- <command...>",
    );
    const [v] = evaluateEvidence(null, null, ['tests'], {}, 'pkg/specode.yaml');
    expect(v?.fix).toContain('specode evidence --config pkg/specode.yaml --kind tests');
    const [r] = rejectedEvidenceViolations([{ index: 0, kind: 'tests', line: 3, reason: 'x' }], toPosixPath('.specode/evidence.json'), 'pkg/specode.yaml');
    expect(r?.fix).toContain('--config pkg/specode.yaml --kind tests');
  });

  it('cli: the default config in the cwd adds nothing; anything else is cwd-relative POSIX', () => {
    const cwd = join(tmpdir(), 'repo');
    expect(configHintArg(cwd, undefined)).toBeUndefined();
    expect(configHintArg(cwd, 'specode.yaml')).toBeUndefined();
    expect(configHintArg(cwd, './specode.yaml')).toBeUndefined();
    expect(configHintArg(cwd, 'packages/app/specode.yaml')).toBe('packages/app/specode.yaml');
    expect(configHintArg(cwd, join(cwd, 'packages', 'app', 'specode.yaml'))).toBe('packages/app/specode.yaml');
    expect(configHintArg(cwd, 'other.yaml')).toBe('other.yaml');
  });

  it('running the hint from the repo root records into the evidence file check reads', async () => {
    const { dir, git } = gitRepo('specode-ev-config-');
    mkdirSync(join(dir, 'packages', 'app'), { recursive: true });
    writeFileSync(
      join(dir, 'packages/app/specode.yaml'),
      'version: 1\nspecPaths: ["tests/**"]\nevidence:\n  required: ["tests"]\n  commands:\n    tests: ["node", "-e", "0"]\n',
    );
    writeFileSync(join(dir, '.gitignore'), '.specode/\npackages/app/.specode/\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    const config = 'packages/app/specode.yaml';
    const before = await cmdCheck({ cwd: dir, config });
    const missing = before.result?.pipeline.evidenceViolations.find((v) => v.code === 'EVIDENCE_MISSING');
    const hint = /`(specode evidence [^`]+)`/.exec(missing?.fix ?? '')?.[1] ?? '';
    expect(hint).toBe('specode evidence --config packages/app/specode.yaml --kind tests -- node -e 0');

    const cli = parseCli(hint.split(' ').slice(1));
    expect(cli.command).toBe('evidence');
    const rec = await cmdEvidence({ ...cli.options, cwd: dir }, cli.positionals, { runCommandImpl: async () => ok() });
    expect(rec.result?.exitCode).toBe(0);
    expect(existsSync(join(dir, 'packages/app/.specode/evidence.json'))).toBe(true);
    expect(existsSync(join(dir, '.specode/evidence.json'))).toBe(false);

    const after = await cmdCheck({ cwd: dir, config });
    expect(after.result?.pipeline.evidenceViolations).toEqual([]);

    // The evidence command's own hints repeat --config too.
    const never = async (): Promise<never> => {
      throw new Error('the command must not run');
    };
    const half = await cmdEvidence({ cwd: dir, config, kind: 'tests' }, [], { runCommandImpl: never });
    expect(toFailure('evidence', half).fix).toContain('specode evidence --config packages/app/specode.yaml --kind tests -- <command...>');
    const noKind = await cmdEvidence({ cwd: dir, config }, ['echo', 'hi'], { runCommandImpl: never });
    expect(toFailure('evidence', noKind).fix).toContain('specode evidence --config packages/app/specode.yaml --kind <name> -- echo hi');
    const wrong = await cmdEvidence({ cwd: dir, config, kind: 'tests' }, ['true'], { runCommandImpl: never });
    expect(toFailure('evidence', wrong).fix).toContain('specode evidence --config packages/app/specode.yaml --kind tests -- node -e 0');
  });
});

describe('a duplicate evidence record is reported at its own line', () => {
  const rec = (kind: string, exitCode: number) => ({
    version: 1,
    kind,
    sha: 'a'.repeat(40),
    recordedAt: '2026-01-01T00:00:00Z',
    command: ['npm', 'test'],
    exitCode,
    durationMs: 1,
  });

  it('points at the rejected (second) record, not the accepted first one', () => {
    const text = JSON.stringify({ version: 1, records: [rec('tests', 0), rec('lint', 0), rec('tests', 1)] }, null, 2);
    const lines = text.split('\n');
    const kindLines = lines.flatMap((l, i) => (l.includes('"kind": "tests"') ? [i + 1] : []));
    expect(kindLines).toHaveLength(2);
    const parsed = parseEvidenceFileDetailed(text);
    expect(parsed.file?.records.map((r) => r.kind)).toEqual(['tests', 'lint']);
    expect(parsed.rejected).toEqual([{ index: 2, kind: 'tests', line: kindLines[1], reason: "duplicate kind 'tests'" }]);
  });

  it('PBT: every rejected duplicate carries the line of its own `"kind"` entry', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('a', 'b', 'c'), { minLength: 1, maxLength: 8 }), (kinds) => {
        const text = JSON.stringify({ version: 1, records: kinds.map((k) => rec(k, 0)) }, null, 2);
        const lines = text.split('\n');
        const kindLineOf = lines.flatMap((l, i) => (/"kind": /.test(l) ? [i + 1] : []));
        const parsed = parseEvidenceFileDetailed(text);
        return parsed.rejected.every((r) => r.line === kindLineOf[r.index]);
      }),
    );
  });
});
