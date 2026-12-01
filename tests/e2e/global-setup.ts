/** Build the real bundle before e2e tests, and again before watch-mode reruns. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..');
const CLI = join(ROOT, 'dist', 'cli.js');
/** Exit code nothing the real CLI emits, so a rerun against the stub can never pass. */
const STUB_EXIT = 97;

export interface WatchSpec {
  readonly project: WatchProject;
}

export interface WatchProject {
  readonly vitest: { readonly logger: { printError(error: unknown): void } };
  onTestsRerun(cb: (specs: readonly WatchSpec[]) => void | Promise<void>): void;
}

function buildCli(): void {
  // postbuild copies the templates init deploys next to the bundle; without
  // them every `init` in a fresh checkout dies with UNEXPECTED_ERROR. npm's
  // own `build` lifecycle runs it automatically — this direct invocation does not.
  for (const script of ['build.mjs', 'postbuild.mjs']) {
    execFileSync(process.execPath, [join(ROOT, 'scripts', script)], {
      cwd: ROOT,
      shell: false,
      stdio: 'inherit',
    });
  }
}

/** Replace the bundle with a stub that fails every run: a stale CLI must never pass a rerun. */
function failCli(): void {
  mkdirSync(dirname(CLI), { recursive: true });
  writeFileSync(CLI, `process.stderr.write('e2e rebuild failed; dist/cli.js is a failure stub\\n');\nprocess.exit(${STUB_EXIT});\n`);
}

export default function setup(project: WatchProject, build: () => void = buildCli, fail: () => void = failCli): void {
  build();
  project.onTestsRerun((specs) => {
    if (!specs.some((spec) => spec.project === project)) return;
    try {
      build();
    } catch (error) {
      project.vitest.logger.printError(error);
      fail();
    }
  });
}
