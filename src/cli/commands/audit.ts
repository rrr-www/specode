/**
 * `specode audit` — heterogeneous-model second opinion (deep path).
 * Deterministic findings are built from real violations; when an LLM key is
 * configured the violations + touched files get an independent review whose
 * findings may only ADD grounded entries (cited file sent, line in range).
 * Findings persist to `.specode/audit.json` bound to HEAD, capped at 50 with
 * an omitted count. Advisory — exit 0. Files and the report live under the
 * specode root (the config file's directory), like every pipeline path.
 */

import { join } from 'node:path';
import { runPipeline } from '../pipeline.js';
import { optString } from '../args.js';
import { errorOutcome } from '../errors.js';
import { MAX_FILE_CHARS, generateAuditReview } from '../../adapters/llm-remediation.js';
import { sentLineCount } from '../../adapters/llm-fit.js';
import type { AuditReviewRequest, LlmAuditResult } from '../../adapters/llm-remediation.js';
import { LlmBudget } from '../../adapters/llm-transport.js';
import type { FallbackReason, LlmCallOptions } from '../../adapters/llm-transport.js';
import { readRepoFileNoFollow } from '../../adapters/repo-file.js';
import { getRepoState, getWorktreeStatus } from '../../adapters/git.js';
import { dirtyPathsFromPorcelain } from '../../domain/evidence-recording.js';
import { mergeAuditFindings, parseAuditFile } from '../../domain/audit.js';
import type { AuditFile, AuditFinding } from '../../domain/audit.js';
import { EMPTY_COMMIT_SHA } from '../../domain/sha-discipline.js';
import { readStateFileCompat } from '../../adapters/state-file.js';
import { toPosixPath } from '../../domain/types.js';
import type { UnsafeStateFile } from '../pipeline.js';
import { assertStateFileSafe, saveStateJson, writtenPath } from './state-store.js';

export const AUDIT_FILE = join('.specode', 'audit.json');

export interface LoadedAudit {
  /** null when absent, malformed or refused. */
  readonly audit: AuditFile | null;
  readonly unsafe: UnsafeStateFile[];
}

/** `<root>/.specode/audit.json` — or its codespec-era `.codespec/` twin — read without following symlinks. */
export function loadAuditState(root: string): LoadedAudit {
  const { path, read: r } = readStateFileCompat(root, AUDIT_FILE);
  if (r.kind === 'missing') return { audit: null, unsafe: [] };
  if (r.kind === 'unsafe') return { audit: null, unsafe: [{ path: toPosixPath(path), reason: r.reason }] };
  return { audit: parseAuditFile(r.content), unsafe: [] };
}

/**
 * Paths (relative to the specode root) whose working-tree content differs
 * from HEAD, where audit line numbers no longer apply; null when git cannot
 * tell (every line number is then dropped).
 */
export async function changedSinceHead(root: string): Promise<ReadonlySet<string> | null> {
  try {
    const [status, { prefix }] = await Promise.all([getWorktreeStatus(root), getRepoState(root)]);
    return new Set(dirtyPathsFromPorcelain(status, prefix).flatMap((p) => (p.startsWith(prefix) ? [p.slice(prefix.length)] : [])));
  } catch {
    return null;
  }
}

export interface AuditResult {
  readonly findings: readonly AuditFinding[];
  readonly source: 'llm' | 'deterministic';
  readonly exitCode: 0;
  readonly reportPath: string;
  /** Findings dropped by the 50-finding cap. */
  readonly omitted: number;
  /** LLM findings dropped for citing an unsent file, out-of-range line, or a file outside the diff. */
  readonly droppedLlm: number;
  /** Why no LLM review was used, when it was attempted and fell back. */
  readonly llmFallbackReason?: FallbackReason;
}

/** Deterministic findings: every active violation becomes a finding. */
export function violationsToFindings(
  violations: readonly { code: string; file?: string; line?: number; message: string; fix: string }[],
): AuditFinding[] {
  return violations.map((v) => ({
    ...(v.file !== undefined ? { file: v.file } : { file: '(repo)' }),
    ...(v.line !== undefined ? { line: v.line } : {}),
    severity: 'error' as const,
    message: `${v.code}: ${v.message}`,
    suggestion: v.fix,
  }));
}

type AuditImpl = (
  req: AuditReviewRequest,
  env: Record<string, string | undefined>,
  options?: LlmCallOptions,
) => Promise<LlmAuditResult>;

export async function cmdAudit(
  options: Record<string, string | boolean | undefined>,
  deps: { auditImpl?: AuditImpl; env?: Record<string, string | undefined> } = {},
): Promise<{
  result?: AuditResult;
  error?: string;
  /** Machine-readable failure code of a coded pipeline error. */
  code?: string;
  /** Git failure code (e.g. REF_NOT_FOUND), as returned by `check`. */
  gitError?: string;
  issues?: readonly { path: string; message: string; fix: string }[];
}> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  const env = deps.env ?? process.env;
  try {
    const pipeline = await runPipeline({
      cwd,
      configPath: optString(options, 'config'),
      baseRef: optString(options, 'base'),
    });
    // Before any LLM call: a report that could not be written safely is not worth paying for.
    assertStateFileSafe(pipeline.root, AUDIT_FILE);
    const active = pipeline.violations.filter((v) => v.acknowledged !== true);
    const deterministic = violationsToFindings(
      active.map((v) => ({
        code: v.code,
        ...(v.file !== undefined ? { file: v.file as string } : {}),
        ...(v.line !== undefined ? { line: v.line } : {}),
        message: v.message,
        fix: v.fix,
      })),
    );

    let llmFindings: readonly AuditFinding[] = [];
    let source: 'llm' | 'deterministic' = 'deterministic';
    let llmFallbackReason: FallbackReason | undefined;
    const provided = new Map<string, number>();
    const diffFiles = new Set(pipeline.diff.files.filter((f) => f.status !== 'deleted').map((f) => f.path as string));

    const auditImpl: AuditImpl = deps.auditImpl ?? generateAuditReview;
    // Review the patch itself, not only where the deterministic checks
    // already failed: violation-cited files first (context), then every
    // other changed file in diff order. A clean check still gets a review.
    const cited = new Set(active.flatMap((v) => (v.file !== undefined ? [v.file as string] : [])));
    const candidates = [...cited, ...[...diffFiles].filter((p) => !cited.has(p))];
    if (candidates.length > 0) {
      const budget = new LlmBudget(pipeline.config.llm);
      // Never read through symlinks: their target could be outside the repo.
      // The adapter picks what fits (`llm.maxFilesPerCall`, input cap), in this order.
      const contents = candidates.flatMap((p) => {
        const content = readRepoFileNoFollow(pipeline.root, p);
        return content === null ? [] : [{ path: p, content }];
      });
      // A file over MAX_FILE_CHARS is sent cut off: only its sent lines can be cited.
      for (const c of contents) provided.set(c.path, sentLineCount(c.content, MAX_FILE_CHARS));
      const res = await auditImpl(
        {
          violations: active.map((v) => ({
            code: v.code,
            ...(v.file !== undefined ? { file: v.file as string } : {}),
            ...(v.line !== undefined ? { line: v.line } : {}),
            message: v.message,
          })),
          files: contents,
        },
        env,
        { budget },
      );
      if (res.status === 'ok') {
        // Ground findings on what the model was shown, not on everything that was offered.
        const sent = res.sentFiles === undefined ? null : new Set(res.sentFiles);
        for (const path of [...provided.keys()]) if (sent !== null && !sent.has(path)) provided.delete(path);
        llmFindings = res.findings;
        source = 'llm';
      } else {
        llmFallbackReason = res.reason;
      }
    }

    const merged = mergeAuditFindings(deterministic, llmFindings, provided, diffFiles);
    const file: AuditFile = {
      version: 1,
      sha: pipeline.headSha ?? EMPTY_COMMIT_SHA,
      source,
      findings: [...merged.findings],
      ...(merged.omitted > 0 ? { omitted: merged.omitted } : {}),
    };
    saveStateJson(pipeline.root, AUDIT_FILE, file);

    return {
      result: {
        findings: merged.findings,
        source,
        exitCode: 0,
        reportPath: writtenPath(cwd, pipeline.root, AUDIT_FILE),
        omitted: merged.omitted,
        droppedLlm: merged.droppedLlm,
        ...(llmFallbackReason !== undefined ? { llmFallbackReason } : {}),
      },
    };
  } catch (e) {
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
