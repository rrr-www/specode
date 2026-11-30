/**
 * Tier-0 auto-merge must not be armed by a run that verified an older head:
 * runs are serialised per PR (the newest cancels the rest) and the enable
 * call is pinned to the head SHA this run checked.
 */
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { TIER0_AUTOMERGE_YML, WORKFLOW_YML } from '../../src/templates/workflow.js';

interface Step {
  if?: string;
  env?: Record<string, string>;
  run?: string;
}
interface Workflow {
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  jobs: Record<string, { steps: Step[] }>;
}
const load = (y: string): Workflow => parseYaml(y) as Workflow;
const PR_NUMBER = '${{ github.event.pull_request.number }}';

describe('per-PR concurrency', () => {
  it.each([
    ['specode', WORKFLOW_YML],
    ['specode-tier0-automerge', TIER0_AUTOMERGE_YML],
  ])('%s: one run per PR, the newest cancels older ones', (_n, yml) => {
    const c = load(yml).concurrency;
    expect(c?.['cancel-in-progress']).toBe(true);
    expect(c?.group).toContain(PR_NUMBER);
  });

  it('the two workflows do not share a group (they must not cancel each other)', () => {
    const groups = [WORKFLOW_YML, TIER0_AUTOMERGE_YML].map((y) => load(y).concurrency?.group);
    expect(new Set(groups).size).toBe(2);
    expect(load(TIER0_AUTOMERGE_YML).concurrency?.group).toBe(`specode-tier0-automerge-${PR_NUMBER}`);
  });
});

describe('auto-merge is enabled only for the head SHA this run verified', () => {
  const steps = Object.values(load(TIER0_AUTOMERGE_YML).jobs).flatMap((j) => j.steps);
  const enable = steps.find((s) => s.run?.includes('--auto') === true);

  it('passes --match-head-commit with the event head SHA, through env', () => {
    expect(enable?.env?.['HEAD_SHA']).toBe('${{ github.event.pull_request.head.sha }}');
    expect(enable?.run).toBe('gh pr merge "${PR_NUMBER}" --auto --squash --match-head-commit "${HEAD_SHA}"');
  });

  it('no run: script of the workflow expands an expression inline', () => {
    for (const s of steps) expect(s.run ?? '').not.toContain('${{');
  });

  it('the gate still decides: the enable condition requires its output', () => {
    // The same-repository clause only keeps fork pull requests (read-only
    // token) from arming; the gate output stays the deciding condition.
    expect(enable?.if).toBe(
      "steps.gate.outputs.automerge == 'true' && github.event.pull_request.head.repo.full_name == github.repository",
    );
  });
});
