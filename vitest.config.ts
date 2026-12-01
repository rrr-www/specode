import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.spec.ts', 'tests/*.test.ts', 'tests/!(e2e|arch)/**/*.test.ts'],
    // Most spec files spawn real git/node processes, so wall time inflates
    // under a loaded runner: they get a wide timeout while the pure-logic
    // arch tests keep the tight one, where a 30s overrun means a real hang.
    testTimeout: 120_000,
    // Cleanup hooks retry rmSync on Windows EBUSY/EPERM (~10s per directory,
    // serial); the 10s hook default could cut a multi-directory afterEach off.
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'default',
          include: ['tests/**/*.spec.ts', 'tests/*.test.ts', 'tests/!(e2e|arch)/**/*.test.ts'],
        },
      },
      {
        // extends: false — an inheriting project's `include` unions with the
        // root include instead of narrowing it, which would double-run the
        // whole suite under this project too.
        extends: false,
        test: {
          name: 'arch',
          include: ['tests/arch/**/*.test.ts'],
          testTimeout: 30_000,
        },
      },
      {
        extends: false,
        test: {
          name: 'e2e',
          include: ['tests/e2e/**/*.test.ts'],
          globalSetup: './tests/e2e/global-setup.ts',
          testTimeout: 30_000,
          env: { SPECODE_LANG: 'en' },
        },
      },
    ],
    // Output language is fixed to English so a developer's OS locale (LANG=ja_JP…)
    // never changes what the English assertions see; Japanese specs opt in explicitly.
    env: { SPECODE_LANG: 'en' },
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/index.ts'],
      reporter: ['text', 'json-summary'],
      thresholds: {
        lines: 95,
        branches: 90,
        functions: 90,
        statements: 95,
        'src/domain/**': {
          lines: 95,
          branches: 95,
          functions: 95,
          statements: 95,
        },
      },
    },
  },
});
