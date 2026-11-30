#!/usr/bin/env node
/** Portable postbuild: POSIX executables get their mode without a shell-only chmod command. */
import { chmodSync } from 'node:fs';

if (process.platform !== 'win32') chmodSync('dist/cli.js', 0o755);
await import('./check-bundle-size.mjs');
