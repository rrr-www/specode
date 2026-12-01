/**
 * `specode impact` — deterministic blast radius (deep path). With no
 * positional target the diff decides which files to trace; targets are
 * analyzed directly. Advisory: exit 0 always, `--json` for machines.
 */
import { optString } from '../args.js';
import type { CliArgs } from '../args.js';
import type { CommandOutcome } from '../errors.js';
import { errorOutcome } from '../errors.js';
import { runPipeline } from '../pipeline.js';
import { listRepoFiles } from '../pipeline-io.js';
import { readRepoFileNoFollow } from '../../adapters/repo-file.js';
import { buildDependents, impactOf, normalizeImpactTarget } from '../../domain/impact.js';
import { comparePaths, dialectForPath, toPosixPath } from '../../domain/types.js';
import type { PosixPath } from '../../domain/types.js';

export { impactView } from '../views-insights.js';

export interface ImpactReportRow {
  readonly file: string;
  readonly direct: readonly string[];
  readonly dependents: readonly string[];
}

export interface ImpactResult {
  readonly reports: readonly ImpactReportRow[];
  /** Source files read for the import graph. */
  readonly scanned: number;
  /** Positional targets that match no source file. */
  readonly missing: readonly string[];
  readonly exitCode: 0;
}

export async function cmdImpact(
  options: CliArgs['options'],
  positionals: readonly string[] = [],
): Promise<CommandOutcome<ImpactResult>> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  try {
    const pipeline = await runPipeline({
      cwd,
      configPath: optString(options, 'config'),
      baseRef: optString(options, 'base'),
    });
    const { all } = await listRepoFiles(pipeline.root);
    const texts = all.flatMap((path) => {
      if (dialectForPath(path) === null) return [];
      const text = readRepoFileNoFollow(pipeline.root, path);
      return text === null ? [] : [{ path, text }];
    });
    const known = new Set<PosixPath>(texts.map((t) => t.path));
    const edges = buildDependents(texts);

    let targets: PosixPath[];
    let missing: string[] = [];
    if (positionals.length > 0) {
      const normalized = positionals.map(normalizeImpactTarget);
      targets = normalized.filter((t): t is PosixPath => t !== null && known.has(t));
      missing = positionals
        .map((raw, i) => (normalized[i] === null || !known.has(normalized[i]!) ? toPosixPath(raw) : null))
        .filter((m): m is PosixPath => m !== null)
        .sort(comparePaths);
    } else {
      targets = pipeline.diff.files
        .filter((f) => f.status !== 'deleted' && dialectForPath(f.path) !== null && known.has(f.path))
        .map((f) => f.path);
    }

    const reports = impactOf(targets, edges).map((r) => ({
      file: r.file,
      direct: r.direct,
      dependents: r.dependents,
    }));
    return { result: { reports, scanned: texts.length, missing, exitCode: 0 } };
  } catch (e) {
    const outcome = errorOutcome(e);
    if (outcome === null) throw e;
    return outcome;
  }
}
