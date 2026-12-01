#!/usr/bin/env node
/** Portable postbuild: POSIX executables get their mode without a shell-only chmod command. */
import { chmodSync, cpSync } from 'node:fs';

// Templates stay out of the bundle: src/templates-data.ts resolves them next
// to dist/cli.js, so the data dir is copied alongside it.
cpSync('src/templates', 'dist/templates', { recursive: true, filter: (s) => !s.endsWith('.ts') });
if (process.platform !== 'win32') chmodSync('dist/cli.js', 0o755);
await import('./check-bundle-size.mjs');
