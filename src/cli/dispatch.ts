/**
 * Command dispatch: runs a command, then renders its result or failure the
 * same way for every command (text to stdout/stderr, or one schema-validated
 * JSON document on stdout). Error exit code is always 2.
 */

import type { CliArgs } from './args.js';
import { failureFromError, toFailure } from './errors.js';
import type { CliFailure, CommandOutcome } from './errors.js';
import { formatFailure } from './errors.js';
import { errorReportSchema, toJsonText, JSON_VERSION } from './json-schema.js';
import type { Locale } from '../domain/locale.js';

export interface RenderCtx {
  readonly json: boolean;
  readonly color: boolean;
  /** Machine format beyond the json envelope; today only 'sarif' on check. */
  readonly format?: 'json' | 'sarif';
  /** Language of text output (default English); `--json` is never localized. */
  readonly locale?: Locale;
}

export interface Rendered {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** How one command's successful result is shown. */
export interface View<T> {
  json(r: T): string;
  /** SARIF 2.1.0 rendering — present only on views that support --format sarif. */
  sarif?(r: T): string;
  text(r: T, color: boolean, locale?: Locale): { stdout?: string; stderr?: string };
  exitCode(r: T): number;
}

export function renderFailure(command: string, f: CliFailure, ctx: RenderCtx): Rendered {
  if (!ctx.json) return { code: 2, stdout: '', stderr: formatFailure(f, ctx.color, ctx.locale ?? 'en') };
  const doc = toJsonText(errorReportSchema, {
    version: JSON_VERSION,
    command,
    ok: false,
    violations: [],
    error: f.message,
    code: f.code,
    why: f.why,
    fix: f.fix,
    ...(f.file !== undefined ? { file: f.file } : {}),
    ...(f.line !== undefined ? { line: f.line } : {}),
    ...(f.issues !== undefined ? { issues: [...f.issues] } : {}),
  });
  return { code: 2, stdout: doc, stderr: '' };
}

export async function runView<T>(
  command: string,
  run: () => Promise<CommandOutcome<T>>,
  view: View<T>,
  ctx: RenderCtx,
): Promise<Rendered> {
  let outcome: CommandOutcome<T>;
  try {
    outcome = await run();
  } catch (e) {
    const f = failureFromError(e);
    if (f === null) throw e;
    return renderFailure(command, f, ctx);
  }
  if (outcome.result === undefined) return renderFailure(command, toFailure(command, outcome), ctx);
  const r = outcome.result;
  if (ctx.format === 'sarif' && view.sarif !== undefined) {
    return { code: view.exitCode(r), stdout: view.sarif(r), stderr: '' };
  }
  if (ctx.json) return { code: view.exitCode(r), stdout: view.json(r), stderr: '' };
  const out = view.text(r, ctx.color, ctx.locale ?? 'en');
  return { code: view.exitCode(r), stdout: out.stdout ?? '', stderr: out.stderr ?? '' };
}

export type CommandRunner = (cli: CliArgs, ctx: RenderCtx) => Promise<Rendered>;
