/**
 * End-to-end CLI tests against the real bundled dist/cli.js.
 * Covers greenfield (empty repo) and brownfield (existing code + debt) flows.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { errorReportSchema } from '../../src/cli/json-schema.js';
import {
  cardReportSchema,
  checkReportSchema,
  ciReportSchema,
  lockReportSchema,
} from '../../src/cli/json-schema-reports.js';
import { VERSION } from '../../src/version.js';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'dist', 'cli.js');
const RUN_TIMEOUT = 60_000;

let greenfield = '';
let brownfield = '';
/** Files written next to (outside) a temp repo: event payloads, summaries, the fetch stub. */
const sideFiles: string[] = [];

/** A path next to `dir` (outside the repo), removed after all tests. */
function sidePath(dir: string, suffix: string): string {
  const p = join(dir, '..', `${basename(dir)}-${suffix}`);
  sideFiles.push(p);
  return p;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });
}

interface RunResult {
  /** Exit status; null when the process was killed (timeout/signal) — never coerced to 2. */
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
}

function run(
  cwd: string,
  args: readonly string[],
  env: Record<string, string | undefined> = {},
  nodeArgs: readonly string[] = [],
): RunResult {
  const r = spawnSync('node', [...nodeArgs, CLI, ...args], {
    cwd,
    shell: false,
    encoding: 'utf8',
    timeout: RUN_TIMEOUT,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...ciFreeEnv(), SPECODE_LANG: 'en', ...env },
  });
  return { code: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr };
}

/** process.env without GitHub Actions variables, so tests behave the same in CI. */
function ciFreeEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GITHUB_') && !k.startsWith('SPECODE_') && k !== 'CI') out[k] = v;
  }
  return out;
}

beforeAll(() => {
  greenfield = mkdtempSync(join(tmpdir(), 'specode-e2e-gf-'));
  brownfield = mkdtempSync(join(tmpdir(), 'specode-e2e-bf-'));
  git(greenfield, ['init', '-q', '-b', 'main']);
  git(brownfield, ['init', '-q', '-b', 'main']);
  for (const d of [greenfield, brownfield]) {
    git(d, ['config', 'user.email', 't@t.dev']);
    git(d, ['config', 'user.name', 't']);
  }
  // brownfield: existing src + tests + legacy `as any` debt
  mkdirSync(join(brownfield, 'src'), { recursive: true });
  mkdirSync(join(brownfield, 'tests'), { recursive: true });
  writeFileSync(join(brownfield, 'package.json'), '{"name":"legacy","version":"1.0.0"}\n');
  const debt = Array.from({ length: 10 }, (_, i) => `export const d${i} = x${i} as any;`).join('\n');
  writeFileSync(join(brownfield, 'src', 'legacy.ts'), `${debt}\n`);
  writeFileSync(join(brownfield, 'src', 'core.ts'), 'export const core = 1;\n');
  writeFileSync(join(brownfield, 'tests', 'core.spec.ts'), 'it("core works", () => {});\n');
  git(brownfield, ['add', '-A']);
  git(brownfield, ['commit', '-qm', 'legacy import']);
});

afterAll(() => {
  if (greenfield !== '') rmSync(greenfield, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  if (brownfield !== '') rmSync(brownfield, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  for (const p of sideFiles.splice(0)) rmSync(p, { force: true });
});

describe('greenfield flow', () => {
  it('init detects greenfield, deploys skills and ci', () => {
    const r = run(greenfield, ['init', '--with-ci']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('greenfield');
    expect(existsSync(join(greenfield, 'specode.yaml'))).toBe(true);
    expect(existsSync(join(greenfield, '.agents', 'skills', 'specode-impl', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(greenfield, '.github', 'workflows', 'specode.yml'))).toBe(true);
    expect(readFileSync(join(greenfield, 'specode.yaml'), 'utf8')).toContain('mode: enforce');
  });

  it('init on an empty repo produces a config that gc does not flag', () => {
    const fresh = mkdtempSync(join(tmpdir(), 'specode-e2e-empty-'));
    try {
      git(fresh, ['init', '-q', '-b', 'main']);
      expect(run(fresh, ['init']).code).toBe(0);
      const r = run(fresh, ['gc']);
      expect(r.code).toBe(0);
      expect(r.stdout).not.toContain('dead_glob');
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  it('init refuses to overwrite without --force', () => {
    const r = run(greenfield, ['init']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('CONFIG_EXISTS');
    expect(r.stderr).toContain('--force');
  });

  it('init on a nonexistent directory errors cleanly', () => {
    const r = run(process.cwd(), ['init', '--cwd', join(greenfield, 'no-such-dir')]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('does not exist');
  });

  it('lock with zero matching spec files explains what to check', () => {
    const empty = mkdtempSync(join(tmpdir(), 'specode-e2e-empty-'));
    writeFileSync(join(empty, 'specode.yaml'), 'version: 1\nspecPaths: ["nope/**"]\n');
    const r = run(empty, ['lock']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('0 spec files');
    expect(r.stdout).toContain('specPaths');
    rmSync(empty, { recursive: true, force: true });
  });

  it('init emits tier0 globs only for paths that exist', () => {
    // greenfield repo has no docs/, no root *.md, no LICENSE → no dead globs
    const yaml = readFileSync(join(greenfield, 'specode.yaml'), 'utf8');
    expect(yaml).not.toContain('docs/**');
    // a repo that does have docs/ keeps the tier0 entry
    const withDocs = mkdtempSync(join(tmpdir(), 'specode-e2e-docs-'));
    mkdirSync(join(withDocs, 'docs'), { recursive: true });
    writeFileSync(join(withDocs, 'docs', 'guide.md'), '# g\n');
    writeFileSync(join(withDocs, 'package.json'), '{"name":"d"}\n');
    const r = run(withDocs, ['init']);
    expect(r.code).toBe(0);
    expect(readFileSync(join(withDocs, 'specode.yaml'), 'utf8')).toContain('docs/**');
    rmSync(withDocs, { recursive: true, force: true });
  });

  it('lock → check passes on clean tree, check is fast', () => {
    mkdirSync(join(greenfield, 'tests', 'specs'), { recursive: true });
    writeFileSync(join(greenfield, 'tests', 'specs', 'a.spec.ts'), 'it("a", () => {});\n');
    git(greenfield, ['add', '-A']);
    git(greenfield, ['commit', '-qm', 'add spec']);
    const lock = run(greenfield, ['lock', '--reason', 'initial specs']);
    expect(lock.code).toBe(0);
    // A modified lock file is itself a governance change — commit it.
    git(greenfield, ['add', '-A']);
    git(greenfield, ['commit', '-qm', 'chore: lock specs']);
    const timed = (): { code: number | null; ms: number } => {
      const t0 = Date.now();
      const r = run(greenfield, ['check']);
      return { code: r.code, ms: Date.now() - t0 };
    };
    // A process-spawning smoke bound, not the precision benchmark (docs/benchmarks):
    // best-of-2 so a transient CPU stall on a loaded runner cannot fail it.
    const first = timed();
    expect(first.code).toBe(0);
    const elapsed = Math.min(first.ms, timed().ms);
    expect(elapsed).toBeLessThan(2_000); // generous CI bound; bench script asserts 200ms
  });

  it('check --json emits a stable machine schema', () => {
    const r = run(greenfield, ['check', '--json']);
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout) as { version: number; command: string; ok: boolean };
    expect(report.version).toBe(1);
    expect(report.command).toBe('check');
    expect(report.ok).toBe(true);
  });
});

describe('brownfield flow', () => {
  it('init detects brownfield, picks observe mode, finds specPaths', () => {
    const r = run(brownfield, ['init']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('brownfield');
    const yaml = readFileSync(join(brownfield, 'specode.yaml'), 'utf8');
    expect(yaml).toContain('mode: observe');
    expect(yaml).toContain('tests/**');
    // must not clobber existing files
    expect(readFileSync(join(brownfield, 'src', 'legacy.ts'), 'utf8')).toContain('as any');
  });

  it('observe mode reports new escape hatches without failing', () => {
    writeFileSync(join(brownfield, 'src', 'new.ts'), 'export const n = q as any;\n');
    const r = run(brownfield, ['check']);
    expect(r.code).toBe(0); // observe → non-blocking
    expect(r.stdout).toContain('ESCAPE_HATCH');
    expect(r.stdout).toContain('mode=observe');
    // existing legacy `as any` lines are NOT flagged (diff-only)
    expect(r.stdout).not.toContain('legacy.ts');
    rmSync(join(brownfield, 'src', 'new.ts'), { force: true });
  });

  it('observe mode exits 1 on governance edits and never claims exit 0', () => {
    const yaml = readFileSync(join(brownfield, 'specode.yaml'), 'utf8');
    // The config is untracked until committed — `git diff` only reports
    // tracked changes, so governance edits need it committed first.
    git(brownfield, ['add', 'specode.yaml']);
    git(brownfield, ['commit', '-qm', 'chore: track specode config']);
    writeFileSync(join(brownfield, 'specode.yaml'), yaml + '\n# touched\n');
    const r = run(brownfield, ['check']);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('SPEC_LOCK_VIOLATION');
    expect(r.stdout).not.toContain('not blocking');
    expect(r.stdout).not.toContain('exit 0');
    writeFileSync(join(brownfield, 'specode.yaml'), yaml);
  });

  it('enforce mode fails on escape hatches', () => {
    const yaml = readFileSync(join(brownfield, 'specode.yaml'), 'utf8');
    writeFileSync(join(brownfield, 'specode.yaml'), yaml.replace('mode: observe', 'mode: enforce'));
    writeFileSync(join(brownfield, 'src', 'bad.ts'), 'export const z = w as any;\n');
    const r = run(brownfield, ['check']);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('src/bad.ts:1');
    writeFileSync(join(brownfield, 'specode.yaml'), yaml);
    rmSync(join(brownfield, 'src', 'bad.ts'), { force: true });
  });

  it('card renders a decision card with the sha marker', () => {
    const r = run(brownfield, ['card', '--no-llm']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('<!-- specode:decision-card:v1 sha:');
    expect(r.stdout).toContain('specode —');
  });

  it('card --json emits parseable JSON with the card inside the report', () => {
    const r = run(brownfield, ['card', '--no-llm', '--json']);
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout) as { ok: boolean; command: string; markdown?: string };
    expect(report.command).toBe('card');
    expect(report.markdown).toContain('<!-- specode:decision-card:v1 sha:');
  });

  it('card --json forwards pipeline violations', () => {
    writeFileSync(join(brownfield, 'src', 'new.ts'), 'export const n = q as any;\n');
    const r = run(brownfield, ['card', '--no-llm', '--json']);
    expect(r.code).toBe(0); // observe mode: escape hatches are reported, not blocking
    const report = JSON.parse(r.stdout) as { violations: { code: string }[] };
    expect(report.violations.some((v) => v.code === 'ESCAPE_HATCH')).toBe(true);
    rmSync(join(brownfield, 'src', 'new.ts'), { force: true });
  });

  it('spec lock blocks spec edits in enforce mode', () => {
    const yaml = readFileSync(join(brownfield, 'specode.yaml'), 'utf8');
    writeFileSync(join(brownfield, 'specode.yaml'), yaml.replace('mode: observe', 'mode: enforce'));
    const lock = run(brownfield, ['lock']);
    expect(lock.code).toBe(0);
    writeFileSync(join(brownfield, 'tests', 'core.spec.ts'), 'it("changed spec", () => {});\n');
    const r = run(brownfield, ['check']);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('SPEC_LOCK_VIOLATION');
    // cleanup: restore config + spec + remove lock
    writeFileSync(join(brownfield, 'specode.yaml'), yaml);
    git(brownfield, ['checkout', '--', 'tests/core.spec.ts']);
    rmSync(join(brownfield, '.specode.lock.json'), { force: true });
  });
});

describe('cli ux', () => {
  it('prints help and version', () => {
    expect(run(greenfield, ['--version']).stdout.trim()).toBe(VERSION);
    const doc = JSON.parse(run(greenfield, ['--version', '--json']).stdout) as { specodeVersion: string; ok: boolean };
    expect(doc).toMatchObject({ version: 1, command: 'version', ok: true, specodeVersion: VERSION });
    expect(run(greenfield, ['--help']).stdout).toContain('Usage: specode <command> [options]');
  });
  it('rejects unknown commands with exit 2', () => {
    expect(run(greenfield, ['bogus']).code).toBe(2);
  });
  it('a missing command is COMMAND_MISSING (exit 2), never help with exit 0', () => {
    const bare = run(greenfield, []);
    expect(bare.code).toBe(2);
    expect(bare.stdout).toBe('');
    expect(bare.stderr).toContain('COMMAND_MISSING');
    expect(bare.stderr).toContain('Usage: specode <command> [options]');
    const swallowed = run(greenfield, ['--config', 'check']);
    expect(swallowed.code).toBe(2);
    expect(swallowed.stderr).toContain('COMMAND_MISSING');
    expect(swallowed.stderr).toContain('Fix: Give --config its own value after the command: `specode check --config <path>`.');
  });
  it('--json without a command is a JSON error document, not usage text', () => {
    const r = run(greenfield, ['--json']);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('');
    const doc = errorReportSchema.parse(JSON.parse(r.stdout));
    expect(doc).toMatchObject({ command: 'specode', code: 'COMMAND_MISSING' });
    expect(doc.fix).toContain('specode check');
  });
  it('arguments after `--` are rejected for commands that take none', () => {
    const t = run(greenfield, ['check', '--', 'foo']);
    expect(t.code).toBe(2);
    expect(t.stderr).toContain('UNEXPECTED_ARGUMENT');
    expect(t.stderr).toContain('"foo"');
    const j = run(greenfield, ['check', '--json', '--', 'foo']);
    expect(j.code).toBe(2);
    expect(errorReportSchema.parse(JSON.parse(j.stdout))).toMatchObject({ command: 'check', code: 'UNEXPECTED_ARGUMENT' });
  });
  it('an explicit --help wins over --json: usage text, exit 0', () => {
    const r = run(greenfield, ['check', '--help', '--json']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Usage: specode check');
  });
  it('init fails with INIT_LOCK_FAILED when the lock cannot be generated', () => {
    const d = mkdtempSync(join(tmpdir(), 'specode-e2e-initlock-'));
    try {
      mkdirSync(join(d, '.specode.lock.json'));
      const r = run(d, ['init', '--force', '--json']);
      expect(r.code).toBe(2);
      const doc = errorReportSchema.parse(JSON.parse(r.stdout));
      expect(doc).toMatchObject({ command: 'init', code: 'INIT_LOCK_FAILED', file: '.specode.lock.json' });
      expect(doc.fix).toContain('specode lock');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
  it('resolve-threads refuses an invalid specode.yaml instead of using default bot logins', () => {
    const d = mkdtempSync(join(tmpdir(), 'specode-e2e-rtcfg-'));
    try {
      writeFileSync(join(d, 'specode.yaml'), 'version: 1\nmode: sometimes\nspecPaths: []\n');
      const r = run(d, ['resolve-threads', '--repo', 'o/r', '--pr', '1', '--json'], { GITHUB_TOKEN: 't' });
      expect(r.code).toBe(2);
      expect(errorReportSchema.parse(JSON.parse(r.stdout)).code).toBe('CONFIG_INVALID');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

// ---------- --json contract, coded errors, ci, large output ----------

function newRepo(prefix: string, config = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  git(d, ['init', '-q', '-b', 'main']);
  git(d, ['config', 'user.email', 't@t.dev']);
  git(d, ['config', 'user.name', 't']);
  writeFileSync(join(d, 'specode.yaml'), config);
  mkdirSync(join(d, 'tests'), { recursive: true });
  writeFileSync(join(d, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
  git(d, ['add', '-A']);
  git(d, ['commit', '-qm', 'base']);
  return d;
}

function writeEvent(dir: string, pr: unknown): string {
  const p = sidePath(dir, 'event.json');
  writeFileSync(p, typeof pr === 'string' ? pr : JSON.stringify(pr));
  return p;
}

describe('--json output contract', () => {
  let repo: string;
  beforeAll(() => {
    repo = newRepo('specode-e2e-json-');
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('pipes more than 64 KB of --json output intact (no truncation at the pipe buffer)', () => {
    const lines = Array.from({ length: 1500 }, (_, i) => `export const v${i} = x${i} as any;`).join('\n');
    writeFileSync(join(repo, 'big.ts'), `${lines}\n`);
    const r = run(repo, ['check', '--json']);
    rmSync(join(repo, 'big.ts'));
    expect(r.stdout.length).toBeGreaterThan(65_536);
    expect(r.code).toBe(1);
    const doc = checkReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.violations).toHaveLength(1500);
  });

  it('global flags may precede the command; -v works anywhere', () => {
    const r = run(repo, ['--json', 'check']);
    expect(r.code).toBe(0);
    checkReportSchema.parse(JSON.parse(r.stdout));
    expect(run(repo, ['check', '-v']).stdout.trim()).toBe(VERSION);
  });

  it('lock --json carries path / added / removed / changed', () => {
    const r = run(repo, ['lock', '--json', '--reason', 'e2e']);
    expect(r.code).toBe(0);
    const doc = lockReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.path).toBe('.specode.lock.json');
    expect(doc.added).toEqual(['tests/a.spec.ts']);
    expect(doc.removed).toEqual([]);
    expect(doc.changed).toEqual([]);
    expect(doc.reason).toBe('e2e');
    rmSync(join(repo, '.specode.lock.json'));
  });

  it('card --json matches the card schema', () => {
    const r = run(repo, ['card', '--no-llm', '--json', '--allow-spec-change']);
    expect(r.code).toBe(0);
    expect(cardReportSchema.parse(JSON.parse(r.stdout)).verdict).toBe('pass');
  });

  it('an unknown flag with --json is a JSON USAGE error on stdout (exit 2)', () => {
    const r = run(repo, ['check', '--nope', '--json']);
    expect(r.code).toBe(2);
    const doc = errorReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.code).toBe('USAGE');
    expect(doc.command).toBe('check');
  });

  it('rejects stray positionals and repeated value flags', () => {
    const a = run(repo, ['check', 'HEAD~1', 'garbage']);
    expect(a.code).toBe(2);
    expect(a.stderr).toContain('unexpected argument "HEAD~1"');
    const b = run(repo, ['check', '--base', 'HEAD', '--base', 'HEAD']);
    expect(b.code).toBe(2);
    expect(b.stderr).toContain('--base given more than once');
  });

  it('a bad config is CONFIG_INVALID with the per-issue list', () => {
    const bad = newRepo('specode-e2e-badcfg-', 'version: 1\nmode: sometimes\nspecPaths: []\n');
    try {
      const r = run(bad, ['check', '--json']);
      expect(r.code).toBe(2);
      const doc = errorReportSchema.parse(JSON.parse(r.stdout));
      expect(doc.code).toBe('CONFIG_INVALID');
      expect(doc.file).toBe('specode.yaml');
      expect(doc.issues?.length).toBeGreaterThan(0);
      const t = run(bad, ['check']);
      expect(t.stderr).toContain('CONFIG_INVALID');
      expect(t.stderr).toContain('Fix:');
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });

  it('Object.prototype names are unknown commands: the same JSON USAGE error as `bogus`', () => {
    const bogus = errorReportSchema.parse(JSON.parse(run(repo, ['bogus', '--json']).stdout));
    for (const name of ['toString', 'constructor', '__proto__']) {
      const r = run(repo, [name, '--json']);
      expect(r.code).toBe(2);
      expect(r.stderr).toBe('');
      const doc = errorReportSchema.parse(JSON.parse(r.stdout));
      expect({ ...doc, error: '' }).toEqual({ ...bogus, error: '' });
      expect(doc.error).toContain(`"${name}"`);
    }
  });

  it('a leading --json makes a parse failure a JSON document; a --json after `evidence --` does not', () => {
    const r = run(repo, ['--json', 'check', '--unknown']);
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('');
    expect(errorReportSchema.parse(JSON.parse(r.stdout))).toMatchObject({ command: 'check', code: 'USAGE' });
    const child = run(repo, ['evidence', '--', 'node', '--json']);
    expect(child.code).toBe(2);
    expect(child.stdout).toBe('');
    expect(child.stderr).toContain('EVIDENCE_KIND_MISSING');
  });

  it('a command’s own error code survives into the JSON error document', () => {
    const r = run(repo, ['evidence', '--kind', 'tests', '--json']);
    expect(r.code).toBe(2);
    const doc = errorReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.code).toBe('EVIDENCE_COMMAND_MISSING');
    expect(doc.why.length).toBeGreaterThan(0);
    expect(doc.fix).toContain('specode evidence --kind tests -- ');
  });

  it('check / lock / card / ci: a missing or invalid --config is exactly one JSON error document naming that file', () => {
    writeFileSync(join(repo, 'bad.yaml'), 'version: 1\nmode: sometimes\nspecPaths: []\n');
    try {
      for (const command of ['check', 'lock', 'card', 'ci']) {
        const extra = command === 'card' || command === 'ci' ? ['--no-llm'] : [];
        for (const [config, code] of [['missing.yaml', 'CONFIG_NOT_FOUND'], ['bad.yaml', 'CONFIG_INVALID']] as const) {
          const r = run(repo, [command, '--json', '--config', config, ...extra]);
          expect(r.code, `${command} --config ${config}`).toBe(2);
          expect(r.stderr).toBe('');
          // JSON.parse of the whole stdout: one document, nothing before or after it.
          const doc = errorReportSchema.parse(JSON.parse(r.stdout));
          expect(doc).toMatchObject({ ok: false, command, code, file: config });
        }
      }
    } finally {
      rmSync(join(repo, 'bad.yaml'));
    }
  });

  it('outside a git repository errors with NOT_A_GIT_REPO (text and JSON)', () => {
    const d = mkdtempSync(join(tmpdir(), 'specode-e2e-nogit-'));
    try {
      writeFileSync(join(d, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      const r = run(d, ['check', '--json'], { GIT_CEILING_DIRECTORIES: tmpdir() });
      expect(r.code).toBe(2);
      expect(errorReportSchema.parse(JSON.parse(r.stdout)).code).toBe('NOT_A_GIT_REPO');
      const c = run(d, ['ci', '--no-llm'], { GIT_CEILING_DIRECTORIES: tmpdir() });
      expect(c.code).toBe(2);
      expect(c.stderr).toContain('NOT_A_GIT_REPO');
      expect(c.stderr).not.toContain('UNEXPECTED_ERROR');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});

describe('specode ci', () => {
  let repo: string;
  let baseSha: string;
  let headSha: string;
  let summary: string;
  beforeAll(() => {
    repo = newRepo('specode-e2e-ci-');
    baseSha = git(repo, ['rev-parse', 'HEAD']).trim();
    writeFileSync(join(repo, 'feature.ts'), 'export const f = 1;\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'feature']);
    headSha = git(repo, ['rev-parse', 'HEAD']).trim();
    summary = sidePath(repo, 'summary.md');
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  const pr = (base: string, head: string) => ({ pull_request: { number: 3, base: { sha: base }, head: { sha: head } } });

  it('runs without any Actions env (local): comment skipped, JSON matches the schema', () => {
    const r = run(repo, ['ci', '--no-llm', '--json']);
    expect(r.code).toBe(0);
    const doc = ciReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.comment).toBe('skipped');
    expect(doc.verdict).toBe('pass');
  });

  it('PR event without token/repo: certifies the PR head, writes the summary, warns COMMENT_SKIPPED', () => {
    writeFileSync(summary, '');
    const r = run(repo, ['ci', '--no-llm', '--json'], { GITHUB_EVENT_PATH: writeEvent(repo, pr(baseSha, headSha)), GITHUB_STEP_SUMMARY: summary });
    expect(r.code).toBe(0);
    const doc = ciReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.certifiedSha).toBe(headSha);
    expect(doc.baseRef).toBe(baseSha);
    expect(doc.warnings.map((w) => w.code)).toContain('COMMENT_SKIPPED');
    const md = readFileSync(summary, 'utf8');
    expect(md).toContain(`sha:${headSha}`);
    expect(md).toContain('| SHA discipline | verified |');
    expect(md).not.toContain('STALE');
  });

  it('SHA_MISMATCH fires when the checkout is not the PR head', () => {
    const other = 'f'.repeat(40);
    const r = run(repo, ['ci', '--no-llm', '--json'], { GITHUB_EVENT_PATH: writeEvent(repo, pr(baseSha, other)) });
    expect(r.code).toBe(1);
    const doc = ciReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.violations.map((v) => v.code)).toContain('SHA_MISMATCH');
  });

  it('accepts the synthetic PR merge commit (default actions/checkout ref)', () => {
    git(repo, ['checkout', '-q', '-b', 'mergeref', baseSha]);
    writeFileSync(join(repo, 'base-side.md'), 'x\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-qm', 'base moved']);
    const newBase = git(repo, ['rev-parse', 'HEAD']).trim();
    git(repo, ['merge', '-q', '--no-ff', '-m', 'merge', headSha]);
    try {
      const r = run(repo, ['ci', '--no-llm', '--json'], { GITHUB_EVENT_PATH: writeEvent(repo, pr(newBase, headSha)), GITHUB_STEP_SUMMARY: summary });
      expect(r.code).toBe(0);
      expect(ciReportSchema.parse(JSON.parse(r.stdout)).violations).toEqual([]);
      expect(readFileSync(summary, 'utf8')).toContain('verified (via PR merge commit)');
    } finally {
      git(repo, ['checkout', '-q', 'main']);
    }
  });

  it('shallow clone / missing base commit → GIT_HISTORY_MISSING with fetch-depth: 0', () => {
    const r = run(repo, ['ci', '--no-llm', '--json'], { GITHUB_EVENT_PATH: writeEvent(repo, pr('e'.repeat(40), headSha)) });
    expect(r.code).toBe(2);
    const doc = errorReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.code).toBe('GIT_HISTORY_MISSING');
    expect(doc.fix).toContain('fetch-depth: 0');
  });

  it('an explicit --base wins over the event base SHA', () => {
    const r = run(repo, ['ci', '--no-llm', '--json', '--base', baseSha], { GITHUB_EVENT_PATH: writeEvent(repo, pr('e'.repeat(40), headSha)) });
    expect(r.code).toBe(0);
    expect(ciReportSchema.parse(JSON.parse(r.stdout)).baseRef).toBe(baseSha);
  });

  it('a malformed or missing event payload is a coded error, not "unexpected error"', () => {
    const bad = run(repo, ['ci', '--no-llm'], { GITHUB_EVENT_PATH: writeEvent(repo, '{not json') });
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('EVENT_INVALID');
    const shape = run(repo, ['ci', '--no-llm', '--json'], { GITHUB_EVENT_PATH: writeEvent(repo, { pull_request: { number: 'x' } }) });
    expect(errorReportSchema.parse(JSON.parse(shape.stdout)).code).toBe('EVENT_INVALID');
    const missing = run(repo, ['ci', '--no-llm'], { GITHUB_EVENT_PATH: join(repo, 'nope.json') });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('EVENT_UNREADABLE');
  });

  it('GITHUB_STEP_SUMMARY pointing at a directory degrades to a warning; the verdict stands', () => {
    const r = run(repo, ['ci', '--no-llm', '--json'], { GITHUB_EVENT_PATH: writeEvent(repo, pr(baseSha, headSha)), GITHUB_STEP_SUMMARY: repo });
    expect(r.code).toBe(0);
    expect(ciReportSchema.parse(JSON.parse(r.stdout)).warnings.map((w) => w.code)).toContain('SUMMARY_WRITE_FAILED');
  });

  it('a failing comment post keeps the pipeline verdict and exit code (fetch stubbed, no network)', () => {
    const stub = sidePath(repo, 'nofetch.mjs');
    writeFileSync(stub, 'globalThis.fetch = async () => { throw new TypeError("fetch failed"); };\n');
    writeFileSync(summary, '');
    const r = run(
      repo,
      ['ci', '--no-llm', '--json'],
      { GITHUB_EVENT_PATH: writeEvent(repo, pr(baseSha, headSha)), GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', GITHUB_STEP_SUMMARY: summary },
      ['--import', pathToFileURL(stub).href],
    );
    expect(r.code).toBe(0);
    const doc = ciReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.comment).toBe('failed');
    expect(doc.verdict).toBe('pass');
    expect(doc.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['CARD_LOOKUP_FAILED', 'COMMENT_POST_FAILED']));
    expect(readFileSync(summary, 'utf8')).toContain(`sha:${headSha}`);
  });

  it('a non-"owner/repo" GITHUB_REPOSITORY never reaches the API', () => {
    const r = run(repo, ['ci', '--no-llm', '--json'], { GITHUB_EVENT_PATH: writeEvent(repo, pr(baseSha, headSha)), GITHUB_REPOSITORY: '/', GITHUB_TOKEN: 't' });
    expect(r.code).toBe(0);
    const doc = ciReportSchema.parse(JSON.parse(r.stdout));
    expect(doc.comment).toBe('skipped');
    expect(doc.warnings[0]?.message).toContain('GITHUB_REPOSITORY');
  });
});
