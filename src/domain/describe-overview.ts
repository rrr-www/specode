/**
 * `specode describe` overview mode — a path-only roll-up of the repo into a
 * directory tree: file counts, specPaths coverage and the highest risk tier
 * each directory contains. LLM summaries may decorate real directory nodes
 * but can never fabricate one. Pure module — no file contents are read.
 */

import { mdCode, mdText } from './markdown-safe.js';
import type { RiskTier } from './risk-tier.js';
import { comparePaths } from './types.js';
import type { PosixPath } from './types.js';
import { describeText } from './describe-text.js';
import type { DescribeText } from './describe-text.js';

/** The overview root node — the repository as a whole. */
export const OVERVIEW_ROOT = '.';
/** Cap applied to a normalised LLM summary line. */
export const MAX_OVERVIEW_SUMMARY_CHARS = 200;

const TIER_RANK: Record<RiskTier, number> = { tier0: 0, tier1: 1, tier2: 2 };
const TIER_NAME: readonly RiskTier[] = ['tier0', 'tier1', 'tier2'];

/** One walked file, classified by the caller (path-only facts). */
export interface OverviewEntry {
  readonly path: PosixPath;
  readonly tier: RiskTier;
  readonly spec: boolean;
}

/** A directory that contains files — root plus every ancestor dir of a file. */
export interface OverviewNode {
  readonly path: PosixPath;
  readonly depth: number;
  /** Files under this directory, recursively. */
  readonly files: number;
  /** Of `files`, how many match specPaths. */
  readonly specFiles: number;
  /** Highest tier among the contained files; tier0 when empty. */
  readonly tier: RiskTier;
  /** Optional LLM one-liner; absent without the LLM pass. */
  readonly summary?: string;
}

/**
 * Roll entries up into directory nodes. Each file contributes to the root
 * and every ancestor directory; repeated paths count once. Output is sorted
 * (root first, then by path) and independent of input order.
 */
export function buildOverview(entries: readonly OverviewEntry[]): OverviewNode[] {
  const unique = new Map<string, OverviewEntry>();
  for (const e of entries) {
    const prev = unique.get(e.path);
    unique.set(
      e.path,
      prev === undefined
        ? e
        : { ...e, spec: prev.spec || e.spec, tier: TIER_NAME[Math.max(TIER_RANK[prev.tier], TIER_RANK[e.tier])] ?? 'tier0' },
    );
  }

  const acc = new Map<string, { files: number; specFiles: number; rank: number }>();
  const add = (dir: string, e: OverviewEntry): void => {
    const d = acc.get(dir) ?? { files: 0, specFiles: 0, rank: 0 };
    d.files += 1;
    if (e.spec) d.specFiles += 1;
    d.rank = Math.max(d.rank, TIER_RANK[e.tier]);
    acc.set(dir, d);
  };
  for (const e of unique.values()) {
    add(OVERVIEW_ROOT, e);
    const segs = e.path.split('/');
    for (let i = 1; i < segs.length; i++) add(segs.slice(0, i).join('/'), e);
  }

  const nodes: OverviewNode[] = [...acc.entries()].map(([path, d]) => ({
    path: path as PosixPath,
    depth: path === OVERVIEW_ROOT ? 0 : path.split('/').length,
    files: d.files,
    specFiles: d.specFiles,
    tier: TIER_NAME[d.rank] ?? 'tier0',
  }));
  if (nodes.length === 0) {
    nodes.push({ path: OVERVIEW_ROOT as PosixPath, depth: 0, files: 0, specFiles: 0, tier: 'tier0' });
  }
  nodes.sort((a, b) =>
    a.path === OVERVIEW_ROOT ? -1 : b.path === OVERVIEW_ROOT ? 1 : comparePaths(a.path, b.path),
  );
  return nodes;
}

export interface OverviewSummary {
  readonly dir: string;
  readonly summary: string;
}

/**
 * Decorate nodes with LLM one-liners. Summaries normalise to a single line
 * (whitespace collapsed) capped at MAX_OVERVIEW_SUMMARY_CHARS; empty text
 * and directories that are not real nodes are dropped — the LLM can never
 * invent a node.
 */
export function attachSummaries(
  nodes: readonly OverviewNode[],
  summaries: readonly OverviewSummary[],
): OverviewNode[] {
  const known = new Set<string>(nodes.map((n) => n.path));
  const byDir = new Map<string, string>();
  for (const s of summaries) {
    if (!known.has(s.dir) || byDir.has(s.dir)) continue;
    const text = s.summary.replace(/\s+/g, ' ').trim();
    if (text === '') continue;
    byDir.set(s.dir, text.length <= MAX_OVERVIEW_SUMMARY_CHARS ? text : `${text.slice(0, MAX_OVERVIEW_SUMMARY_CHARS - 1)}…`);
  }
  return nodes.map((n) => {
    const summary = byDir.get(n.path as string);
    return summary === undefined ? n : { ...n, summary };
  });
}

export interface OverviewDocInput {
  readonly nodes: readonly OverviewNode[];
  readonly llm: 'llm' | 'fallback' | 'disabled';
  /** Directories never offered to the LLM (cap or budget). */
  readonly llmOmittedDirs?: number;
}

/**
 * The overview document: one indented line per node —
 * `path — N files · M spec · tierK` plus the summary when present.
 * LLM summaries are marked as generated, and directories the LLM never
 * saw are counted so the tree does not pretend to full coverage.
 * Deterministic: identical inputs render byte-identically.
 */
export function renderOverviewDoc(input: OverviewDocInput, T: DescribeText = describeText('en')): string {
  const out: string[] = [T.title, '', T.overviewHeading, ''];
  for (const n of input.nodes) {
    const indent = '  '.repeat(n.depth);
    const stats = `${T.overviewFiles(n.files)} · ${T.overviewSpec(n.specFiles)} · ${n.tier}`;
    const summary = n.summary === undefined ? '' : ` — ${mdText(n.summary)}`;
    out.push(`${indent}- ${mdCode(n.path)} — ${stats}${summary}`);
  }
  if (input.llm === 'llm') {
    out.push('', T.overviewLlmNote);
    const omitted = input.llmOmittedDirs ?? 0;
    if (omitted > 0) out.push(T.overviewOmittedDirs(omitted));
  }
  out.push('');
  return `${out.join('\n')}\n`;
}
