#!/usr/bin/env node
/** Portable single-file build: esbuild's JS API avoids shell quoting differences. */
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: true,
  charset: 'utf8',
  outfile: 'dist/cli.js',
  banner: {
    js: '#!/usr/bin/env node\nimport { createRequire } from "node:module";const require = createRequire(import.meta.url);',
  },
});
