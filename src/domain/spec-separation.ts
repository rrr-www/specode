/**
 * Spec/implementation separation (`specSeparation: tier2`). When one change
 * writes both a spec and the tier2 code it constrains, the two can be fitted
 * to each other and the lock then pins whatever the code already does. Such
 * a change is one SPEC_IMPL_COUPLED violation until a human acknowledges it
 * (`spec-change-approved`). Pure module — no I/O.
 */

import { at, comparePaths, toPosixPath } from './types.js';
import type { PosixPath, Violation } from './types.js';
import type { ChangedFile } from './diff-file.js';
import type { RiskResult, RiskTier } from './risk-tier.js';
import { isGovernancePath } from './governance.js';
import { isTestFilePath } from './change-insights.js';

export type SpecSeparationPolicy = 'off' | 'tier2';

export interface SpecSeparationInput {
  /** `specSeparation` from specode.yaml; absent = off. */
  readonly policy: SpecSeparationPolicy | undefined;
  /** Changed (added, modified, deleted or renamed) files matching specPaths. */
  readonly changedSpecFiles: readonly PosixPath[];
  /** Spec files the change deleted: never the anchor while another exists. */
  readonly deletedSpecFiles?: readonly PosixPath[];
  /**
   * Move targets of specs renamed out of specPaths that carry no impl weight
   * of their own (unchanged content, or a target that is not itself tier2 —
   * it merely inherits the old path's merged tier). Such a target is not an
   * impl change too.
   */
  readonly specRenameTargets?: readonly PosixPath[];
  /** Risk evaluation of every changed file. */
  readonly risk: RiskResult;
  readonly allowSpecChange: boolean;
  /** Extra governance paths (custom config name, local presets). */
  readonly governancePaths?: readonly string[];
}

export interface SpecChangeSets {
  /** Changed files that are specs: the new path, and a renamed-out spec's old path. */
  readonly changedSpecFiles: readonly PosixPath[];
  /** Specs the change removed from specPaths — deleted, or renamed out. */
  readonly deletedSpecFiles: readonly PosixPath[];
  /**
   * Rename-out targets excluded from impl candidates: a pure move, or an
   * edited target that is not itself tier2 (it only inherits the old path's
   * tier). An edited move INTO a tier2 path is real impl work and is NOT here.
   */
  readonly specRenameTargets: readonly PosixPath[];
}

/**
 * The spec-side classification of a diff, in one place: a spec renamed out
 * of specPaths counts as a spec change (and a spec removal) at its OLD path;
 * its target is kept out of impl candidates unless it is itself tier2 AND
 * the move changed the content (hunks in the rename diff).
 */
export function specChangeSets(
  files: readonly ChangedFile[],
  isSpec: (p: PosixPath) => boolean,
  ownTier: (p: PosixPath) => RiskTier,
): SpecChangeSets {
  const changed: PosixPath[] = [];
  const deleted: PosixPath[] = [];
  const targets: PosixPath[] = [];
  for (const f of files) {
    if (isSpec(f.path)) changed.push(f.path);
    if (f.status === 'deleted' && isSpec(f.path)) deleted.push(f.path);
    if (f.oldPath !== undefined && isSpec(f.oldPath) && !isSpec(f.path)) {
      changed.push(f.oldPath);
      deleted.push(f.oldPath);
      if (f.hunkCount === 0 || ownTier(f.path) !== 'tier2') targets.push(f.path);
    }
  }
  return { changedSpecFiles: changed, deletedSpecFiles: deleted, specRenameTargets: targets };
}

// ---------- known non-implementation paths ----------
//
// GitHub reads these paths as repository metadata, never as code: the file
// forms it treats as templates inside each `.github/` template directory
// (direct children only — YAML issue/discussion forms, markdown/text
// templates, the chooser config), and single metadata files
// at the root, `docs/` or `.github/` (license/readme family, community-
// health files, sponsorship links, citation info). A preset may rate
// `.github/**` tier2 — they stay high-risk for the auto-merge gate — but
// they are not "the implementation a spec constrains", so they are not
// impl candidates here. Anything not on this list keeps counting as impl:
// a helper script inside a template directory is an unknown `.github/`
// file like any other — the conservative side.

const GITHUB_META_FILES = new Set([
  'citation.cff',
  'code_of_conduct.md',
  'contributing.md',
  'copying',
  'copying.md',
  'copying.txt',
  'funding.yml',
  'funding.yaml',
  'issue_template.md',
  'licence',
  'licence.md',
  'licence.txt',
  'license',
  'license.md',
  'license.txt',
  'pull_request_template.md',
  'pull_request_template.txt',
  'readme',
  'readme.md',
  'readme.rst',
  'readme.txt',
  'security.md',
  'support.md',
  'unlicense',
]);

// Per template directory, the extensions GitHub reads there — a direct
// child with one of these names is metadata, anything else in the same
// directory (helper scripts, nested paths, other extensions) is not.
// `config.yml` (the chooser config) falls out of the `.yml` entry.
// GitHub reads PULL_REQUEST_TEMPLATE/ at the root and under docs/ too;
// the issue/discussion template dirs exist only under .github/.
const GITHUB_TEMPLATE_DIRS: Record<string, readonly string[]> = {
  '.github/discussion_template/': ['.yml', '.yaml'],
  '.github/issue_template/': ['.md', '.yml', '.yaml'],
  '.github/pull_request_template/': ['.md', '.txt'],
  'docs/pull_request_template/': ['.md', '.txt'],
  'pull_request_template/': ['.md', '.txt'],
};

/** True when a root-relative path is GitHub metadata that can never be implementation code. */
export function isGithubNonImplPath(path: PosixPath): boolean {
  const s = (path as string).toLowerCase();
  const slash = s.lastIndexOf('/');
  const dir = slash < 0 ? '' : s.slice(0, slash + 1);
  const name = s.slice(slash + 1);
  const exts = GITHUB_TEMPLATE_DIRS[dir];
  if (exts !== undefined) return exts.some((ext) => name.endsWith(ext));
  return (dir === '' || dir === 'docs/' || dir === '.github/') && GITHUB_META_FILES.has(name);
}

const LISTED = 3;

const WHY =
  'When one change writes both a spec and the code it constrains, they can be fitted to each other: the lock then pins whatever the code already does, not what a human intended.';
const FIX =
  'Split the PR — merge the spec change first after human review, then the implementation — or re-run with `--allow-spec-change` to acknowledge the intended coupling (CI derives the flag from the `spec-change-approved` label after human review).';

export function checkSpecSeparation(input: SpecSeparationInput): Violation[] {
  if (input.policy !== 'tier2' || input.changedSpecFiles.length === 0) return [];
  const specs = new Set<string>(input.changedSpecFiles);
  const movedTo = new Set<string>(input.specRenameTargets ?? []);
  const impl = input.risk.files
    .filter((f) => f.tier === 'tier2')
    .map((f) => f.file)
    .filter(
      (p) =>
        !specs.has(p) &&
        !movedTo.has(p) &&
        !isTestFilePath(p) &&
        !isGovernancePath(p, input.governancePaths ?? []) &&
        !isGithubNonImplPath(p),
    )
    .sort(comparePaths);
  if (impl.length === 0) return [];
  const deleted = new Set<string>(input.deletedSpecFiles ?? []);
  const sorted = [...specs].sort(comparePaths);
  const anchor = toPosixPath(sorted.find((p) => !deleted.has(p)) ?? at(sorted, 0));
  const more = impl.length > LISTED ? ` (+${impl.length - LISTED} more)` : '';
  return [
    {
      code: 'SPEC_IMPL_COUPLED',
      file: anchor,
      // File-level finding: anchored at the first line of the first spec file.
      line: 1,
      message: `Spec and tier2 implementation changed together: ${impl.slice(0, LISTED).join(', ')}${more}`,
      why: WHY,
      fix: FIX,
      ...(input.allowSpecChange ? { acknowledged: true } : {}),
    },
  ];
}
