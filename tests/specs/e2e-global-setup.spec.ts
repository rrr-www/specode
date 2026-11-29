/**
 * E2E global setup: watch-mode reruns rebuild the CLI, but a failed rebuild is
 * reported through Vitest instead of ending the watch session.
 */
import { describe, expect, it, vi } from 'vitest';
import setup from '../e2e/global-setup.js';
import type { WatchProject, WatchSpec } from '../e2e/global-setup.js';

type Rerun = (specs: readonly WatchSpec[]) => void | Promise<void>;

function fakeProject(): { project: WatchProject; rerun: () => Rerun } {
  let rerun: Rerun | undefined;
  const project: WatchProject = {
    onTestsRerun: (cb) => {
      rerun = cb;
    },
    vitest: { logger: { printError: vi.fn() } },
  };
  return {
    project,
    rerun: () => {
      expect(rerun).toBeTypeOf('function');
      return rerun as Rerun;
    },
  };
}

describe('e2e global setup: watch-mode rebuilds', () => {
  it('reports a failed rerun rebuild without throwing out of the watch callback', async () => {
    const { project, rerun } = fakeProject();
    const printError = vi.mocked(project.vitest.logger.printError);
    const fail = vi.fn();
    let builds = 0;
    setup(
      project,
      () => {
        builds += 1;
        if (builds === 2) throw new Error('esbuild failed');
      },
      fail,
    );

    await rerun()([{ project }]);
    expect(builds).toBe(2);
    expect(printError).toHaveBeenCalledOnce();
    expect(fail).toHaveBeenCalledOnce();
  });

  it('still fails setup when the initial build fails', () => {
    const { project } = fakeProject();
    const failure = new Error('esbuild failed');
    expect(() =>
      setup(project, () => {
        throw failure;
      }),
    ).toThrow(failure);
  });
});
