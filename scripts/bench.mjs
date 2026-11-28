#!/usr/bin/env node
/**
 * Performance benchmark: `specode check` on a synthetic repo with
 * 100 changed files / ~10,000 added diff lines. Reports min/p50/p95/max
 * over RUNS samples (nearest-rank percentiles — with 40 samples p95 is the
 * 38th fastest run, not the maximum). Budget: p95 < 200ms end-to-end
 * (includes node + git startup).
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
const P95_BUDGET_MS = 200;

if (!existsSync(CLI)) {
  console.error('dist/cli.js missing — run `npm run build` first');
  process.exit(2);
}

const repo = mkdtempSync(join(tmpdir(), 'specode-bench-'));
const git = (args) => execFileSync('git', args, { cwd: repo, shell: false, encoding: 'utf8' });
const run = (args) =>
  spawnSync('node', [CLI, ...args], { cwd: repo, shell: false, encoding: 'utf8' });

try {
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'bench@specode.dev']);
  git(['config', 'user.name', 'bench']);
  run(['init', '--greenfield']);
  mkdirSync(join(repo, 'tests', 'specs'), { recursive: true });
  writeFileSync(join(repo, 'tests', 'specs', 'bench.spec.ts'), 'it("x", () => {});\n');
  mkdirSync(join(repo, 'src'), { recursive: true });
  for (let i = 0; i < FILE_COUNT; i++) {
    writeFileSync(join(repo, 'src', `f${i}.ts`), `export const f${i} = 0;\n`);
  }
  git(['add', '-A']);
  git(['commit', '-qm', 'bench base']);
  run(['lock']);

  // Mutate all 100 files: ~100 added lines each ≈ 10,000 added diff lines.
  for (let i = 0; i < FILE_COUNT; i++) {
    const lines = Array.from({ length: LINES_PER_FILE }, (_, j) => `export const f${i}_${j} = ${j};`);
    writeFileSync(join(repo, 'src', `f${i}.ts`), `export const f${i} = 0;\n${lines.join('\n')}\n`);
  }

  const times = [];
  run(['check']); // warmup: OS/fs/git caches
  for (let r = 0; r < RUNS; r++) {
    const t0 = performance.now();
    const res = run(['check']);
    times.push(performance.now() - t0);
    if (res.status === 2) {
      console.error('check errored:', res.stderr.slice(0, 400));
      process.exit(2);
    }
  }
  times.sort((a, b) => a - b);
  // Nearest-rank percentile: the smallest sample with at least q of all samples at or below it.
  const p = (q) => times[Math.min(times.length - 1, Math.max(0, Math.ceil(q * times.length) - 1))];
  const report = {
    files: FILE_COUNT,
    addedLines: FILE_COUNT * LINES_PER_FILE,
    runs: RUNS,
    minMs: Math.round(times[0]),
    p50Ms: Math.round(p(0.5)),
    p95Ms: Math.round(p(0.95)),
    maxMs: Math.round(times[times.length - 1]),
  };
  console.log(JSON.stringify(report, null, 2));
  if (report.p95Ms >= P95_BUDGET_MS) {
    console.error(`✖ p95 ${report.p95Ms}ms exceeds the ${P95_BUDGET_MS}ms budget`);
    process.exit(1);
  }
  console.log(`✓ p95 ${report.p95Ms}ms < ${P95_BUDGET_MS}ms budget`);
} finally {
  rmSync(repo, { recursive: true, force: true });
}
