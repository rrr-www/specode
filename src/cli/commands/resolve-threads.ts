/**
 * `specode resolve-threads` — auto-resolve outdated bot review threads
 * (CI path). Only threads authored by `factory.botLogins` that are already
 * outdated are resolved; human threads are never touched. Without a
 * specode.yaml the default bot logins apply; a config that exists but is
 * invalid (or an explicit --config that is missing) is an error.
 */

import { promises as fs } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod/v3';
import { CONFIG_FILE, LEGACY_CONFIG_FILE, loadConfig } from '../pipeline.js';
import { errorOutcome, failureFromError } from '../errors.js';
import type { CommandOutcome } from '../errors.js';
import { pathExists } from '../../adapters/fs.js';
import { optString } from '../args.js';
import { selectThreadsToResolve } from '../../domain/bot-threads.js';
import { scanReviewThreads, resolveReviewThread, GithubApiError } from '../../adapters/github.js';
import type { PrContext } from '../../adapters/github.js';
import type { FetchFn } from '../../adapters/github.js';
import { commandForge, forgeUnsupported } from './forge.js';

export interface ResolveThreadsResult {
  readonly resolved: readonly string[];
  readonly skipped: number;
  /** False when the thread scan stopped at its page cap: more threads may remain. */
  readonly complete: boolean;
  readonly exitCode: 0;
}

const eventSchema = z
  .object({
    pull_request: z.object({ number: z.number().int() }).optional(),
  })
  .passthrough();

async function prFromEvent(env: Record<string, string | undefined>): Promise<number | null> {
  const p = env['GITHUB_EVENT_PATH'];
  if (p === undefined) return null;
  try {
    const ev = eventSchema.safeParse(JSON.parse(await fs.readFile(p, 'utf8')));
    return ev.success ? (ev.data.pull_request?.number ?? null) : null;
  } catch {
    return null;
  }
}

const DEFAULT_BOT_LOGINS: readonly string[] = ['github-actions[bot]', 'specode[bot]'];

/**
 * Defaults only when no config was named and neither the specode nor the
 * codespec-era config exists — the loader's codespec.yaml fallback never
 * runs when this defaults early. Load errors propagate.
 */
async function botLoginsFor(cwd: string, configPath: string | undefined): Promise<readonly string[]> {
  if (configPath === undefined) {
    const anyConfig = await Promise.all(
      [CONFIG_FILE, LEGACY_CONFIG_FILE].map((f) => pathExists(resolve(cwd, f))),
    );
    if (!anyConfig.some(Boolean)) return DEFAULT_BOT_LOGINS;
  }
  return (await loadConfig(cwd, configPath)).factory.botLogins;
}

export async function cmdResolveThreads(
  options: Record<string, string | boolean | undefined>,
  deps: {
    fetchFn?: FetchFn;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<CommandOutcome<ResolveThreadsResult>> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const env = deps.env ?? process.env;
  const fetchFn: FetchFn = deps.fetchFn ?? ((u, i) => fetch(u, i));

  const flagToken = optString(options, 'token');
  if (flagToken !== undefined) {
    process.stderr.write(
      'warning: --token puts the token in argv, where other processes and shell history can read it — set GITHUB_TOKEN instead.\n',
    );
  }
  if ((await commandForge(cwd, optString(options, 'config'), env)) === 'none') {
    const f = forgeUnsupported('resolve-threads');
    return { error: f.message, failure: f };
  }
  const token = env['GITHUB_TOKEN'] !== undefined && env['GITHUB_TOKEN'] !== '' ? env['GITHUB_TOKEN'] : flagToken;
  if (token === undefined || token === '') {
    return { error: 'GITHUB_TOKEN is required to resolve review threads — export GITHUB_TOKEN and re-run.' };
  }
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(optString(options, 'repo') ?? env['GITHUB_REPOSITORY'] ?? '');
  const owner = m?.[1];
  const repo = m?.[2];
  const prOpt = optString(options, 'pr');
  const prNumber = prOpt !== undefined ? Number(prOpt) : await prFromEvent(env);
  if (owner === undefined || repo === undefined || prNumber === null || !Number.isInteger(prNumber) || prNumber <= 0) {
    return { error: 'Missing PR context — pass --repo <owner/repo> --pr <n> or run inside GitHub Actions.' };
  }

  try {
    const botLogins = await botLoginsFor(cwd, optString(options, 'config'));
    const ctx: PrContext = { owner, repo, prNumber, token };
    const { threads, complete } = await scanReviewThreads(ctx, fetchFn);
    if (!complete) {
      process.stderr.write(
        `warning: THREADS_SCAN_INCOMPLETE: only the first ${threads.length} review threads of ${owner}/${repo}#${prNumber} were read, so later bot threads were not examined — resolve the listed threads, then re-run \`specode resolve-threads\`.\n`,
      );
    }
    const picked = selectThreadsToResolve(threads, botLogins);
    const resolved: string[] = [];
    for (const t of picked) {
      if (await resolveReviewThread(ctx, t.id, fetchFn)) resolved.push(t.id);
    }
    return {
      result: { resolved, skipped: threads.length - resolved.length, complete, exitCode: 0 },
    };
  } catch (e) {
    if (e instanceof GithubApiError) {
      // Keep the API error's kind: GITHUB_FORBIDDEN etc. with its Why / Fix.
      const failure = failureFromError(e);
      if (failure !== null) return { error: failure.message, failure };
    }
    const outcome = errorOutcome(e);
    if (outcome === null) throw e;
    return outcome;
  }
}
