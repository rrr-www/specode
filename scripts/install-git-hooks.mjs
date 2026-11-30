#!/usr/bin/env node
/** Install the repository's pre-push hygiene hook without changing git config. */
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const SOURCE = join(import.meta.dirname, 'git-hooks', 'pre-push');

async function git(cwd, args) {
  const result = await execFileAsync('git', args, { cwd, shell: false, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  return result.stdout;
}

async function main() {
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
  let configuredHooksPath = '';
  try {
    configuredHooksPath = (await git(root, ['config', '--get', 'core.hooksPath'])).trim();
  } catch {
    configuredHooksPath = '';
  }
  if (configuredHooksPath && isAbsolute(configuredHooksPath)) {
    const message = `core.hooksPath points to a shared absolute path: ${configuredHooksPath}. Fix: set a repository-relative core.hooksPath (for example .githooks) before installing the hook.`;
    if (args.values.json) console.log(JSON.stringify({ ok: false, code: 'GIT_HOOK_SHARED_PATH', error: message }, null, 2));
    else console.error(`GIT_HOOK_SHARED_PATH ${message}`);
    process.exit(1);
  }
  let hookPath;
  try {
    hookPath = (await git(root, ['rev-parse', '--git-path', 'hooks/pre-push'])).trim();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const message = `not a git worktree: ${root}: ${detail}`;
    if (args.values.json) console.log(JSON.stringify({ ok: false, code: 'GIT_HOOK_NOT_REPO', error: message }, null, 2));
    else console.error(`GIT_HOOK_NOT_REPO ${message}`);
    process.exit(1);
  }
  const dest = isAbsolute(hookPath) ? hookPath : resolve(root, hookPath);
  const display = (relative(root, dest) || dest).replaceAll('\\', '/');
  if (existsSync(dest) && readFileSync(dest, 'utf8') !== readFileSync(SOURCE, 'utf8') && !args.values.force) {
    const error = `${display} already exists and differs; rerun with --force after reviewing it`;
    if (args.values.json) console.log(JSON.stringify({ ok: false, code: 'GIT_HOOK_EXISTS', error }, null, 2));
    else console.error(`GIT_HOOK_EXISTS ${error}`);
    process.exit(1);
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(SOURCE, dest);
  chmodSync(dest, 0o755);
  const result = { ok: true, hook: display };
  if (args.values.json) console.log(JSON.stringify(result, null, 2));
  else console.log(`✓ installed ${display}`);
}

await main();
