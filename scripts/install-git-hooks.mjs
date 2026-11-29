#!/usr/bin/env node
/** Install the repository's pre-push hygiene hook without changing git config. */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const SOURCE = join(import.meta.dirname, 'git-hooks', 'pre-push');
const DEST = join('.git', 'hooks', 'pre-push');

function main() {
  const args = parseArgs({
    options: {
      cwd: { type: 'string', default: process.cwd() },
      force: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
  });
  if (args.values.help) {
    console.log('Usage: node scripts/install-git-hooks.mjs [--cwd <dir>] [--force] [--json]');
    return;
  }
  const root = resolve(args.values.cwd);
  const dest = join(root, DEST);
  if (!existsSync(join(root, '.git'))) {
    const error = `not a git worktree: ${root}`;
    if (args.values.json) console.log(JSON.stringify({ ok: false, code: 'GIT_HOOK_NOT_REPO', error }, null, 2));
    else console.error(`GIT_HOOK_NOT_REPO ${error}`);
    process.exit(1);
  }
  if (existsSync(dest) && readFileSync(dest, 'utf8') !== readFileSync(SOURCE, 'utf8') && !args.values.force) {
    const error = '.git/hooks/pre-push already exists and differs; rerun with --force after reviewing it';
    if (args.values.json) console.log(JSON.stringify({ ok: false, code: 'GIT_HOOK_EXISTS', error }, null, 2));
    else console.error(`GIT_HOOK_EXISTS ${error}`);
    process.exit(1);
  }
  mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
  copyFileSync(SOURCE, dest);
  chmodSync(dest, 0o755);
  const result = { ok: true, hook: DEST };
  if (args.values.json) console.log(JSON.stringify(result, null, 2));
  else console.log(`✓ installed ${DEST}`);
}

main();
