/**
 * `specode gc` — entropy sweep (deep path). Reports dead globs, stale
 * spec-lock entries, and `.specode/*` state drift. Read-only: it reports
 * and suggests the fix command, it never deletes anything itself.
 * Exits 1 when a blocking finding exists in enforce mode (`spec_uncovered`
 * stays advisory), 0 otherwise. Globs, the lock
 * and `.specode/` state are resolved against the specode root (the config
 * file's directory), exactly like the pipeline.
 */

import {
  loadConfigSources,
  loadEvidence,
  loadManifest,
  loadMutationReport,
  readStateText,
} from '../pipeline.js';
import type { UnsafeStateFile } from '../pipeline.js';
import { optString } from '../args.js';
import { errorOutcome } from '../errors.js';
import type { CliFailure, CliIssue } from '../errors.js';
import { collectEntropy } from '../../domain/gc.js';
import type { GcFinding, GcState } from '../../domain/gc.js';
import { parseAuditFile, parseRemediationState } from '../../domain/remediation.js';
import { parseLearnFile } from '../../domain/learn.js';
import { listTrackedFiles, listUntrackedFiles, getHeadSha } from '../../adapters/git.js';
import { walkFiles } from '../../adapters/fs.js';
import type { PosixPath } from '../../domain/types.js';
import { AUDIT_FILE } from './audit.js';
import { REMEDIATE_FILE } from './remediate.js';
import { LEARN_FILE } from './learn.js';

export interface GcResult {
  readonly exitCode: 0 | 1;
  readonly findings: readonly GcFinding[];
}

async function repoFiles(cwd: string): Promise<PosixPath[]> {
  try {
    const [tracked, untracked] = await Promise.all([
      listTrackedFiles(cwd),
      listUntrackedFiles(cwd),
    ]);
    return [...new Set([...tracked, ...untracked])];
  } catch {
    return walkFiles(cwd);
  }
}

export async function cmdGc(
  options: Record<string, string | boolean | undefined>,
): Promise<{
  result?: GcResult;
  error?: string;
  /** Machine-readable failure code of a coded pipeline error. */
  code?: string;
  issues?: readonly CliIssue[];
  gitError?: string;
  failure?: CliFailure;
}> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  try {
    const { config, root } = await loadConfigSources(cwd, optString(options, 'config'));
    // Never through a symlink: a refused file is reported as a finding, not read and not "absent".
    const unsafeState: UnsafeStateFile[] = [];
    const [files, manifest, mutation, evidence, headSha] = await Promise.all([
      repoFiles(root),
      loadManifest(root),
      loadMutationReport(root, unsafeState),
      loadEvidence(root, unsafeState),
      getHeadSha(root).catch(() => null),
    ]);

    const readJson = (name: string): string | null => readStateText(root, name, unsafeState);
    const auditText = readJson(AUDIT_FILE);
    const remText = readJson(REMEDIATE_FILE);
    const learnText = readJson(LEARN_FILE);
    const state: GcState = {
      mutation,
      audit: auditText === null ? null : parseAuditFile(auditText),
      evidence,
      remediation: remText === null ? null : parseRemediationState(remText),
      learn: learnText === null ? null : parseLearnFile(learnText),
    };

    const findings = collectEntropy({ config, files, manifest, state, headSha, unsafeState });
    // `spec_uncovered` stays advisory (like `check`'s warning): a repo that
    // deliberately keeps plain tests outside specPaths must not fail every
    // scheduled sweep. Entropy findings still fail enforce mode.
    const blocking = findings.some((f) => f.kind !== 'spec_uncovered');
    const exitCode = blocking && config.mode === 'enforce' ? 1 : 0;
    return { result: { exitCode, findings } };
  } catch (e) {
    // Same conversion as check / lock: a config error names the file that was read (`--config`).
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
