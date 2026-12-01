/**
 * Overview mode of `specode describe` (no targets): a path-only roll-up —
 * directory tree with file counts, specPaths coverage and tier annotation.
 * File contents are never read; the optional LLM pass sees directory + file
 * names only.
 */

import picomatch from 'picomatch';
import type { CommandOutcome } from '../errors.js';
import { generateOverviewSummaries } from '../../adapters/llm-describe.js';
import { LlmBudget } from '../../adapters/llm.js';
import type { FetchFn } from '../../adapters/llm.js';
import { attachSummaries, buildOverview, OVERVIEW_ROOT, renderOverviewDoc } from '../../domain/describe-overview.js';
import type { OverviewEntry } from '../../domain/describe-overview.js';
import { fileTier } from '../../domain/risk-tier.js';
import { specGlobs } from '../../domain/config.js';
import type { SpecodeConfig } from '../../domain/config.js';
import { describeText } from '../../domain/describe-text.js';
import type { Locale } from '../../domain/locale.js';
import type { PosixPath } from '../../domain/types.js';
import type { DescribeResult } from './describe.js';

export async function describeOverview(
  config: SpecodeConfig,
  options: Record<string, string | boolean | undefined>,
  deps: { env?: Record<string, string | undefined>; fetchFn?: FetchFn; locale?: Locale },
  walked: readonly PosixPath[],
): Promise<CommandOutcome<DescribeResult>> {
  const isSpec = picomatch([...specGlobs(config)], { dot: true });
  const entries: OverviewEntry[] = walked.map((path) => ({
    path,
    tier: fileTier(path, config.riskTiers),
    spec: isSpec(path),
  }));
  let nodes = buildOverview(entries);

  let llm: DescribeResult['llm'] = 'disabled';
  let llmOmittedDirs = 0;
  if (options['no-llm'] !== true) {
    const namesByDir = new Map<string, string[]>();
    const push = (dir: string, name: string): void => {
      namesByDir.set(dir, [...(namesByDir.get(dir) ?? []), name]);
    };
    for (const p of walked) {
      const i = (p as string).lastIndexOf('/');
      push(i === -1 ? OVERVIEW_ROOT : (p as string).slice(0, i), (p as string).slice(i + 1));
    }
    // Container dirs hold no files directly — send subdir names (with a
    // trailing slash) so the LLM has signal for them too.
    for (const n of nodes) {
      if (n.path === OVERVIEW_ROOT) continue;
      const i = (n.path as string).lastIndexOf('/');
      push(i === -1 ? OVERVIEW_ROOT : (n.path as string).slice(0, i), `${(n.path as string).slice(i + 1)}/`);
    }
    const res = await generateOverviewSummaries(
      { dirs: nodes.map((n) => ({ dir: n.path as string, files: namesByDir.get(n.path as string) ?? [] })) },
      deps.env ?? process.env,
      { budget: new LlmBudget(config.llm), ...(deps.fetchFn !== undefined ? { fetchFn: deps.fetchFn } : {}) },
    );
    if (res.status === 'ok') {
      llm = 'llm';
      const sent = new Set(res.sentDirs);
      llmOmittedDirs = nodes.filter((n) => !sent.has(n.path as string)).length;
      nodes = attachSummaries(nodes, res.summaries);
    } else {
      llm = 'fallback';
    }
  }

  const markdown = renderOverviewDoc(
    { nodes, llm, llmOmittedDirs },
    describeText(deps.locale ?? 'en'),
  );
  return {
    result: {
      exitCode: 0,
      markdown,
      files: [],
      skipped: [],
      drafts: [],
      descriptions: [],
      overview: nodes,
      llm,
    },
  };
}
