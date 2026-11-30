/**
 * GitHub Actions environment for `specode ci`: Zod-validated event payload,
 * repository/token context, coded warnings, and job-summary output.
 */

import { promises as fs } from 'node:fs';
import { z } from 'zod/v3';
import { parseCommitSha } from '../../domain/sha-discipline.js';
import type { CommitSha } from '../../domain/sha-discipline.js';
import { CliError } from '../errors.js';
import type { JsonWarning } from '../json-schema.js';
import { DEFAULT_BOT_LOGIN } from '../../adapters/github.js';
import type { PrContext } from '../../adapters/github.js';

type Env = Record<string, string | undefined>;

const shaSchema = z.string().refine((s) => parseCommitSha(s) !== null, 'expected a 40/64-hex commit SHA');
const isoDateSchema = z.string().refine((s) => !Number.isNaN(Date.parse(s)));

const eventSchema = z
  .object({
    pull_request: z
      .object({
        number: z.number().int().positive(),
        base: z.object({ sha: shaSchema }).passthrough(),
        head: z
          .object({
            sha: shaSchema,
            repo: z.object({ full_name: z.string().min(1).optional() }).passthrough().optional(),
          })
          .passthrough(),
        updated_at: isoDateSchema.optional(),
      })
      .passthrough()
      .optional(),
    merge_group: z.object({ base_sha: shaSchema, head_sha: shaSchema, head_ref: z.string().optional() }).passthrough().optional(),
  })
  .passthrough();

export interface PrEvent {
  readonly number: number;
  readonly baseSha: CommitSha;
  readonly headSha: CommitSha;
  /** `pull_request.updated_at`; null when the payload does not carry it. */
  readonly updatedAt: string | null;
  /**
   * `pull_request.head.repo.full_name`, or null when the head repo is gone
   * (a deleted fork). `head.repo.fork` alone is NOT the fork-PR signal — a PR
   * inside a repository that is itself a fork reports fork:true on a writable
   * head — so the discriminator is whether head.repo IS the workflow repo.
   */
  readonly headRepoFullName: string | null;
}

function eventError(code: string, path: string, message: string, fix: string): CliError {
  return new CliError({
    code,
    message,
    why: 'GITHUB_EVENT_PATH must point at the JSON webhook payload GitHub Actions writes for the job.',
    fix,
    file: path.replace(/\\/g, '/'),
  });
}

/** PR data from the event payload; null for non-PR events or outside Actions. */
export async function readPrEvent(env: Env): Promise<PrEvent | null> {
  const ev = await readEvent(env);
  const pr = ev?.pull_request;
  if (pr === undefined) return null;
  const baseSha = parseCommitSha(pr.base.sha);
  const headSha = parseCommitSha(pr.head.sha);
  if (baseSha === null || headSha === null) return null;
  return {
    number: pr.number,
    baseSha,
    headSha,
    updatedAt: pr.updated_at ?? null,
    headRepoFullName: pr.head.repo?.full_name ?? null,
  };
}

export interface MergeGroupEvent {
  readonly baseSha: CommitSha;
  readonly headSha: CommitSha;
  /** `merge_group.head_ref` (`refs/heads/gh-readonly-queue/<base>/pr-<n>-<sha>`); null when absent. */
  readonly headRef: string | null;
}

/** Merge-queue data (`merge_group` event); null for every other event. */
export async function readMergeGroupEvent(env: Env): Promise<MergeGroupEvent | null> {
  const mg = (await readEvent(env))?.merge_group;
  if (mg === undefined) return null;
  const baseSha = parseCommitSha(mg.base_sha);
  const headSha = parseCommitSha(mg.head_sha);
  return baseSha === null || headSha === null ? null : { baseSha, headSha, headRef: mg.head_ref ?? null };
}

/** Repository + token for calls that need no PR (the merge-queue commit status). */
export function repoTarget(env: Env): { owner: string; repo: string; token: string } | null {
  const m = REPO_RE.exec(env['GITHUB_REPOSITORY'] ?? '');
  const token = env['GITHUB_TOKEN'];
  if (m?.[1] === undefined || m[2] === undefined || token === undefined || token === '') return null;
  return { owner: m[1], repo: m[2], token };
}

async function readEvent(env: Env): Promise<z.infer<typeof eventSchema> | null> {
  const path = env['GITHUB_EVENT_PATH'];
  if (path === undefined || path === '') return null;
  let text: string;
  try {
    text = await fs.readFile(path, 'utf8');
  } catch (e) {
    throw eventError('EVENT_UNREADABLE', path, `cannot read the event payload: ${e instanceof Error ? e.message : String(e)}`,
      'Run `specode ci` inside GitHub Actions, or unset GITHUB_EVENT_PATH to run it locally.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw eventError('EVENT_INVALID', path, 'the event payload is not valid JSON',
      'Unset GITHUB_EVENT_PATH or point it at the payload file GitHub Actions provides.');
  }
  const ev = eventSchema.safeParse(raw);
  if (!ev.success) {
    const i = ev.error.issues[0];
    throw eventError('EVENT_INVALID', path, `the event payload is malformed at ${i?.path.join('.') ?? '(root)'}: ${i?.message ?? 'invalid'}`,
      'Unset GITHUB_EVENT_PATH or point it at the payload file GitHub Actions provides.');
  }
  return ev.data;
}

const REPO_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

/** Posting context, or a reason it is unavailable. */
export function prContext(env: Env, pr: PrEvent | null): { ctx: PrContext } | { missing: string } {
  if (pr === null) return { missing: 'no pull_request event' };
  const m = REPO_RE.exec(env['GITHUB_REPOSITORY'] ?? '');
  if (m?.[1] === undefined || m[2] === undefined) return { missing: 'GITHUB_REPOSITORY is unset or not "owner/repo"' };
  const token = env['GITHUB_TOKEN'];
  if (token === undefined || token === '') return { missing: 'GITHUB_TOKEN is unset' };
  const botLogin = env['SPECODE_BOT_LOGIN'] ?? env['CODESPEC_BOT_LOGIN'];
  return {
    ctx: {
      owner: m[1],
      repo: m[2],
      prNumber: pr.number,
      token,
      botLogin: botLogin !== undefined && botLogin !== '' ? botLogin : DEFAULT_BOT_LOGIN,
    },
  };
}

/** Collects coded warnings and echoes them to stderr (as Actions annotations in CI). */
export class Warnings {
  readonly list: JsonWarning[] = [];
  private readonly env: Env;
  constructor(env: Env) {
    this.env = env;
  }
  add(code: string, message: string, why: string, fix: string): void {
    this.list.push({ code, message, why, fix });
    const text = `${code}: ${message.replace(/[\r\n]+/g, ' ')} — Fix: ${fix}`;
    process.stderr.write(this.env['GITHUB_ACTIONS'] === 'true' ? `::warning title=specode::${text}\n` : `warning: ${text}\n`);
  }
}

/** Append to the job summary; a failure degrades to a warning, never a crash. */
export async function appendSummary(env: Env, markdown: string, warnings: Warnings): Promise<void> {
  const p = env['GITHUB_STEP_SUMMARY'];
  if (p === undefined || p === '') return;
  try {
    await fs.appendFile(p, `${markdown}\n\n`, 'utf8');
  } catch (e) {
    warnings.add(
      'SUMMARY_WRITE_FAILED',
      `could not write the job summary to ${p}: ${e instanceof Error ? e.message : String(e)}`,
      'GITHUB_STEP_SUMMARY must name a writable file.',
      'Leave GITHUB_STEP_SUMMARY to GitHub Actions (or unset it when running locally).',
    );
  }
}
