/**
 * `specode hook stop` — Claude Code Stop hook: runs the `check` pipeline on
 * every agent turn. Exit 0 lets the agent stop; exit 2 blocks the stop and
 * Claude Code feeds stderr back to the agent. stdout is always empty.
 *
 * - violations that `check` would fail on → exit 2, report on stderr;
 * - mode=observe without a governance violation → exit 0, report on stderr;
 * - `stop_hook_active` (already continuing because of this hook) → exit 0 and
 *   a one-line escalation notice: one automatic retry, never a loop;
 * - setup errors (no specode.yaml, not a git repo, …) → exit 0 and one line:
 *   a hook must never wedge the agent on a broken setup.
 */

import { runPipeline } from '../pipeline.js';
import { optString } from '../args.js';
import { failureFromError } from '../errors.js';
import { formatViolations, sanitize } from '../formatter.js';
import { translateCli } from '../i18n-ja.js';
import { detectLocale } from '../locale-source.js';
import { renderFailure } from '../dispatch.js';
import type { Rendered, RenderCtx } from '../dispatch.js';
import { hookText } from '../hook-text.js';
import { decideStopHook, isHookName, parseStopHookPayload, stopHookExitCode } from '../../domain/agent-hook.js';
import type { Locale } from '../../domain/locale.js';

type Options = Readonly<Record<string, string | boolean | undefined>>;

export interface HookIo {
  readonly readStdin: () => Promise<string>;
  readonly env: Readonly<Record<string, string | undefined>>;
}

const STDIN_MAX_BYTES = 1024 * 1024;
const STDIN_TIMEOUT_MS = 2000;

/** The hook payload on stdin; '' for a terminal, and never waits past the timeout. */
export function readProcessStdin(stream: NodeJS.ReadStream = process.stdin): Promise<string> {
  if (stream.isTTY === true) return Promise.resolve('');
  return new Promise((resolveText) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = (): void => {
      clearTimeout(timer);
      stream.removeAllListeners('data').removeAllListeners('end').removeAllListeners('error');
      stream.destroy();
      resolveText(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(done, STDIN_TIMEOUT_MS);
    stream.on('data', (c: Buffer) => {
      size += c.length;
      if (size > STDIN_MAX_BYTES) return done();
      chunks.push(c);
    });
    stream.on('end', done);
    stream.on('error', done);
  });
}

const oneLine = (s: string): string => sanitize(s).replace(/\s*\n\s*/g, ' ').trim();

async function runStop(options: Options, io: HookIo): Promise<Rendered> {
  const payload = parseStopHookPayload(await io.readStdin());
  const cwd = optString(options, 'cwd') ?? payload.cwd ?? process.cwd();
  const configPath = optString(options, 'config');
  const locale: Locale = await detectLocale({ cwd, configPath, env: io.env });
  const T = hookText(locale);
  const baseRef = optString(options, 'base');
  let p;
  try {
    // With --base the agent's commits AND its uncommitted edits are checked.
    p = await runPipeline({ cwd, configPath, baseRef, includeWorktree: baseRef !== undefined, includeCardData: false });
  } catch (e) {
    const f = failureFromError(e);
    const code = f?.code ?? 'UNEXPECTED_ERROR';
    const message = f?.message ?? (e instanceof Error ? e.message : String(e));
    return { code: 0, stdout: '', stderr: `${T.skipped(code, oneLine(translateCli(message, locale)))}\n` };
  }
  const d = decideStopHook({ violations: p.violations, mode: p.config.mode, stopHookActive: payload.stop_hook_active === true });
  const n = d.violations.length;
  const report = (head: string): string => `${head}\n\n${formatViolations(d.violations, false, locale)}\n\n${T.specRule}\n`;
  const stderr =
    d.kind === 'pass'
      ? ''
      : d.kind === 'escalate'
        ? `${T.escalated(n)}\n`
        : d.kind === 'observe'
          ? report(T.observed(n))
          : report(T.blocked(n, p.risk.tier, p.durationMs));
  return { code: stopHookExitCode(d), stdout: '', stderr };
}

export async function runHook(positionals: readonly string[], options: Options, ctx: RenderCtx, io: HookIo): Promise<Rendered> {
  const name = positionals[0];
  if (name !== undefined && isHookName(name)) return runStop(options, io);
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const locale = await detectLocale({ cwd, configPath: optString(options, 'config'), env: io.env });
  // --json is never localized; text is written in the output language directly.
  const t = hookText(ctx.json ? 'en' : locale).unknownHook(name);
  return renderFailure('hook', t, { ...ctx, locale });
}
