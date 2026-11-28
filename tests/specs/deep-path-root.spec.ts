/**
 * Deep Path commands with `--config <subdir>/specode.yaml`: every file read,
 * every `.specode/` artifact and the test command's working directory are
 * resolved against the specode root (the config file's directory) — the
 * same base the pipeline uses for its paths — never against the process cwd.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cmdGc } from '../../src/cli/commands/gc.js';
import { cmdMutate } from '../../src/cli/commands/mutate.js';
import { cmdEvidence } from '../../src/cli/commands/evidence.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import { cmdCard } from '../../src/cli/commands/card.js';
import { cmdCi } from '../../src/cli/commands/ci.js';
import { cmdLearn } from '../../src/cli/commands/learn.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { parseLearnFile } from '../../src/domain/learn.js';
import type { AuditReviewRequest } from '../../src/adapters/llm-remediation.js';
import type { RunResult, runCommand } from '../../src/adapters/runner.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CONFIG_OPT = join('pkg', 'specode.yaml');
const PKG_SRC = 'export const pos = (x: number) => x > 0;\n';
const TOP_SRC = '// decoy at the work-tree top\nexport const top = (y: number) => y < 1;\n';

function ok(over: Partial<RunResult> = {}): RunResult {
  return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null, ...over };
}

interface Fixture {
  readonly top: string;
  readonly root: string;
  readonly head: string;
  readonly git: (args: readonly string[]) => string;
}

/** Work tree whose specode root is `pkg/`, with a same-named decoy `src/calc.ts` at the top. */
function subRepo(extraYaml = ''): Fixture {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'specode-deeproot-')));
  dirs.push(top);
  const root = join(top, 'pkg');
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: top, shell: false, encoding: 'utf8' }).trim();
  const write = (abs: string, text: string) => {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  write(
    join(root, 'specode.yaml'),
    ['version: 1', 'mode: enforce', 'specPaths: ["tests/**"]', 'riskTiers:', '  tier2: ["src/**"]', 'decisionCard:', '  llm: false',
      'mutation:', '  testCommand: ["node", "-e", "process.exit(0)"]', extraYaml, ''].join('\n'),
  );
  write(join(root, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
  write(join(root, 'src', 'calc.ts'), PKG_SRC);
  write(join(top, 'src', 'calc.ts'), TOP_SRC);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { top, root, head: git(['rev-parse', 'HEAD']), git };
}

describe('gc --config <subdir>/specode.yaml', () => {
  it('matches globs against the files of the specode root, not of cwd', async () => {
    const { top } = subRepo();
    const { result, error } = await cmdGc({ cwd: top, config: CONFIG_OPT });
    expect(error).toBeUndefined();
    expect(result!.findings.filter((f) => f.kind === 'dead_glob')).toEqual([]);
    // tests/a.spec.ts exists below the root and is not locked yet.
    expect(result!.findings.map((f) => f.kind)).toContain('missing_lock');
  });

  it('reads `.specode/` state from the root (where learn wrote it)', async () => {
    const { top, root, git } = subRepo();
    const learned = await cmdLearn({ cwd: top, config: CONFIG_OPT });
    expect(learned.error).toBeUndefined();
    expect(existsSync(join(top, '.specode'))).toBe(false);
    expect(parseLearnFile(readFileSync(join(root, '.specode', 'learn.json'), 'utf8'))).not.toBeNull();
    git(['commit', '-qm', 'next', '--allow-empty']);
    const { result } = await cmdGc({ cwd: top, config: CONFIG_OPT });
    expect(result!.findings.map((f) => f.kind)).toContain('stale_state');
  });
});

describe('learn --config <subdir>/specode.yaml', () => {
  it('re-roots incident paths so proposals are relative to the specode root', async () => {
    const { top, root, git } = subRepo();
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'util.ts'), 'export const u = 1;\n');
    writeFileSync(join(top, 'outside.ts'), 'export const o = 1;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'hotfix: util and an unrelated top-level file']);
    const { result, error } = await cmdLearn({ cwd: top, config: CONFIG_OPT });
    expect(error).toBeUndefined();
    expect(result!.incidents[0]!.files).toEqual(['lib/util.ts']);
    expect(result!.proposals.map((p) => p.glob)).toEqual(['lib/**']);
  });
});

describe('mutate --config <subdir>/specode.yaml', () => {
  it('mutates the file below the root, runs the suite there, and never touches the cwd decoy', async () => {
    const { top, root } = subRepo();
    const target = join(root, 'src', 'calc.ts');
    const changed = 'export const pos = (x: number) => x >= 0;\n';
    writeFileSync(target, changed);
    const cwds = new Set<string>();
    const seen = new Set<string>();
    const runner: typeof runCommand = async (_cmd, opts) => {
      cwds.add(opts.cwd);
      seen.add(readFileSync(target, 'utf8'));
      expect(readFileSync(join(top, 'src', 'calc.ts'), 'utf8')).toBe(TOP_SRC);
      return ok({ exitCode: seen.size > 1 ? 1 : 0 });
    };
    const { result, error } = await cmdMutate({ cwd: top, config: CONFIG_OPT }, { runCommandImpl: runner });
    expect(error).toBeUndefined();
    expect(result!.report.total).toBeGreaterThan(0);
    expect([...cwds]).toEqual([root]);
    expect(seen.size).toBeGreaterThan(1);
    expect(readFileSync(target, 'utf8')).toBe(changed);
    expect(existsSync(join(root, '.specode', 'mutation.json'))).toBe(true);
    expect(existsSync(join(top, '.specode'))).toBe(false);
  });
});

describe('evidence --config <subdir>/specode.yaml', () => {
  it('writes the record where `check` reads it, and runs the command at the root', async () => {
    const { top, root } = subRepo('evidence:\n  required: ["smoke"]');
    const before = await cmdCheck({ cwd: top, config: CONFIG_OPT });
    expect(before.result!.pipeline.violations.map((v) => v.code)).toContain('EVIDENCE_MISSING');
    const cwds: string[] = [];
    const runner: typeof runCommand = async (_cmd, opts) => {
      cwds.push(opts.cwd);
      return ok();
    };
    const rec = await cmdEvidence({ cwd: top, config: CONFIG_OPT, kind: 'smoke' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(rec.error).toBeUndefined();
    expect(cwds).toEqual([root]);
    expect(existsSync(join(root, '.specode', 'evidence.json'))).toBe(true);
    expect(existsSync(join(top, '.specode'))).toBe(false);
    const after = await cmdCheck({ cwd: top, config: CONFIG_OPT });
    expect(after.result!.pipeline.violations.map((v) => v.code)).not.toContain('EVIDENCE_MISSING');
    // The root's own `.specode/` artifacts never make the worktree dirty.
    const second = await cmdEvidence({ cwd: top, config: CONFIG_OPT, kind: 'lint' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(second.code).toBeUndefined();
    expect(second.result!.records.map((r) => r.kind)).toEqual(['lint', 'smoke']);
    const listed = await cmdEvidence({ cwd: top, config: CONFIG_OPT }, []);
    expect(listed.result!.records).toHaveLength(2);
  });

  it('a dirty file outside the root still refuses the recording', async () => {
    const { top } = subRepo();
    writeFileSync(join(top, 'src', 'calc.ts'), `${TOP_SRC}// edit\n`);
    const res = await cmdEvidence({ cwd: top, config: CONFIG_OPT, kind: 'smoke' }, ['node', '-e', '0'], {
      runCommandImpl: async () => ok(),
    });
    expect(res.code).toBe('EVIDENCE_DIRTY_WORKTREE');
  });
});

describe('audit / card / ci --config <subdir>/specode.yaml', () => {
  const HATCH = 'export const pos = (x: number) => (x as any) > 0;\n';

  it('audit sends the root file to the reviewer and writes the report below the root', async () => {
    const { top, root } = subRepo();
    writeFileSync(join(root, 'src', 'calc.ts'), HATCH);
    const sent: AuditReviewRequest[] = [];
    const { result, error } = await cmdAudit(
      { cwd: top, config: CONFIG_OPT },
      {
        env: {},
        auditImpl: async (req) => {
          sent.push(req);
          return { status: 'ok', findings: [] };
        },
      },
    );
    expect(error).toBeUndefined();
    expect(result!.findings.length).toBeGreaterThan(0);
    expect(sent[0]!.files).toEqual([{ path: 'src/calc.ts', content: HATCH }]);
    expect(existsSync(join(root, '.specode', 'audit.json'))).toBe(true);
    expect(existsSync(join(top, '.specode'))).toBe(false);
  });

  it('card and ci read the remediation breaker state from the root', async () => {
    const { top, root, head } = subRepo();
    writeFileSync(join(root, 'src', 'calc.ts'), HATCH);
    mkdirSync(join(root, '.specode'), { recursive: true });
    writeFileSync(
      join(root, '.specode', 'remediate.json'),
      JSON.stringify({ version: 1, attempts: [{ sha: head, signature: 's', outcome: 'stuck', at: '2026-01-01T00:00:00Z' }] }),
    );
    const card = await cmdCard({ cwd: top, config: CONFIG_OPT, 'no-llm': true }, {});
    expect(card.result!.markdown).toContain('Auto-remediation stopped after 1 attempt(s)');
    const summary = join(top, 'summary.md');
    const ci = await cmdCi({ cwd: top, config: CONFIG_OPT, 'no-llm': true }, { env: { GITHUB_STEP_SUMMARY: summary } });
    expect(ci.result!.exitCode).toBe(1);
    expect(readFileSync(summary, 'utf8')).toContain('Auto-remediation stopped after 1 attempt(s)');
  });
});
