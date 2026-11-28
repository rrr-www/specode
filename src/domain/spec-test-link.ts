/**
 * Reverse-Spec ↔ test linkage: decide, without trusting the LLM, whether
 * each spec item's free-text `testRef` points at a real spec/test.
 *
 * Accepted `testRef` grammar (after trimming wrapping backticks / quotes):
 *   <path>                     tests/specs/x.spec.ts
 *   <path>:<line>[:<col>]      tests/specs/x.spec.ts:18
 *   <path>#L<line>             tests/specs/x.spec.ts#L18
 *   <path> L<line> | line <n>  tests/specs/x.spec.ts L18
 *   <path>::<test name>        tests/test_x.py::TestA::test_b
 *   <test name>                anything else; must equal an added test name
 * Paths are normalised to POSIX (`\` → `/`, `./` and `.` segments dropped);
 * absolute paths, drive letters and `..` segments are rejected.
 * Pure module.
 */

import type { PosixPath } from './types.js';
import { TEST_FILE_RE } from './change-insights.js';

export type TestLink = 'linked' | 'unverified' | 'missing';

export type ParsedTestRef =
  | { readonly kind: 'path'; readonly path: string; readonly line?: number; readonly name?: string }
  | { readonly kind: 'name'; readonly name: string };

export interface TestLinkContext {
  /** Matches the configured `specPaths` globs. */
  readonly isSpecPath: (p: PosixPath) => boolean;
  /** Spec/test files that exist (resolved spec files plus changed test files). */
  readonly knownSpecFiles: ReadonlySet<string>;
  /** Line counts where known; a path without one accepts any line ≥ 1. */
  readonly lineCounts: ReadonlyMap<string, number>;
  /** Test names added in this change (exact match only). */
  readonly addedTestNames: readonly string[];
}

const WRAP = /^[`'"\s]+|[`'"\s]+$/g;
const LINE_SUFFIX = /^(.+?)(?::(\d+)(?::\d+)?|#L(\d+))$/;
const SPACED_LINE = /^(\S+)\s+(?:line\s*|L)(\d+)$/i;
const PATH_SHAPE = /[/\\]|\.[A-Za-z0-9]+$/;

/** POSIX, repo-relative path or null when it is empty or leaves the repository. */
function normalisePath(raw: string): string | null {
  const p = raw.replace(/\\/g, '/');
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return null;
  const segs = p.split('/').filter((s) => s !== '' && s !== '.');
  if (segs.length === 0 || segs.includes('..')) return null;
  return segs.join('/');
}

function pathRef(rawPath: string, line: string | undefined): ParsedTestRef | null {
  const path = normalisePath(rawPath);
  if (path === null) return null;
  return line === undefined ? { kind: 'path', path } : { kind: 'path', path, line: Number(line) };
}

/** Parse a `testRef` per the grammar above; null when it names nothing usable. */
export function parseTestRef(ref: string): ParsedTestRef | null {
  const s = ref.replace(WRAP, '');
  if (s === '') return null;
  const sep = s.indexOf('::');
  if (sep >= 0) {
    const name = s.slice(sep + 2).trim();
    const path = normalisePath(s.slice(0, sep).trim());
    return path === null || name === '' ? null : { kind: 'path', path, name };
  }
  const spaced = SPACED_LINE.exec(s);
  if (spaced?.[1] !== undefined && PATH_SHAPE.test(spaced[1])) return pathRef(spaced[1], spaced[2]);
  // `:<line>` and `#L<line>` anchor at the end, so the path may contain spaces.
  const m = LINE_SUFFIX.exec(s);
  const head = m?.[1] ?? s;
  if (PATH_SHAPE.test(head)) return pathRef(head, m?.[2] ?? m?.[3]);
  return { kind: 'name', name: s };
}

function isKnownSpec(path: string, ctx: TestLinkContext): boolean {
  return ctx.knownSpecFiles.has(path) && (ctx.isSpecPath(path as PosixPath) || TEST_FILE_RE.test(path));
}

/** Classify one item's test reference (deterministic; never trusts the claim). */
export function classifyTestLink(testRef: string | undefined, ctx: TestLinkContext): TestLink {
  const bare = testRef?.replace(WRAP, '') ?? '';
  if (bare === '') return 'missing';
  if (ctx.addedTestNames.includes(bare)) return 'linked';
  const ref = parseTestRef(bare);
  if (ref === null) return 'unverified';
  if (ref.kind === 'name' || !isKnownSpec(ref.path, ctx)) return 'unverified';
  if (ref.line === undefined) return 'linked';
  const count = ctx.lineCounts.get(ref.path);
  return ref.line >= 1 && (count === undefined || ref.line <= count) ? 'linked' : 'unverified';
}

/** Attach `testLink` to every item, keeping all other fields. */
export function linkTests<T extends { readonly testRef?: string }>(
  items: readonly T[],
  ctx: TestLinkContext,
): (T & { readonly testLink: TestLink })[] {
  return items.map((it) => ({ ...it, testLink: classifyTestLink(it.testRef, ctx) }));
}

/** Items classified as not backed by a test (unclassified items never count). */
export function testLinkGaps(items: readonly { readonly testLink?: TestLink }[]): number {
  return items.filter((it) => it.testLink === 'missing' || it.testLink === 'unverified').length;
}
