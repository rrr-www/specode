/**
 * `specode describe [target...]` — code-to-spec document (deep path).
 * Targets are positional: paths relative to the specode root, directories,
 * or glob patterns matched against the repo's files. With no target the
 * command renders an overview — a directory tree with file counts, spec
 * coverage and tier annotation. Emits a Markdown document (Description +
 * Spec draft, or Overview) to stdout / `--json`; advisory only, it writes
 * nothing and always exits 0 on success.
 */

import { join, posix } from 'node:path';
import picomatch from 'picomatch';
import { loadConfigSources } from '../pipeline.js';
import { optString } from '../args.js';
import type { CommandOutcome } from '../errors.js';
import { errorOutcome } from '../errors.js';
import { isDirectory, readRegularFile, walkFiles } from '../../adapters/fs.js';
import { generateDescription } from '../../adapters/llm-describe.js';
import { LlmBudget } from '../../adapters/llm.js';
import type { FetchFn } from '../../adapters/llm.js';
import {
  MAX_DESCRIBE_FILE_CHARS,
  MAX_DESCRIBE_FILES,
  draftsFromOutline,
  mergeDrafts,
  outlineFile,
  renderDescribeDoc,
  verifyItems,
} from '../../domain/describe.js';
import type { DescribeItem, FileOutline, SpecDraft } from '../../domain/describe.js';
import type { OverviewNode } from '../../domain/describe-overview.js';
import { describeText } from '../../domain/describe-text.js';
import type { Locale } from '../../domain/locale.js';
import { comparePaths } from '../../domain/types.js';
import type { PosixPath } from '../../domain/types.js';
import { describeOverview } from './describe-overview.js';

export interface DescribeSkipped {
  readonly path: string;
  readonly reason: 'outside' | 'missing' | 'not_regular' | 'unreadable' | 'no_match' | 'over_limit';
}

export interface DescribedFile {
  readonly path: string;
  readonly lineCount: number;
  readonly truncated: boolean;
}

export interface DescribeResult {
  readonly exitCode: 0;
  readonly markdown: string;
  readonly files: readonly DescribedFile[];
  readonly skipped: readonly DescribeSkipped[];
  readonly drafts: readonly SpecDraft[];
  readonly descriptions: readonly DescribeItem[];
  /** Directory roll-up — present when the command ran with no targets. */
  readonly overview?: readonly OverviewNode[];
  readonly llm: 'llm' | 'fallback' | 'disabled';
}

const GLOB_CHARS = /[*?[\]{}]/;

/** A positional resolves to repo-relative paths, or to one skipped entry. */
async function resolvePositional(
  root: string,
  positional: string,
  walked: readonly PosixPath[],
): Promise<{ paths: PosixPath[]; skip?: DescribeSkipped }> {
  if (positional.startsWith('/') || /^[A-Za-z]:[\\/]/.test(positional) || positional.split('/').includes('..')) {
    return { paths: [], skip: { path: positional, reason: 'outside' } };
  }
  const rel = posix.normalize(positional.replace(/\/+$/, ''));
  if (rel === '.') {
    return positional.replace(/\/+$/, '') === ''
      ? { paths: [], skip: { path: positional, reason: 'no_match' } }
      : { paths: [...walked] };
  }
  if (GLOB_CHARS.test(rel)) {
    const is = picomatch([rel], { dot: true });
    const hits = walked.filter((f) => is(f));
    return hits.length === 0 ? { paths: [], skip: { path: positional, reason: 'no_match' } } : { paths: hits };
  }
  const abs = join(root, rel);
  if (await isDirectory(abs)) {
    const under = walked.filter((f) => f.startsWith(`${rel}/`));
    return under.length === 0 ? { paths: [], skip: { path: positional, reason: 'no_match' } } : { paths: under };
  }
  const read = await readRegularFile(abs, root);
  if (read.kind === 'file') return { paths: [rel as PosixPath] };
  return { paths: [], skip: { path: positional, reason: read.kind } };
}

function noTarget(): CommandOutcome<DescribeResult> {
  const message = 'nothing to describe — pass at least one file, directory or glob that resolves inside the repository';
  return {
    error: message,
    failure: {
      code: 'DESCRIBE_NO_TARGET',
      message,
      why: '`specode describe` only describes files it can read under the specode root.',
      fix: 'Pass a path, directory or glob inside the repo, e.g. `specode describe src/foo.ts` or `specode describe "src/**"`.',
    },
  };
}

export async function cmdDescribe(
  options: Record<string, string | boolean | undefined>,
  positionals: readonly string[],
  deps: { env?: Record<string, string | undefined>; fetchFn?: FetchFn; locale?: Locale } = {},
): Promise<CommandOutcome<DescribeResult>> {
  const cwd = optString(options, 'cwd') ?? process.cwd();
  try {
    const { config, root } = await loadConfigSources(cwd, optString(options, 'config'));
    const walked = await walkFiles(root);
    if (positionals.length === 0) return describeOverview(config, options, deps, walked);
    const skipped: DescribeSkipped[] = [];
    const targets = new Set<string>();
    for (const p of positionals) {
      const r = await resolvePositional(root, p, walked);
      if (r.skip !== undefined) skipped.push(r.skip);
      for (const f of r.paths) targets.add(f as string);
    }
    const all = [...targets].sort(comparePaths);
    const resolved = all.slice(0, MAX_DESCRIBE_FILES);
    for (const extra of all.slice(MAX_DESCRIBE_FILES)) skipped.push({ path: extra, reason: 'over_limit' });
    if (resolved.length === 0) return noTarget();

    const outlines: FileOutline[] = [];
    const contents = new Map<string, string>();
    for (const rel of resolved) {
      const read = await readRegularFile(join(root, rel), root);
      if (read.kind !== 'file') {
        skipped.push({ path: rel, reason: read.kind });
        continue;
      }
      const truncated = read.content.length > MAX_DESCRIBE_FILE_CHARS;
      const content = truncated ? read.content.slice(0, MAX_DESCRIBE_FILE_CHARS) : read.content;
      contents.set(rel, content);
      outlines.push(outlineFile({ path: rel as PosixPath, content, truncated }));
    }
    if (outlines.length === 0) return noTarget();

    const locale = deps.locale ?? 'en';
    const T = describeText(locale);
    const lineCounts = new Map<string, number>(outlines.map((o) => [o.path as string, o.lineCount]));
    const staticDrafts = outlines.flatMap((o) => draftsFromOutline(o, T));

    let llm: DescribeResult['llm'] = 'disabled';
    let descriptions: DescribeItem[] = [];
    let drafts = staticDrafts;
    if (options['no-llm'] !== true) {
      const res = await generateDescription(
        { files: outlines.map((o) => ({ path: o.path as string, content: contents.get(o.path as string) ?? '' })) },
        deps.env ?? process.env,
        { budget: new LlmBudget(config.llm), ...(deps.fetchFn !== undefined ? { fetchFn: deps.fetchFn } : {}) },
      );
      if (res.status === 'ok') {
        llm = 'llm';
        const sent = new Set(res.sentFiles);
        descriptions = verifyItems(
          res.descriptions.filter((d) => sent.has(d.file as string)).map((d) => ({ file: d.file, line: d.line, text: d.summary })),
          lineCounts,
        );
        drafts = mergeDrafts(
          staticDrafts,
          res.drafts.filter((d) => sent.has(d.file as string)).map((d) => ({ file: d.file, line: d.line, text: d.statement, source: 'llm' as const })),
          lineCounts,
        );
      } else {
        llm = 'fallback';
      }
    }

    const markdown = renderDescribeDoc(
      { files: outlines, drafts, llm, skipped: skipped.map((s) => ({ path: s.path as PosixPath, reason: s.reason })), descriptions },
      T,
    );
    return {
      result: {
        exitCode: 0,
        markdown,
        files: outlines.map((o) => ({ path: o.path as string, lineCount: o.lineCount, truncated: o.truncated })),
        skipped,
        drafts,
        descriptions,
        llm,
      },
    };
  } catch (e) {
    const failed = errorOutcome(e);
    if (failed === null) throw e;
    return failed;
  }
}
