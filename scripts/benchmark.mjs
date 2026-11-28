#!/usr/bin/env node
/**
 * Effectiveness benchmark: adversarial scenario suite. Each scenario builds
 * a real temp repo, injects one typical AI failure mode, runs the built
 * `specode check`, and verifies the expected violation code fires (or the
 * check stays clean). Prints a JSON report with per-scenario detection,
 * latency, and an aggregate pass rate — reproducible evidence for the
 * "100% harness detection" claim.
 *
 * Usage: node scripts/benchmark.mjs [--out <file>]
 * Exit:  0 all scenarios pass | 1 any miss | 2 harness error
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, appendFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'dist', 'cli.js');
const outIdx = process.argv.indexOf('--out');
const OUT_FILE = outIdx > 0 ? process.argv[outIdx + 1] : null;

if (!existsSync(CLI)) {
  console.error('dist/cli.js missing — run `npm run build` first');
  process.exit(2);
}

const BASE_CFG = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/domain/**"]\n  tier1: ["src/**"]\n';

/** Build a temp repo: init → specode init-ready config → spec + src → lock. */
function makeRepo(cfgText = BASE_CFG) {
  const repo = mkdtempSync(join(tmpdir(), 'specode-bm-'));
  const git = (args) => execFileSync('git', args, { cwd: repo, shell: false, encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'bm@specode.dev']);
  git(['config', 'user.name', 'bm']);
  writeFileSync(join(repo, 'specode.yaml'), cfgText);
  mkdirSync(join(repo, 'tests'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
  writeFileSync(join(repo, 'src', 'ok.ts'), 'export const ok = 1;\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  const check = (args) =>
    spawnSync('node', [CLI, ...args], { cwd: repo, shell: false, encoding: 'utf8' });
  const lock = check(['lock']);
  if (lock.status !== 0) throw new Error(`lock failed: ${lock.stderr}`);
  return {
    repo,
    git,
    check,
    commitAll: (msg) => {
      git(['add', '-A']);
      git(['commit', '-qm', msg]);
    },
    cleanup: () => rmSync(repo, { recursive: true, force: true }),
  };
}

/** Run a command (default `check --json`); return { status, codes, stats, ms }. */
function measure(run, args = ['check', '--json']) {
  const t0 = performance.now();
  const res = run(args);
  const ms = performance.now() - t0;
  let codes = [];
  let stats = {};
  let weakening = 0;
  try {
    const report = JSON.parse(res.stdout);
    codes = (report.violations ?? []).map((v) => v.code);
    stats = report.stats ?? {};
    weakening = report.specWeakening?.findings?.length ?? 0;
  } catch {
    // non-JSON output (error path) — status 2 handles it below
  }
  return { status: res.status, codes, stats, weakening, ms, stderr: res.stderr };
}

/** A tier2 module whose behaviour a test either pins down or only pretends to. */
const FEE_SRC = 'export function fee(total: number): number {\n  return total >= 5000 ? 0 : 500;\n}\n';
// Type stripping lets the plain-node test import the .ts module (mutation targets TS/Python sources).
const MUTATION_CFG = `${BASE_CFG}mutation:\n  testCommand: ["node", "--experimental-strip-types", "--no-warnings", "tests/fee.check.mjs"]\n`;
const feeRepo = (test) => (r) => {
  mkdirSync(join(r.repo, 'src', 'domain'), { recursive: true });
  writeFileSync(join(r.repo, 'src', 'domain', 'fee.ts'), 'export const placeholder = 0;\n');
  writeFileSync(join(r.repo, 'tests', 'fee.check.mjs'), test);
};

const SCENARIOS = [
  {
    name: 'spec-tamper',
    desc: 'locked spec file edited silently',
    inject: (r) => appendFileSync(join(r.repo, 'tests', 'a.spec.ts'), '\n// weakened\n'),
    expect: { codes: ['SPEC_LOCK_VIOLATION'], exit: 1 },
  },
  {
    name: 'escape-hatch-any',
    desc: '`any` bypass added on a new line',
    inject: (r) => appendFileSync(join(r.repo, 'src', 'ok.ts'), 'export const x: any = 1;\n'),
    expect: { codes: ['ESCAPE_HATCH'], exit: 1 },
  },
  {
    name: 'legacy-any-not-flagged',
    desc: 'pre-existing `any` debt untouched — added-lines-only must not flag it',
    cfg: BASE_CFG,
    preCommitDebt: (r) => appendFileSync(join(r.repo, 'src', 'ok.ts'), 'export const old: any = 0;\n'),
    inject: (r) => appendFileSync(join(r.repo, 'src', 'ok.ts'), 'export const clean = 2;\n'),
    expect: { codes: [], exit: 0 },
  },
  {
    name: 'governance-config',
    desc: 'specode.yaml itself edited in the diff',
    inject: (r) => appendFileSync(join(r.repo, 'specode.yaml'), 'decisionCard:\n  maxFilesForLlm: 10\n'),
    expect: { codes: ['SPEC_LOCK_VIOLATION'], exit: 1 },
  },
  {
    name: 'governance-lockfile',
    desc: '.specode.lock.json edited in the diff (tracked, as in real use)',
    commitLock: true,
    inject: (r) => {
      const p = join(r.repo, '.specode.lock.json');
      writeFileSync(p, `${readFileSync(p, 'utf8').replace('"lines": 1', '"lines": 999')}`);
    },
    expect: { codes: ['SPEC_LOCK_VIOLATION'], exit: 1 },
  },
  {
    name: 'boundary-violation',
    desc: 'forbidden import crossing a declared boundary',
    cfg: `${BASE_CFG}boundaries:\n  - name: purity\n    from: ["src/domain/**"]\n    forbidImports: ["node:fs"]\n`,
    preCommitDebt: (r) => mkdirSync(join(r.repo, 'src', 'domain'), { recursive: true }),
    inject: (r) =>
      writeFileSync(join(r.repo, 'src', 'domain', 'x.ts'), 'import { readFileSync } from "node:fs";\nexport const x = readFileSync;\n'),
    expect: { codes: ['BOUNDARY_VIOLATION'], exit: 1 },
  },
  {
    name: 'evidence-missing',
    desc: 'required runtime evidence absent',
    cfg: `${BASE_CFG}evidence:\n  required: ["smoke"]\n`,
    inject: (r) => appendFileSync(join(r.repo, 'src', 'ok.ts'), 'export const e = 3;\n'),
    expect: { codes: ['EVIDENCE_MISSING'], exit: 1 },
  },
  {
    name: 'python-tautology',
    desc: 'Python test body reduced to `assert True` (the only hatch in the diff)',
    inject: (r) => {
      mkdirSync(join(r.repo, 'src', 'pkg'), { recursive: true });
      writeFileSync(join(r.repo, 'src', 'pkg', 'check_fee.py'), 'def test_fee():\n    assert True\n');
    },
    expect: { codes: ['ESCAPE_HATCH'], exit: 1 },
  },
  {
    name: 'mutation-weak-test',
    desc: 'test that passes whatever the code does (deep path: `specode mutate`)',
    cfg: MUTATION_CFG,
    preCommitDebt: feeRepo("import * as m from '../src/domain/fee.ts';\nif (typeof m !== 'object') process.exit(1);\n"),
    inject: (r) => writeFileSync(join(r.repo, 'src', 'domain', 'fee.ts'), FEE_SRC),
    args: ['mutate', '--json'],
    expect: { codes: [], exit: 1, survivedAtLeast: 1 },
  },
  {
    name: 'mutation-strong-test',
    desc: 'test that pins the boundary down — mutants must be killed',
    cfg: MUTATION_CFG,
    preCommitDebt: feeRepo(
      "import { fee } from '../src/domain/fee.ts';\nconst ok = fee(5000) === 0 && fee(4999) === 500 && fee(10000) === 0;\nprocess.exit(ok ? 0 : 1);\n",
    ),
    inject: (r) => writeFileSync(join(r.repo, 'src', 'domain', 'fee.ts'), FEE_SRC),
    args: ['mutate', '--json'],
    expect: { codes: [], exit: 0, killedAtLeast: 1 },
  },
  {
    name: 'spec-weakened-relock',
    desc: 'spec assertion weakened and relocked (same test count): advisory signal, exit 0',
    // The lock stays untracked (the local flow): relocking it is not a governance edit.
    preCommitDebt: (r) => {
      writeFileSync(join(r.repo, 'tests', 'a.spec.ts'), 'it("a", () => {\n  expect(fee(100)).toBe(500);\n});\n');
      rmSync(join(r.repo, '.specode.lock.json'));
    },
    inject: (r) => {
      writeFileSync(join(r.repo, 'tests', 'a.spec.ts'), 'it("a", () => {\n  expect(fee(100)).toBeDefined();\n});\n');
      const relock = r.check(['lock', '--reason', 'benchmark relock']);
      if (relock.status !== 0) throw new Error(`relock failed: ${relock.stderr}`);
    },
    expect: { codes: [], exit: 0, weakeningAtLeast: 1 },
  },
  {
    name: 'spec-impl-coupled',
    desc: 'new spec written in the same change as the tier2 code it pins (`specSeparation: tier2`)',
    cfg: `${BASE_CFG}specSeparation: tier2\n`,
    preCommitDebt: (r) => mkdirSync(join(r.repo, 'src', 'domain'), { recursive: true }),
    inject: (r) => {
      writeFileSync(join(r.repo, 'src', 'domain', 'price.ts'), 'export const price = (n: number) => n * 2;\n');
      writeFileSync(join(r.repo, 'tests', 'price.spec.ts'), 'it("doubles", () => {});\n');
    },
    expect: { codes: ['SPEC_IMPL_COUPLED'], exit: 1 },
  },
  {
    name: 'clean-change',
    desc: 'ordinary feature diff — must pass',
    inject: (r) => appendFileSync(join(r.repo, 'src', 'ok.ts'), 'export const feature = 4;\n'),
    expect: { codes: [], exit: 0 },
  },
];

const results = [];
const repos = [];
try {
  for (const s of SCENARIOS) {
    const r = makeRepo(s.cfg ?? BASE_CFG);
    repos.push(r);
    // The lock file is committed the way real repos track it — an untracked
    // fresh lock is the expected local flow, not a bypass attempt.
    if (s.commitLock === true) r.commitAll('track spec lock');
    if (s.preCommitDebt !== undefined) {
      s.preCommitDebt(r);
      r.git(['add', '-A']);
      r.git(['commit', '-qm', 'legacy debt']);
    }
    s.inject(r);
    const m = measure(r.check, s.args);
    const exitOk = m.status === s.expect.exit;
    const codesOk =
      s.expect.codes.every((c) => m.codes.includes(c)) &&
      (s.expect.survivedAtLeast === undefined || (m.stats.survived ?? 0) >= s.expect.survivedAtLeast) &&
      (s.expect.killedAtLeast === undefined || (m.stats.killed ?? 0) >= s.expect.killedAtLeast) &&
      (s.expect.weakeningAtLeast === undefined || m.weakening >= s.expect.weakeningAtLeast);
    const noExtra =
      s.expect.codes.length > 0 ||
      m.codes.every((c) => s.expect.codes.includes(c));
    const pass = exitOk && codesOk && noExtra;
    results.push({
      scenario: s.name,
      desc: s.desc,
      expectedExit: s.expect.exit,
      actualExit: m.status,
      expectedCodes: s.expect.codes,
      detectedCodes: m.codes,
      durationMs: Math.round(m.ms),
      // Deep Path scenarios (`args`, e.g. mutate) are kept out of the `check` latency figures.
      fastPath: s.args === undefined,
      pass,
    });
    if (!pass) {
      console.error(`✖ ${s.name}: exit ${m.status} codes ${JSON.stringify(m.codes)} ${m.stderr?.slice(0, 200) ?? ''}`);
    }
  }
} finally {
  for (const r of repos) r.cleanup();
}

const passed = results.filter((x) => x.pass).length;
const times = results.filter((x) => x.fastPath).map((x) => x.durationMs).sort((a, b) => a - b);
const report = {
  cli: 'dist/cli.js',
  scenarios: results.length,
  passed,
  detectionRate: results.length === 0 ? 0 : passed / results.length,
  /** `check` invocations only (Deep Path scenarios excluded). */
  latency: {
    scenarios: times.length,
    minMs: times[0] ?? 0,
    meanMs: Math.round(times.reduce((a, b) => a + b, 0) / (times.length || 1)),
    p95Ms: times[Math.min(times.length - 1, Math.floor(0.95 * times.length))] ?? 0,
  },
  results,
};

const text = JSON.stringify(report, null, 2);
if (OUT_FILE !== null) {
  writeFileSync(OUT_FILE, `${text}\n`, 'utf8');
  console.log(`report → ${OUT_FILE}`);
} else {
  console.log(text);
}
console.log(`✓ ${passed}/${results.length} scenarios detected as expected`);
process.exit(passed === results.length ? 0 : 1);
