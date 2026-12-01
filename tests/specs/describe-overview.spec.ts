/**
 * `specode describe` overview mode — a deterministic, path-only roll-up of
 * the repository: a directory tree where each node reports how many files
 * it contains, how many of them are spec files (specPaths), and the
 * highest risk tier among them. LLM summaries may decorate nodes but are
 * never fabricated: they attach only to real directory paths. Pure domain
 * module — no file contents are read, so the overview scales to any repo.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  MAX_OVERVIEW_SUMMARY_CHARS,
  OVERVIEW_ROOT,
  attachSummaries,
  buildOverview,
  renderOverviewDoc,
} from '../../src/domain/describe-overview.js';
import type { OverviewEntry, OverviewNode } from '../../src/domain/describe-overview.js';
import { describeText } from '../../src/domain/describe-text.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { PosixPath } from '../../src/domain/types.js';
import type { RiskTier } from '../../src/domain/risk-tier.js';

const entry = (path: string, tier: RiskTier = 'tier1', spec = false): OverviewEntry => ({
  path: toPosixPath(path),
  tier,
  spec,
});

const node = (nodes: readonly OverviewNode[], path: string): OverviewNode | undefined =>
  nodes.find((n) => n.path === (path as PosixPath));

describe('buildOverview: tree construction', () => {
  it('always emits a root node named `.` at depth 0', () => {
    const nodes = buildOverview([entry('src/a.ts')]);
    expect(nodes[0]?.path).toBe(OVERVIEW_ROOT);
    expect(nodes[0]?.depth).toBe(0);
  });

  it('an empty repository still produces a root node with zero files and tier0', () => {
    const nodes = buildOverview([]);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({ path: OVERVIEW_ROOT, files: 0, specFiles: 0, tier: 'tier0' });
  });

  it('emits one node per directory that contains files, recursively', () => {
    const nodes = buildOverview([entry('src/domain/a.ts'), entry('src/cli/b.ts'), entry('README.md')]);
    const paths = nodes.map((n) => n.path);
    expect(paths).toContain(OVERVIEW_ROOT);
    expect(paths).toContain('src');
    expect(paths).toContain('src/domain');
    expect(paths).toContain('src/cli');
    // README.md sits directly at the root: it makes no node of its own.
    expect(paths).not.toContain('README.md');
    expect(paths).toHaveLength(4);
  });

  it('intermediate directories appear even with no direct files', () => {
    const nodes = buildOverview([entry('a/b/c/deep.ts')]);
    const paths = nodes.map((n) => n.path);
    for (const p of ['a', 'a/b', 'a/b/c']) expect(paths).toContain(p);
    expect(node(nodes, 'a/b')?.files).toBe(1);
  });

  it('counts files recursively at every level', () => {
    const nodes = buildOverview([
      entry('src/a.ts'),
      entry('src/sub/b.ts'),
      entry('src/sub/c.ts'),
      entry('top.ts'),
    ]);
    expect(node(nodes, OVERVIEW_ROOT)?.files).toBe(4);
    expect(node(nodes, 'src')?.files).toBe(3);
    expect(node(nodes, 'src/sub')?.files).toBe(2);
  });

  it('dedupes repeated paths so each file is counted once', () => {
    const nodes = buildOverview([entry('src/a.ts'), entry('src/a.ts')]);
    expect(node(nodes, 'src')?.files).toBe(1);
  });

  it('depth equals the number of path segments in the directory', () => {
    const nodes = buildOverview([entry('a/b/c.ts')]);
    expect(node(nodes, 'a')?.depth).toBe(1);
    expect(node(nodes, 'a/b')?.depth).toBe(2);
  });

  it('nodes are sorted by path with the root first, independent of input order', () => {
    const a = buildOverview([entry('z/y/f.ts'), entry('src/a.ts'), entry('a.ts')]);
    const b = buildOverview([entry('a.ts'), entry('z/y/f.ts'), entry('src/a.ts')]);
    expect(a.map((n) => n.path)).toEqual(b.map((n) => n.path));
    expect(a[0]?.path).toBe(OVERVIEW_ROOT);
    const rest = a.slice(1).map((n) => n.path);
    expect(rest).toEqual([...rest].sort());
  });
});

describe('buildOverview: spec coverage', () => {
  it('counts spec-flagged files separately, recursively', () => {
    const nodes = buildOverview([
      entry('src/a.ts', 'tier1'),
      entry('tests/a.spec.ts', 'tier2', true),
      entry('tests/deep/b.spec.ts', 'tier2', true),
    ]);
    expect(node(nodes, OVERVIEW_ROOT)?.specFiles).toBe(2);
    expect(node(nodes, 'tests')?.specFiles).toBe(2);
    expect(node(nodes, 'tests/deep')?.specFiles).toBe(1);
    expect(node(nodes, 'src')?.specFiles).toBe(0);
  });
});

describe('buildOverview: risk tier annotation', () => {
  it('a directory reports the highest tier among the files it contains', () => {
    const nodes = buildOverview([entry('src/a.ts', 'tier0'), entry('src/b.ts', 'tier2')]);
    expect(node(nodes, 'src')?.tier).toBe('tier2');
  });

  it('tier2 outranks tier1 and tier0; the root reflects the whole repo', () => {
    const nodes = buildOverview([entry('docs/x.md', 'tier0'), entry('src/domain/y.ts', 'tier2')]);
    expect(node(nodes, 'docs')?.tier).toBe('tier0');
    expect(node(nodes, 'src/domain')?.tier).toBe('tier2');
    expect(node(nodes, 'src')?.tier).toBe('tier2');
    expect(node(nodes, OVERVIEW_ROOT)?.tier).toBe('tier2');
  });
});

describe('attachSummaries', () => {
  const base = buildOverview([entry('src/a.ts'), entry('docs/b.md', 'tier0')]);

  it('attaches a one-line summary to a real directory node', () => {
    const nodes = attachSummaries(base, [{ dir: 'src', summary: 'business logic' }]);
    expect(node(nodes, 'src')?.summary).toBe('business logic');
    expect(node(nodes, 'docs')?.summary).toBeUndefined();
  });

  it('attaches to the root via `.`', () => {
    const nodes = attachSummaries(base, [{ dir: OVERVIEW_ROOT, summary: 'the whole repo' }]);
    expect(node(nodes, OVERVIEW_ROOT)?.summary).toBe('the whole repo');
  });

  it('drops summaries for paths that are not nodes — nothing is fabricated', () => {
    const nodes = attachSummaries(base, [
      { dir: 'lib', summary: 'invented' },
      { dir: 'src/deeper', summary: 'invented' },
      { dir: 'src/a.ts', summary: 'a file is not a node' },
    ]);
    expect(nodes.every((n) => n.summary === undefined)).toBe(true);
  });

  it('normalises whitespace to a single line and caps the length', () => {
    const long = `  line one\n\n  line two  ${'x'.repeat(400)}`;
    const nodes = attachSummaries(base, [{ dir: 'src', summary: long }]);
    const s = node(nodes, 'src')?.summary ?? '';
    expect(s).not.toMatch(/\s{2,}/);
    expect(s.length).toBeLessThanOrEqual(MAX_OVERVIEW_SUMMARY_CHARS);
  });

  it('ignores empty or whitespace-only summaries', () => {
    const nodes = attachSummaries(base, [{ dir: 'src', summary: '   \n ' }]);
    expect(node(nodes, 'src')?.summary).toBeUndefined();
  });

  it('does not reorder or drop nodes', () => {
    const nodes = attachSummaries(base, [{ dir: 'src', summary: 's' }]);
    expect(nodes.map((n) => n.path)).toEqual(base.map((n) => n.path));
  });
});

describe('renderOverviewDoc', () => {
  const nodes = buildOverview([
    entry('src/domain/a.ts', 'tier2'),
    entry('src/cli/b.ts', 'tier1'),
    entry('docs/c.md', 'tier0'),
    entry('tests/a.spec.ts', 'tier2', true),
  ]);

  it('renders title, overview heading and one indented line per node', () => {
    const md = renderOverviewDoc({ nodes, llm: 'disabled' });
    expect(md).toContain('# specode describe');
    expect(md).toContain('## Overview');
    expect(md).toContain('`.`');
    expect(md).toContain('`src`');
    expect(md).toContain('`src/domain`');
    // depth-2 nodes are indented further than depth-1
    const domainLine = md.split('\n').find((l) => l.includes('`src/domain`')) ?? '';
    const srcLine = md.split('\n').find((l) => l.includes('`src`') && !l.includes('domain')) ?? '';
    expect(domainLine.indexOf('-')).toBeGreaterThan(srcLine.indexOf('-'));
  });

  it('shows file counts, spec counts and the tier badge per node', () => {
    const md = renderOverviewDoc({ nodes, llm: 'disabled' });
    const domain = md.split('\n').find((l) => l.includes('`src/domain`')) ?? '';
    expect(domain).toContain('1');
    expect(domain).toContain('tier2');
  });

  it('appends the node summary when present and marks unverified text', () => {
    const withSummary = attachSummaries(nodes, [{ dir: 'src', summary: '<b>html</b> & words' }]);
    const md = renderOverviewDoc({ nodes: withSummary, llm: 'llm' });
    const src = md.split('\n').find((l) => l.includes('`src`') && !l.includes('`src/')) ?? '';
    expect(src).toContain('words');
    // untrusted LLM text is markdown-escaped, not raw HTML
    expect(src).not.toContain('<b>');
  });

  it('is deterministic and ends with a newline', () => {
    const a = renderOverviewDoc({ nodes, llm: 'disabled' });
    const b = renderOverviewDoc({ nodes, llm: 'disabled' });
    expect(a).toBe(b);
    expect(a.endsWith('\n')).toBe(true);
  });

  it('renders the Japanese catalog when asked', () => {
    const md = renderOverviewDoc({ nodes, llm: 'disabled' }, describeText('ja'));
    expect(md).toContain('## 概要');
  });
});

describe('renderOverviewDoc: LLM provenance', () => {
  const T = describeText('en');
  const nodes = attachSummaries(buildOverview([entry('src/a.ts'), entry('docs/b.md', 'tier0')]), [
    { dir: 'src', summary: 'source modules' },
  ]);

  it('marks the document as carrying LLM summaries only in llm mode', () => {
    expect(renderOverviewDoc({ nodes, llm: 'llm' })).toContain(T.overviewLlmNote);
    for (const llm of ['disabled', 'fallback'] as const) {
      expect(renderOverviewDoc({ nodes, llm })).not.toContain(T.overviewLlmNote);
    }
  });

  it('reports directories the LLM was never offered — llm mode only, and only when nonzero', () => {
    const md = renderOverviewDoc({ nodes, llm: 'llm', llmOmittedDirs: 2 });
    expect(md).toContain(T.overviewOmittedDirs(2));
    expect(renderOverviewDoc({ nodes, llm: 'llm', llmOmittedDirs: 0 })).not.toContain('directories');
    expect(renderOverviewDoc({ nodes, llm: 'disabled', llmOmittedDirs: 3 })).not.toContain(
      T.overviewOmittedDirs(3),
    );
    expect(renderOverviewDoc({ nodes, llm: 'fallback', llmOmittedDirs: 3 })).not.toContain(
      T.overviewOmittedDirs(3),
    );
  });
});

describe('invariants (property)', () => {
  const arbEntry = fc.record({
    path: fc
      .array(fc.stringMatching(/^[a-z][a-z0-9_]{0,7}$/), { minLength: 1, maxLength: 4 })
      .map((segs) => `${segs.join('/')}.ts`),
    tier: fc.constantFrom<RiskTier>('tier0', 'tier1', 'tier2'),
    spec: fc.boolean(),
  });

  it('the root accounts for every entry; specFiles never exceeds files', () => {
    fc.assert(
      fc.property(fc.array(arbEntry, { maxLength: 40 }), (raw) => {
        const entries = raw.map((e) => ({ ...e, path: toPosixPath(e.path) }));
        const nodes = buildOverview(entries);
        const unique = new Set(entries.map((e) => e.path)).size;
        const root = nodes[0];
        expect(root?.path).toBe(OVERVIEW_ROOT);
        expect(root?.files).toBe(unique);
        for (const n of nodes) expect(n.specFiles).toBeLessThanOrEqual(n.files);
      }),
    );
  });

  it('every non-root node is a directory prefix of at least one entry', () => {
    fc.assert(
      fc.property(fc.array(arbEntry, { maxLength: 40 }), (raw) => {
        const entries = raw.map((e) => ({ ...e, path: toPosixPath(e.path) }));
        const nodes = buildOverview(entries);
        const dirs = new Set(entries.map((e) => e.path.slice(0, e.path.lastIndexOf('/'))));
        for (const n of nodes.slice(1)) {
          const isPrefix = [...dirs].some((d) => d === n.path || d.startsWith(`${n.path}/`));
          expect(isPrefix).toBe(true);
        }
      }),
    );
  });

  it('output is invariant under input permutation', () => {
    fc.assert(
      fc.property(fc.array(arbEntry, { minLength: 2, maxLength: 30 }), (raw) => {
        const entries = raw.map((e) => ({ ...e, path: toPosixPath(e.path) }));
        const shuffled = [...entries].reverse();
        expect(buildOverview(shuffled)).toEqual(buildOverview(entries));
      }),
    );
  });
});
