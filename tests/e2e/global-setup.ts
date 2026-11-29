/** Build the real bundle before e2e tests, and again before watch-mode reruns. */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

const ROOT = join(import.meta.dirname, '..', '..');

function buildCli(): void {
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs')], {
    cwd: ROOT,
    shell: false,
    stdio: 'inherit',
  });
}

export default function setup(project: TestProject): void {
  buildCli();
  project.onTestsRerun((specs) => {
    if (specs.some((spec) => spec.project === project)) buildCli();
  });
}
