/**
 * The npm publish workflow is a high-privilege OIDC entry point. It must build
 * the exact tag commit that npm provenance records, must never interpolate
 * user-controlled refs into shell source, and its package metadata must point
 * at the repository that actually runs the workflow.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

interface Step {
  uses?: string;
  name?: string;
  with?: Record<string, unknown>;
  run?: string;
  'continue-on-error'?: boolean | string;
}
interface Workflow {
  on: {
    push?: { tags?: string[] };
    workflow_dispatch: null | Record<string, unknown>;
  };
  permissions: Record<string, string>;
  jobs: Record<string, { steps: Step[] }>;
}
interface PackageMetadata {
  repository?: { type?: string; url?: string };
  bugs?: string;
  homepage?: string;
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readRepoFile = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const workflow = parseYaml(readRepoFile('.github/workflows/publish.yml')) as Workflow;
const packageJson = JSON.parse(readRepoFile('package.json')) as PackageMetadata;
const contributing = readRepoFile('CONTRIBUTING.md');
const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);

describe('publish workflow triggers and provenance shape', () => {
  it('runs on v tags, and manual dispatch carries no tag input', () => {
    expect(workflow.on.push?.tags).toEqual(['v*']);
    const dispatch = workflow.on.workflow_dispatch;
    expect(dispatch === null || Object.keys(dispatch).length === 0).toBe(true);
  });

  it('checks out the event commit by default instead of overriding ref', () => {
    const checkouts = steps.filter((step) => step.uses?.startsWith('actions/checkout@') === true);
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0]?.with).toEqual({ 'fetch-depth': 0, 'persist-credentials': false });
  });

  it('expands no GitHub expression inside shell source', () => {
    for (const step of steps) expect(step.run ?? '').not.toContain('${{');
  });
});

describe('publish workflow tag verification', () => {
  const verify = steps.find((step) => step.name === 'Verify tag matches package.json version');

  it('rejects every ref that is not a v tag before building or publishing', () => {
    expect(verify?.run).toContain('case "${GITHUB_REF}" in');
    expect(verify?.run).toContain('refs/tags/v*)');
    expect(verify?.run).toContain('exit 1');
  });

  it('derives the tag name through quoted shell parameter expansion', () => {
    expect(verify?.run).toContain('TAG_NAME="${GITHUB_REF#refs/tags/}"');
    expect(verify?.run).toContain('TAG_VERSION="${TAG_NAME#v}"');
    expect(verify?.run).toContain('if [ "${TAG_VERSION}" != "${PKG_VERSION}" ]; then');
  });

  it('still publishes directly with provenance', () => {
    expect(steps.at(-1)?.run).toBe('npm publish --provenance');
  });

  it('runs the verification before the publish step', () => {
    const publishIndex = steps.findIndex((step) => step.run === 'npm publish --provenance');
    const verifyIndex = steps.indexOf(verify as Step);
    expect(verifyIndex).toBeGreaterThanOrEqual(0);
    expect(publishIndex).toBeGreaterThanOrEqual(0);
    expect(verifyIndex).toBeLessThan(publishIndex);
  });

  it('never continues on error, so a failed verification stops the job before publishing', () => {
    expect(verify?.['continue-on-error'] ?? false).toBe(false);
    for (const step of steps) expect(step['continue-on-error'] ?? false).toBe(false);
  });
});

describe('npm package metadata and release documentation', () => {
  it('points package metadata at the repository that runs the workflow', () => {
    expect(packageJson.repository).toEqual({
      type: 'git',
      url: 'git+https://github.com/rrr-www/specode.git',
    });
    expect(packageJson.bugs).toBe('https://github.com/rrr-www/specode/issues');
    expect(packageJson.homepage).toBe('https://github.com/rrr-www/specode#readme');
  });

  it('requires the trusted publisher to allow direct npm publish', () => {
    expect(contributing).toContain('npm publish');
    expect(contributing).toContain('npm stage publish');
  });

  it('uses a PR-first release flow and pushes only the tag after merge', () => {
    expect(contributing).toContain('--no-git-tag-version');
    expect(contributing).not.toContain('git push origin main');
    expect(contributing).toContain('git push origin refs/tags/vX.Y.Z');
  });

  it('documents manual re-runs as selecting the tag ref itself', () => {
    expect(contributing).toContain('Use workflow from');
    expect(contributing).toContain('tag');
  });
});
