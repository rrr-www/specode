#!/usr/bin/env node
/** Enforce the <560KB single-file bundle budget. */
import { statSync } from 'node:fs';

const LIMIT = 560 * 1024;
const size = statSync('dist/cli.js').size;
if (size >= LIMIT) {
  console.error(`✖ dist/cli.js is ${(size / 1024).toFixed(1)}KB — exceeds the 560KB budget`);
  process.exit(1);
}
console.log(`✓ dist/cli.js ${(size / 1024).toFixed(1)}KB (< 560KB)`);
