/** Build the real bundle before e2e tests, and again before watch-mode reruns. */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');

export interface WatchSpec {
  readonly project: WatchProject;
}

export interface WatchProject {
  readonly vitest: { readonly logger: { printError(error: unknown): void } };
  onTestsRerun(cb: (specs: readonly WatchSpec[]) => void | Promise<void>): void;
}

function buildCli(): void {
  execFileSync(process.execPath, [join(ROOT, 'scripts', 'build.mjs')], {
    cwd: ROOT,
    shell: false,
    stdio: 'inherit',
  });
}

export default function setup(project: WatchProject, build: () => void = buildCli): void {
  build();
  project.onTestsRerun((specs) => {
    if (!specs.some((spec) => spec.project === project)) return;
    try {
      build();
    } catch (error) {
      project.vitest.logger.printError(error);
    }
  });
}
