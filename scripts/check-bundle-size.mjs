#!/usr/bin/env node
/** Enforce the <600KB single-file bundle budget. */
import { statSync } from 'node:fs';

const LIMIT = 600 * 1024;
const size = statSync('dist/cli.js').size;
if (size >= LIMIT) {
  console.error(`✖ dist/cli.js is ${(size / 1024).toFixed(1)}KB — exceeds the 600KB budget`);
  process.exit(1);
}
console.log(`✓ dist/cli.js ${(size / 1024).toFixed(1)}KB (< 600KB)`);
