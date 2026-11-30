#!/usr/bin/env node
/**
 * Performance benchmark: `specode check` on a synthetic repo with
 * 100 changed files / ~10,000 added diff lines. Reports min/p50/p95/max
 * over RUNS samples (nearest-rank percentiles — with 40 samples p95 is the
 * 38th fastest run, not the maximum). Budget: p95 < 200ms end-to-end
 * (includes node + git startup).
 *
 * The absolute budget assumes a healthy machine. Under a loaded runner a
 * bare process spawn can cost hundreds of ms by itself, so the pass/fail
 * bound is calibrated by the ambient floor: a clean-tree `check` (same
 * pipeline, same git spawns, no diff work) sampled before AND after the
 * dirty phase, bracketing load drift. The gate is then
 *   dirtyP95 <= max(200ms, ambientP95 + 150ms)
 * i.e. the tool must still be near its 200ms budget on a normal machine,
 * and must never add more than ~150ms of scan work over its own floor on
 * a contended one. A genuinely slower pipeline trips the bound either way.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'dist', 'cli.js');
const FILE_COUNT = 100;
const LINES_PER_FILE = 100;
const RUNS = Number(process.env.BENCH_RUNS ?? 40);
const BASELINE_RUNS = 12;
const P95_BUDGET_MS = 200;
const WORK_BUDGET_MS = 150;

if (!existsSync(CLI)) {
  console.error('dist/cli.js missing — run `npm run build` first');
  process.exit(2);
}

const repo = mkdtempSync(join(tmpdir(), 'specode-bench-'));
const git = (args) => execFileSync('git', args, { cwd: repo, shell: false, encoding: 'utf8' });
const run = (args) =>
  spawnSync('node', [CLI, ...args], { cwd: repo, shell: false, encoding: 'utf8' });

const sample = (n) => {
  const times = [];
  for (let r = 0; r < n; r++) {
    const t0 = performance.now();
    const res = run(['check']);
    times.push(performance.now() - t0);
    if (res.status === 2) {
      console.error('check errored:', res.stderr.slice(0, 400));
      process.exit(2);
    }
  }
  times.sort((a, b) => a - b);
  return times;
};
// Nearest-rank percentile: the smallest sample with at least q of all samples at or below it.
const p = (times, q) => times[Math.min(times.length - 1, Math.max(0, Math.ceil(q * times.length) - 1))];

try {
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'bench@specode.dev']);
  git(['config', 'user.name', 'bench']);
  mkdirSync(join(repo, 'tests', 'specs'), { recursive: true });
  writeFileSync(join(repo, 'tests', 'specs', 'bench.spec.ts'), 'it("x", () => {});\n');
  run(['init', '--greenfield']);
  mkdirSync(join(repo, 'src'), { recursive: true });
  for (let i = 0; i < FILE_COUNT; i++) {
    writeFileSync(join(repo, 'src', `f${i}.ts`), `export const f${i} = 0;\n`);
  }
  git(['add', '-A']);
  git(['commit', '-qm', 'bench base']);
  run(['lock']);

  run(['check']); // warmup: OS/fs/git caches
  const cleanA = sample(BASELINE_RUNS);

  // Mutate all 100 files: ~100 added lines each ≈ 10,000 added diff lines.
  for (let i = 0; i < FILE_COUNT; i++) {
    const lines = Array.from({ length: LINES_PER_FILE }, (_, j) => `export const f${i}_${j} = ${j};`);
    writeFileSync(join(repo, 'src', `f${i}.ts`), `export const f${i} = 0;\n${lines.join('\n')}\n`);
  }

  const times = sample(RUNS);

  git(['checkout', '--', '.']);
  const cleanB = sample(BASELINE_RUNS);

  // The ambient floor is the WORSE of the two clean phases: when the load
  // rose mid-run, only the higher floor can explain a slow dirty phase.
  const ambientP95 = Math.max(p(cleanA, 0.95), p(cleanB, 0.95));
  const bound = Math.max(P95_BUDGET_MS, ambientP95 + WORK_BUDGET_MS);

  const report = {
    files: FILE_COUNT,
    addedLines: FILE_COUNT * LINES_PER_FILE,
    runs: RUNS,
    minMs: Math.round(times[0]),
    p50Ms: Math.round(p(times, 0.5)),
    p95Ms: Math.round(p(times, 0.95)),
    maxMs: Math.round(times[times.length - 1]),
    ambientP95Ms: Math.round(ambientP95),
    boundMs: Math.round(bound),
  };
  console.log(JSON.stringify(report, null, 2));
  if (report.p95Ms >= bound) {
    console.error(`✖ p95 ${report.p95Ms}ms exceeds the bound ${report.boundMs}ms (budget ${P95_BUDGET_MS}ms, ambient floor ${report.ambientP95Ms}ms)`);
    process.exit(1);
  }
  console.log(`✓ p95 ${report.p95Ms}ms < ${report.boundMs}ms bound (ambient floor ${report.ambientP95Ms}ms)`);
} finally {
  rmSync(repo, { recursive: true, force: true });
}
