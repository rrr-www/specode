/**
 * Command runner adapter: fixed-argv spawn only (shell: false).
 * Returns a typed result instead of throwing so callers can classify how
 * the run ended. On POSIX the command runs in its own process group so a
 * timeout (or output overflow) kills the whole tree — `npm test` → node
 * grandchildren included — and any stragglers left behind when the direct
 * child exits are reaped too, so they cannot overlap the next run. Because
 * the group does not receive the terminal's Ctrl-C, live groups are killed
 * when specode gets SIGINT/SIGTERM/SIGHUP or exits.
 * A process that left the group (`setsid`) cannot be killed, but it cannot
 * hold the run open either: once the child has exited or been killed, the
 * pipes are abandoned after a short grace period.
 * The command is usually PR-controlled code (a test suite), so it does not
 * inherit specode's secrets or any variable named like one — see `childEnv`.
 */

import { spawn } from 'node:child_process';

/** How the run ended. Additive companion to `exitCode` / `timedOut`. */
export type RunTermination = 'exit' | 'timeout' | 'signal' | 'spawn_error' | 'max_buffer';

export interface RunResult {
  /** Process exit code; null when killed by a signal, timed out, or spawn failed. */
  readonly exitCode: number | null;
  /** True only when OUR timeout fired (never inferred from the kill signal). */
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly termination: RunTermination;
  /** Signal that ended the process (termination 'signal'), else null. */
  readonly signal: string | null;
  /** Spawn error code such as ENOENT / EACCES (termination 'spawn_error'). */
  readonly spawnError?: string;
}

export interface RunOptions {
  readonly cwd: string;
  readonly timeoutMs: number;
  /** Extra variables, applied as given on top of the filtered parent environment. */
  readonly env?: Record<string, string | undefined>;
  /** Per-stream output cap in bytes (default 32 MiB); exceeding it kills the run. */
  readonly maxBufferBytes?: number;
}

const DEFAULT_MAX_BUFFER = 32 * 1024 * 1024;
const POSIX = process.platform !== 'win32';
/** How long 'close' may lag behind the child's exit / our kill before the pipes are dropped. */
const PIPE_GRACE_MS = 250;

/**
 * Tokens / API keys specode reads — the codespec-era names stay secret too:
 * a key left in the environment from before the upgrade never leaks into a
 * test command unless SPECODE_PASS_ENV (or its legacy name) allows it.
 */
export const SECRET_ENV_NAMES: ReadonlySet<string> = new Set([
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'ACTIONS_RUNTIME_TOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  'SPECODE_LLM_API_KEY',
  'CODESPEC_LLM_API_KEY',
  'SPECODE_PUSH_TOKEN',
  'CODESPEC_PUSH_TOKEN',
]);

/**
 * Name parts that mark any other variable as a secret (`NPM_TOKEN`,
 * `AWS_SECRET_ACCESS_KEY`, `DB_PASSWORD`, `NPM_CONFIG__AUTH`, …). Names are
 * split on `_`; `PWD` and `SPECODE_PASS_ENV` contain no such part.
 */
const SECRET_NAME_PARTS: ReadonlySet<string> = new Set([
  'TOKEN', 'TOKENS', 'SECRET', 'SECRETS', 'KEY', 'KEYS', 'APIKEY', 'PASSWORD', 'PASSWORDS',
  'PASSWD', 'PASSPHRASE', 'CREDENTIAL', 'CREDENTIALS', 'AUTH', 'PAT',
]);

/** Suffixes caught without an underscore (`GITHUBTOKEN`, `MYAPIKEY`); bare `KEY` would hit `MONKEY`. */
const SECRET_NAME_SUFFIXES: readonly string[] = ['TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'APIKEY', 'ACCESSKEY', 'PRIVATEKEY'];

/**
 * Env-injected git config (how `actions/checkout` hands credentials to a
 * job): `GIT_CONFIG_KEY_<n>` holds a config NAME that can embed a credentialed
 * URL (`url.https://token@host/.insteadOf`), `GIT_CONFIG_VALUE_<n>` can carry
 * e.g. the base64 `http.*.extraheader` token, and `GIT_CONFIG_PARAMETERS`
 * packs name/value pairs into one variable. The whole family is withheld as
 * one unit — a `GIT_CONFIG_COUNT` orphaned from its keys makes git die on
 * `missing config key` anyway. Path/flag names (`GIT_CONFIG_NOSYSTEM`,
 * `GIT_CONFIG_GLOBAL`, …) are not part of this channel and stay plain.
 */
const GIT_CONFIG_ENV_NAME = /^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/;

/** Whether a variable is withheld from child commands by default (case-insensitive). */
export function isSecretEnvName(name: string): boolean {
  const upper = name.toUpperCase();
  if (SECRET_ENV_NAMES.has(upper)) return true;
  if (GIT_CONFIG_ENV_NAME.test(upper)) return true;
  if (upper.split('_').some((part) => SECRET_NAME_PARTS.has(part))) return true;
  return SECRET_NAME_SUFFIXES.some((suffix) => upper.endsWith(suffix));
}

/** Parse SPECODE_PASS_ENV: comma-separated variable names (trimmed, upper-cased, blanks ignored). */
export function parsePassEnv(raw: string | undefined): ReadonlySet<string> {
  return new Set((raw ?? '').split(',').map((n) => n.trim().toUpperCase()).filter((n) => n !== ''));
}

/**
 * Environment for a child command (pure): `env` minus every secret
 * (`isSecretEnvName`) that `env.SPECODE_PASS_ENV` does not allow. Names
 * compare case-insensitively (Windows); other variables are returned untouched.
 */
export function childEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const allowed = parsePassEnv(env['SPECODE_PASS_ENV'] ?? env['CODESPEC_PASS_ENV']);
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !isSecretEnvName(name) || allowed.has(name.toUpperCase())),
  );
}

function killTree(pid: number | undefined, fallback: () => void): void {
  if (pid === undefined) return;
  try {
    if (POSIX) process.kill(-pid, 'SIGKILL');
    else fallback();
  } catch {
    // ESRCH: group already gone.
  }
}

/**
 * Children still running, by pid. A detached group does not get the
 * terminal's Ctrl-C, so specode must kill it itself when it is interrupted
 * or exits — otherwise the suite keeps running after specode is gone.
 */
const live = new Map<number, () => void>();
const STOP_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

function killLive(): void {
  for (const [pid, fallback] of live) killTree(pid, fallback);
  live.clear();
}

function untrack(pid?: number): void {
  if (pid !== undefined) live.delete(pid);
  if (live.size > 0) return;
  for (const sig of STOP_SIGNALS) process.removeListener(sig, onStopSignal);
  process.removeListener('exit', killLive);
}

function onStopSignal(sig: NodeJS.Signals): void {
  killLive();
  untrack();
  // Another handler (e.g. WorktreeGuard) decides how to exit; otherwise keep
  // the default behaviour by re-raising the signal now that ours is gone.
  if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
}

function track(pid: number | undefined, fallback: () => void): void {
  if (pid === undefined) return;
  if (live.size === 0) {
    for (const sig of STOP_SIGNALS) process.on(sig, onStopSignal);
    process.on('exit', killLive);
  }
  live.set(pid, fallback);
}

/** Pids of the commands still running (test seam for the interrupt cleanup). */
export function liveCommandPids(): readonly number[] {
  return [...live.keys()];
}

/** Run `argv[0]` with `argv.slice(1)` — never through a shell. */
export function runCommand(argv: readonly string[], opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const [cmd, ...args] = argv;
    if (cmd === undefined) {
      resolve({
        exitCode: null,
        timedOut: false,
        durationMs: 0,
        stdout: '',
        stderr: 'empty argv',
        termination: 'spawn_error',
        signal: null,
        spawnError: 'EMPTY_ARGV',
      });
      return;
    }
    const maxBuffer = opts.maxBufferBytes ?? DEFAULT_MAX_BUFFER;
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      shell: false,
      detached: POSIX,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...childEnv(process.env), ...opts.env },
    });
    track(child.pid, () => child.kill('SIGKILL'));
    let exited: { code: number | null; signal: string | null } | null = null;
    let grace: NodeJS.Timeout | undefined;
    // Kill the group, then stop waiting for 'close' after the grace period:
    // an escaped grandchild may keep our pipes open for as long as it lives.
    const kill = () => {
      killTree(child.pid, () => child.kill('SIGKILL'));
      grace ??= setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(exited?.code ?? null, exited?.signal ?? null);
      }, PIPE_GRACE_MS);
    };
    let timedOut = false;
    let overflow = false;
    let spawnError: string | undefined;
    let settled = false;
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const sizes = { out: 0, err: 0 };
    const sink = (chunks: Buffer[], key: 'out' | 'err') => (chunk: Buffer) => {
      if (overflow) return;
      sizes[key] += chunk.length;
      if (sizes[key] > maxBuffer) {
        overflow = true;
        kill();
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on('data', sink(out, 'out'));
    child.stderr.on('data', sink(err, 'err'));
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);

    const finish = (code: number | null, signal: string | null) => {
      if (settled) return;
      settled = true;
      untrack(child.pid);
      clearTimeout(timer);
      clearTimeout(grace);
      const termination: RunTermination =
        spawnError !== undefined
          ? 'spawn_error'
          : timedOut
            ? 'timeout'
            : overflow
              ? 'max_buffer'
              : signal !== null
                ? 'signal'
                : 'exit';
      resolve({
        exitCode: termination === 'exit' ? code : null,
        timedOut: termination === 'timeout',
        durationMs: Date.now() - started,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        termination,
        signal: termination === 'signal' ? signal : null,
        ...(spawnError !== undefined ? { spawnError } : {}),
      });
    };
    child.on('error', (e: NodeJS.ErrnoException) => {
      spawnError = typeof e.code === 'string' ? e.code : 'SPAWN_FAILED';
      finish(null, null);
    });
    // Reap stragglers in the group as soon as the direct child exits, so a
    // backgrounded grandchild holding the pipes cannot keep the run open.
    child.on('exit', (code, signal) => {
      exited = { code, signal };
      kill();
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}
