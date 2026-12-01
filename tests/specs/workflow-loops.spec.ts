/**
 * Loop workflows: weekly maintenance (gc + learn --open-issues, written by
 * `init --factory`) and the auto-remediation loop (`init --with-remediation`).
 * Same hygiene as the other templates: least permissions, no persisted
 * checkout credentials, no expression expanded inside a run script, no fork
 * PR ever reaching the LLM key or the push token.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { maintenanceYml, remediateYml } from '../../src/templates/workflow-loops.js';
import { cmdInit } from '../../src/cli/commands/init.js';
import { parseConfig } from '../../src/domain/config.js';
import { VERSION } from '../../src/version.js';

interface Step {
  uses?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
}
interface Workflow {
  on: Record<string, unknown>;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  permissions: Record<string, string>;
  jobs: Record<string, { if?: string; steps: Step[] }>;
}
const load = (y: string): Workflow => parseYaml(y) as Workflow;
const steps = (w: Workflow): Step[] => Object.values(w.jobs).flatMap((j) => j.steps);

describe('loop workflow hygiene', () => {
  it.each([
    ['maintenance', maintenanceYml()],
    ['remediate', remediateYml()],
  ])('%s: checkouts drop credentials and run scripts expand no expression', (_n, yml) => {
    const wf = load(yml);
    const checkouts = steps(wf).filter((s) => s.uses?.startsWith('actions/checkout@') === true);
    expect(checkouts.length).toBeGreaterThan(0);
    for (const c of checkouts) expect(c.with?.['persist-credentials']).toBe(false);
    for (const s of steps(wf)) expect(s.run ?? '').not.toContain('${{');
  });

  it('maintenance: weekly schedule, reads code and writes issues only', () => {
    const wf = load(maintenanceYml());
    expect(wf.on['schedule']).toEqual([{ cron: '17 3 * * 1' }]);
    expect(wf.permissions).toEqual({ contents: 'read', issues: 'write' });
    const runs = steps(wf).map((s) => s.run ?? '');
    expect(runs).toContain('specode gc');
    const learn = steps(wf).find((s) => s.run === 'specode learn --open-issues');
    expect(learn?.if).toBe('always()');
    expect(learn?.env?.['GITHUB_TOKEN']).toBe('${{ secrets.GITHUB_TOKEN }}');
  });

  it('remediate: never for fork PRs, read-only GITHUB_TOKEN, one run per PR', () => {
    const wf = load(remediateYml());
    expect(wf.permissions).toEqual({ contents: 'read' });
    // The fork guard leads the job condition; a label event runs the loop only for `spec-change-approved`.
    expect(wf.jobs['remediate']?.if).toBe(
      "github.event.pull_request.head.repo.full_name == github.repository && ((github.event.action != 'labeled' && github.event.action != 'unlabeled') || github.event.label.name == 'spec-change-approved')",
    );
    // One group per PR; an unrelated label event (whose job is skipped) gets its own group so it never cancels the loop.
    expect(wf.concurrency?.['cancel-in-progress']).toBe(true);
    expect(wf.concurrency?.group).toBe(
      "specode-remediate-${{ github.event.pull_request.number }}${{ (github.event.action == 'labeled' || github.event.action == 'unlabeled') && github.event.label.name != 'spec-change-approved' && format('-label-{0}', github.run_id) || '' }}",
    );
  });

  it('remediate: acknowledges an approved spec change like ci (same signature), re-run on label changes', () => {
    const wf = load(remediateYml());
    expect(wf.on['pull_request']).toEqual({ types: ['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled'] });
    const fix = steps(wf).find((s) => s.run?.includes('specode remediate') === true);
    expect(fix?.env?.['SPEC_CHANGE_APPROVED']).toBe("${{ contains(github.event.pull_request.labels.*.name, 'spec-change-approved') }}");
    const run = fix?.run ?? '';
    expect(run).toContain('if [ "${SPEC_CHANGE_APPROVED}" = "true" ]; then\n  specode remediate --base "${BASE_SHA}" --allow-spec-change || true\nelse\n  specode remediate --base "${BASE_SHA}" || true\nfi');
    expect(run.match(/--allow-spec-change/g)).toHaveLength(1);
  });

  it('remediate: warns instead of running when the LLM key is missing', () => {
    const fix = steps(load(remediateYml())).find((s) => s.run?.includes('specode remediate') === true);
    expect(fix?.run).toContain('if [ -z "${SPECODE_LLM_API_KEY}" ]; then');
    expect(fix?.run).toContain('::warning title=specode::SPECODE_LLM_API_KEY is not set');
  });

  it('remediate: pushes only with SPECODE_PUSH_TOKEN and refuses governance files', () => {
    const push = steps(load(remediateYml())).find((s) => s.run?.includes('git push') === true);
    expect(push?.env?.['GH_TOKEN']).toBe('${{ secrets.SPECODE_PUSH_TOKEN }}');
    expect(push?.run).toContain('if [ -z "${GH_TOKEN}" ]; then');
    expect(push?.run).toContain("grep -E '^(\\.github/|specode\\.ya?ml$|\\.specode\\.lock\\.json$)'");
    expect(push?.run).toContain('git push origin "HEAD:refs/heads/${HEAD_REF}"');
    expect(push?.run).not.toContain('--force');
    // Defense in depth for specPaths: every path the lock pins is refused as well.
    expect(push?.run).toContain(`grep -Fx -f <(jq -r '.files | keys[]' .specode.lock.json)`);
    // A spec file the lock does not pin yet (new under specPaths) is refused through a re-lock diff.
    const run = push?.run ?? '';
    expect(run).toMatch(/relock=\$\(specode lock --json --reason '[^']+'\)/);
    expect(run).toContain(`jq -e '(.added + .changed + .removed) | length > 0'`);
    expect(run.indexOf('specode lock --json')).toBeLessThan(run.indexOf('git -c user.name'));
    // A state-only change is pushed when it holds an attempt or a halt record, or when it resets a
    // committed state once no violation is left; an untracked invalid state is never pushed, and an
    // untracked empty one is pushed only while a tracked codespec-era state still holds attempts
    // (executed in remediate-push-script.spec.ts). The file is read directly, so a git-ignored
    // .specode/ cannot hide it.
    expect(run).toContain(`[ -z "$(git ls-files -- "\${state}")" ]`);
    expect(run).toContain(`! jq -e 'type == "object"' "\${state}"`);
    expect(run).toContain(`! jq -e '(.attempts | length) > 0 or has("halt")' "\${state}" >/dev/null && [ "\${legacy_has_memory}" = "false" ]`);
    expect(run).toContain('git add -f -- "${state}"');
    expect(run).toContain('if [ -z "${staged}" ]; then\n  exit 0\nfi');
  });
});

describe('cmdInit writes the loop workflows', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'specode-loops-'));
    writeFileSync(join(dir, 'package.json'), '{}');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('--factory adds the maintenance workflow, pinned to this version', async () => {
    const { result } = await cmdInit({ cwd: dir, greenfield: true, factory: true });
    expect(result?.written).toContain('.github/workflows/specode-maintenance.yml');
    expect(result?.written).not.toContain('.github/workflows/specode-remediate.yml');
    const yml = readFileSync(join(dir, '.github/workflows/specode-maintenance.yml'), 'utf8');
    expect(yml).toContain(`specode@${VERSION}`);
    expect(yml).not.toContain('@latest');
  });

  it('--with-remediation adds the loop and the main workflow, but leaves remediation.auto off', async () => {
    const { result } = await cmdInit({ cwd: dir, greenfield: true, 'with-remediation': true, force: true });
    expect(result?.written).toContain('.github/workflows/specode-remediate.yml');
    expect(result?.written).toContain('.github/workflows/specode.yml');
    // Until SPECODE_PUSH_TOKEN and the LLM key exist the loop cannot run, so a
    // failing card must still notify (auto: true would keep it silent).
    const cfg = parseConfig(readFileSync(join(dir, 'specode.yaml'), 'utf8'));
    expect(cfg.ok && cfg.value.remediation.auto).toBe(false);
  });
});
