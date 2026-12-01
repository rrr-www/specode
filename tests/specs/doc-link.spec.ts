/**
 * Doc↔implementation linkage specs (`docLinks`):
 * - markdown docs claim machine-checkable references — internal links and
 *   anchors, `` `specode <cmd>` `` names, top-level keys of yaml fences that
 *   look like specode.yaml, and opt-in `<!-- specode:ref path[:line] -->`
 *   markers. `specode check` verifies every claim deterministically and
 *   reports DOC_LINK violations with file:line / Why / Fix.
 * - references that still resolve feed an advisory card section listing the
 *   docs pointing at files the PR changed.
 * Pure extraction rules: links and markers are scanned only OUTSIDE fenced
 * code; `specode <cmd>` is scanned in inline code AND at line start inside
 * shell-ish fences (bash/sh/zsh/console/terminal/none); yaml fences are
 * scanned ONLY for top-level config keys, and only when at least one known
 * key is present (fragments stay silent).
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  checkDocLinks,
  docsReferencing,
  extractDocRefs,
  headingSlugs,
  renderDocLinks,
  slugifyHeading,
} from '../../src/domain/doc-link.js';
import type { DocLinkContext, DocRef } from '../../src/domain/doc-link.js';
import { CONFIG_TOP_KEYS } from '../../src/domain/config-schema.js';
import { cardText } from '../../src/domain/decision-card-text.js';
import type { PosixPath } from '../../src/domain/types.js';

const COMMANDS = new Set(['check', 'lock', 'card', 'ci', 'mutate', 'evidence', 'remediate', 'audit', 'init', 'learn', 'describe', 'impact', 'gc', 'forge', 'stats']);
const KEYS = new Set(CONFIG_TOP_KEYS);

function ctx(files: Record<string, string>, over: Partial<DocLinkContext> = {}): DocLinkContext {
  return {
    exists: (p) => p in files,
    isDir: (p) => Object.keys(files).some((f) => f.startsWith(`${p}/`)),
    textOf: (p) => files[p] ?? null,
    commands: COMMANDS,
    configKeys: KEYS,
    ...over,
  };
}

function doc(text: string, path = 'docs/guide.md'): { path: PosixPath; text: string } {
  return { path: path as PosixPath, text };
}

describe('slugifyHeading', () => {
  it.each([
    ['check を使い分ける', 'check-を使い分ける'],
    ['language（表示する言語）', 'language表示する言語'],
    ['remediate：違反を AI に直させる', 'remediate違反を-ai-に直させる'],
    ['6. 設定リファレンス（`specode.yaml`）', '6-設定リファレンスspecodeyaml'],
    ['Deep Path', 'deep-path'],
    ['mutation：ミューテーションテスト', 'mutationミューテーションテスト'],
  ])('%s → %s', (input, expected) => {
    expect(slugifyHeading(input)).toBe(expected);
  });

  it('PBT: slugs are lowercase, idempotent and contain only slug characters', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const slug = slugifyHeading(s);
        expect(slug).toBe(slug.toLowerCase());
        expect(slug).toMatch(/^[\p{L}\p{N}\p{M}_-]*$/u);
        expect(slugifyHeading(slug)).toBe(slug);
      }),
    );
  });
});

describe('headingSlugs', () => {
  it('collects ATX headings and dedupes repeated slugs with -1 suffixes', () => {
    const slugs = headingSlugs('# A\n\n## 同じ\n\n### 同じ\n');
    expect(slugs.has('a')).toBe(true);
    expect(slugs.has('同じ')).toBe(true);
    expect(slugs.has('同じ-1')).toBe(true);
    expect(slugs.has('同じ-2')).toBe(false);
  });

  it('ignores `#` lines inside fenced code blocks', () => {
    const slugs = headingSlugs('# Real\n\n```\n# specode describe\n```\n');
    expect(slugs.has('real')).toBe(true);
    expect(slugs.has('specode-describe')).toBe(false);
  });

  it('collects setext headings; a `---` after a blank line stays a thematic break', () => {
    const slugs = headingSlugs('Title\n=====\n\nPara\n---\n\n---\n');
    expect(slugs.has('title')).toBe(true);
    expect(slugs.has('para')).toBe(true);
  });
});

describe('extractDocRefs', () => {
  it('resolves links relative to the doc file, keeps the anchor', () => {
    const refs = extractDocRefs(
      'docs/ja/guide.md' as PosixPath,
      '[next](./deep-path.md#mutateテストの強さを確かめる) and [top](../../README.md)\n',
    );
    expect(refs).toHaveLength(2);
    expect(refs[0]).toMatchObject({ kind: 'link', line: 1, target: 'docs/ja/deep-path.md', anchor: 'mutateテストの強さを確かめる' });
    expect(refs[1]).toMatchObject({ kind: 'link', target: 'README.md' });
  });

  it('keeps same-file anchors pointed at the doc itself', () => {
    const [r] = extractDocRefs('docs/a.md' as PosixPath, '[toc](#目次)\n');
    expect(r).toMatchObject({ kind: 'link', target: 'docs/a.md', anchor: '目次' });
  });

  it('skips external links and bare URLs but keeps images to repo files', () => {
    const refs = extractDocRefs(
      'd.md' as PosixPath,
      '[site](https://example.com) [m](mailto:a@b.c) ![i](./img/logo.png) [a](./a.md)\n',
    );
    expect(refs.map((r) => r.target)).toEqual(['img/logo.png', 'a.md']);
  });

  it('reads `specode <cmd>` in inline code; flags and file names are not commands', () => {
    const refs = extractDocRefs(
      'd.md' as PosixPath,
      '`specode check` / `specode --json` / `specode.yaml` / `npx specode mutate`\n',
    );
    expect(refs.map((r) => r.command)).toEqual(['check', 'mutate']);
  });

  it('does not split a longer token — `specode toString` is prose about a rejection', () => {
    expect(extractDocRefs('d.md' as PosixPath, '`specode toString` / `constructor`\n')).toHaveLength(0);
  });

  it('resolves angle-bracket link targets (CommonMark <...> form)', () => {
    const refs = extractDocRefs('docs/a.md' as PosixPath, '[x](<../README.md>) [y](<./b.md#H>)\n');
    expect(refs.map((r) => r.target)).toEqual(['README.md', 'docs/b.md']);
    expect(refs[1]?.anchor).toBe('H');
  });

  it('checks `specode <cmd>` lines inside shell fences, anchored to line start', () => {
    const refs = extractDocRefs(
      'd.md' as PosixPath,
      '```bash\nspecode check\n$ specode nope\nnpx -y specode lock\noutput: specode is not a command\n```\n```json\n"x": "specode bogus"\n```\n',
    );
    expect(refs.map((r) => [r.command, r.line])).toEqual([['check', 2], ['nope', 3], ['lock', 4]]);
  });

  it('attributes quoted yaml keys to their own line', () => {
    const refs = extractDocRefs('d.md' as PosixPath, "```yaml\n'mode': enforce\n'modee': yes\n```\n");
    expect(refs.map((r) => [r.key, r.line])).toEqual([
      ['mode', 2],
      ['modee', 3],
    ]);
  });

  it('reads specode:ref markers with optional line anchors', () => {
    const refs = extractDocRefs(
      'd.md' as PosixPath,
      '<!-- specode:ref src/x.ts -->\n<!-- specode:ref src/y.ts:12 -->\n<!-- specode:ref src/z.ts#L3 -->\n',
    );
    expect(refs.map((r) => [r.target, r.targetLine])).toEqual([['src/x.ts', undefined], ['src/y.ts', 12], ['src/z.ts', 3]]);
  });

  it('reads angle-bracket link targets (paths with spaces) verbatim', () => {
    const refs = extractDocRefs('d.md' as PosixPath, '[x](<./a b.md>) [y](./c.md)\n');
    expect(refs.map((r) => r.target)).toEqual(['a b.md', 'c.md']);
  });

  it('an empty or whitespace-only marker payload is unsupported', () => {
    const refs = extractDocRefs('d.md' as PosixPath, '<!-- specode:ref -->\n<!-- specode:ref-->\n');
    expect(refs).toHaveLength(2);
    expect(refs.every((r) => r.kind === 'marker' && r.unsupported === true)).toBe(true);
  });

  it('marker lookalikes (`specode:reference`, `specode:refx`) are ordinary comments', () => {
    expect(extractDocRefs('d.md' as PosixPath, '<!-- specode:reference a.md -->\n<!-- specode:refx -->\n')).toEqual([]);
  });

  it('marks test-name and unparseable marker payloads as unsupported', () => {
    const refs = extractDocRefs(
      'd.md' as PosixPath,
      '<!-- specode:ref tests/x.spec.ts::test_a -->\n<!-- specode:ref ../outside.ts -->\n',
    );
    expect(refs.every((r) => r.kind === 'marker' && r.unsupported === true)).toBe(true);
  });

  it('reads top-level keys of a yaml fence only when a known key is present', () => {
    const text = [
      '```yaml',
      'mode: enforce',
      'specPaths: [tests/**]',
      '```',
      '',
      '```yaml',
      'tier2: [src/**]', // nested-shape fragment: no known top-level key
      '```',
      '',
      '```yaml',
      'name: workflow', // non-specode yaml: silent
      'on: push',
      '```',
    ].join('\n');
    const refs = extractDocRefs('d.md' as PosixPath, text);
    expect(refs.map((r) => r.key)).toEqual(['mode', 'specPaths']);
    expect(refs[0]?.line).toBe(2);
  });

  it('reports each unknown top-level key of a specode-looking yaml fence', () => {
    const refs = extractDocRefs('d.md' as PosixPath, '```yaml\nmode: enforce\nmodee: yes\n```\n');
    expect(refs.map((r) => r.key)).toEqual(['mode', 'modee']);
    expect(refs[1]?.line).toBe(3);
  });

  it('ignores links, commands and markers inside fenced code', () => {
    const refs = extractDocRefs(
      'd.md' as PosixPath,
      '```md\n[x](./gone.md) `specode nope` <!-- specode:ref gone.ts -->\n```\n`specode check`\n',
    );
    expect(refs).toHaveLength(1);
    expect(refs[0]?.command).toBe('check');
  });
});

describe('checkDocLinks', () => {
  const files = {
    'docs/guide.md': 'x',
    'docs/deep.md': '## mutate：テストの強さを確かめる\nbody\n',
    'README.md': '# Title\n',
    'src/x.ts': 'a\nb\nc\n',
  };

  it('passes when every reference resolves', () => {
    const d = doc(
      '[m](./deep.md#mutateテストの強さを確かめる) [r](../README.md) `specode check` <!-- specode:ref src/x.ts:2 -->\n',
      'docs/guide.md',
    );
    const out = checkDocLinks([d], ctx(files));
    expect(out.violations).toEqual([]);
    expect(out.links).toContainEqual({ doc: 'docs/guide.md', target: 'src/x.ts' });
  });

  it('DOC_LINK broken_link when the link target does not exist', () => {
    const d = doc('[x](./gone.md)\n');
    const [v] = checkDocLinks([d], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'broken_link', file: 'docs/guide.md', line: 1 });
    expect(v?.why.length).toBeGreaterThan(0);
    expect(v?.fix.length).toBeGreaterThan(0);
  });

  it('DOC_LINK missing_anchor when the slug is absent from the target', () => {
    const d = doc('[x](./deep.md#存在しない見出し)\n');
    const [v] = checkDocLinks([d], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'missing_anchor', file: 'docs/guide.md', line: 1 });
  });

  it('DOC_LINK missing_anchor for a same-file anchor with no heading', () => {
    const d = doc('[x](#ない)\n', 'docs/deep.md');
    const [v] = checkDocLinks([d], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'missing_anchor', file: 'docs/deep.md' });
  });

  it('DOC_LINK missing_anchor when #L<n> overshoots a non-markdown target', () => {
    const ok = checkDocLinks([doc('[x](../src/x.ts#L3)\n')], ctx(files)).violations;
    expect(ok).toEqual([]);
    const [v] = checkDocLinks([doc('[x](../src/x.ts#L99)\n')], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'missing_anchor' });
  });

  it('DOC_LINK unknown_command names the unregistered subcommand', () => {
    const [v] = checkDocLinks([doc('`specode frobnicate`\n')], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'unknown_command' });
    expect(v?.message).toContain('frobnicate');
  });

  it('DOC_LINK unknown_config_key for a typo in a specode-looking yaml fence', () => {
    const [v] = checkDocLinks([doc('```yaml\nmode: enforce\nmodee: yes\n```\n')], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'unknown_config_key', line: 3 });
    expect(v?.message).toContain('modee');
  });

  it('DOC_LINK broken_marker for a missing file or out-of-range line', () => {
    const bad = checkDocLinks([doc('<!-- specode:ref src/gone.ts -->\n<!-- specode:ref src/x.ts:99 -->\n')], ctx(files));
    expect(bad.violations.map((v) => [v.kind, v.line])).toEqual([
      ['broken_marker', 1],
      ['broken_marker', 2],
    ]);
  });

  it('DOC_LINK unsupported_ref for marker forms markers do not support', () => {
    const [v] = checkDocLinks([doc('<!-- specode:ref tests/x.spec.ts::name -->\n')], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'unsupported_ref', line: 1 });
  });

  it('a link to a directory holding repo files resolves (GitHub lists it)', () => {
    const d = doc('[skills](../skills/) and [deep](../skills/tool.md)\n');
    const out = checkDocLinks([d], ctx({ ...files, 'skills/tool.md': 'x' }));
    expect(out.violations).toEqual([]);
    // Only the file target is a doc→code link; the directory itself is not.
    expect(out.links).toEqual([{ doc: 'docs/guide.md', target: 'skills/tool.md' }]);
  });

  it('a directory link anchor resolves through <dir>/README.md like GitHub renders it', () => {
    const d = doc('[x](../skills/#tool-setup)\n');
    const ok = checkDocLinks([d], ctx({ ...files, 'skills/tool.md': 'x', 'skills/README.md': '## Tool setup\n' }));
    expect(ok.violations).toEqual([]);
    // No README in the directory → the anchor can never resolve.
    const [v] = checkDocLinks([d], ctx({ ...files, 'skills/tool.md': 'x' })).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'missing_anchor' });
  });

  it('a #L anchor on a directory never resolves — READMEs have no line anchors', () => {
    const d = doc('[x](../skills/#L5)\n');
    const [v] = checkDocLinks([d], ctx({ ...files, 'skills/tool.md': 'x', 'skills/README.md': '# S\n' })).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'missing_anchor' });
  });

  it('a marker past the end of an empty file is broken', () => {
    const [v] = checkDocLinks([doc('<!-- specode:ref empty.md:1 -->\n')], ctx({ ...files, 'empty.md': '' })).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'broken_marker' });
  });

  it('a same-page anchor link resolves to the doc itself; absolute targets start at the root', () => {
    const refs = extractDocRefs('docs/guide.md' as PosixPath, '[s](#h) [a](/abs.md)\n');
    expect(refs.map((r) => r.target)).toEqual(['docs/guide.md', 'abs.md']);
    expect(refs[0]?.anchor).toBe('h');
  });

  it('a link climbing above the repo root is a broken escape', () => {
    const [v] = checkDocLinks([doc('[x](../../out.md)\n', 'docs/a.md')], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'broken_link' });
  });

  it('identical references on one line collapse to one violation and one link', () => {
    const d = doc('[x](./no.md) [x](./no.md) [y](./deep.md) [y](./deep.md)\n');
    const out = checkDocLinks([d], ctx(files));
    expect(out.violations).toHaveLength(1);
    expect(out.links).toEqual([{ doc: 'docs/guide.md', target: 'docs/deep.md' }]);
  });

  it('malformed percent-encoding falls back to the raw target', () => {
    const [v] = checkDocLinks([doc('[x](./%E0%A4%A.md)\n')], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'broken_link' });
  });

  it('a query string on the target is stripped before resolving', () => {
    expect(checkDocLinks([doc('[x](./deep.md?plain=1)\n')], ctx(files)).violations).toEqual([]);
  });

  it('a non-L anchor on a non-markdown target is a missing_anchor', () => {
    const [v] = checkDocLinks([doc('[x](../src/x.ts#func)\n')], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'missing_anchor' });
  });

  it('an unparseable or non-mapping yaml fence is ignored', () => {
    expect(extractDocRefs('d.md' as PosixPath, '```yaml\nmode: [\n```\n')).toEqual([]);
    expect(extractDocRefs('d.md' as PosixPath, '```yaml\n- mode\n- specPaths\n```\n')).toEqual([]);
  });

  it('a marker line of 0 or a marker on a directory is a broken_marker', () => {
    const bad = checkDocLinks(
      [doc('<!-- specode:ref src/x.ts:0 -->\n<!-- specode:ref docs/ -->\n')],
      ctx({ ...files, 'src/x.ts': 'a\nb\nc\n' }),
    );
    expect(bad.violations.map((v) => v.kind)).toEqual(['broken_marker', 'broken_marker']);
  });

  it('a link escaping the repository root is a broken_link', () => {
    const [v] = checkDocLinks([doc('[x](../../escape.md)\n', 'docs/guide.md')], ctx(files)).violations;
    expect(v).toMatchObject({ code: 'DOC_LINK', kind: 'broken_link' });
  });

  it('PBT: violations and links are independent of doc order', () => {
    const docs = [
      doc('[x](./deep.md#mutateテストの強さを確かめる) `specode check`\n'),
      doc('[y](./gone.md) `specode nope`\n'),
      doc('<!-- specode:ref src/x.ts -->\n'),
    ];
    const key = (out: { violations: readonly { file: string; line: number; kind: string }[]; links: readonly { doc: string; target: string }[] }) =>
      JSON.stringify([out.violations.map((v) => `${v.file}:${v.line}:${v.kind}`), out.links]);
    fc.assert(
      fc.property(fc.shuffledSubarray(docs, { minLength: 3, maxLength: 3 }), (shuffled) => {
        expect(key(checkDocLinks(shuffled, ctx(files)))).toBe(key(checkDocLinks(docs, ctx(files))));
      }),
    );
  });
});

describe('docsReferencing', () => {
  it('lists doc→target pairs whose target changed, sorted and deduped', () => {
    const links = [
      { doc: 'docs/b.md' as PosixPath, target: 'src/b.ts' as PosixPath },
      { doc: 'docs/a.md' as PosixPath, target: 'src/b.ts' as PosixPath },
      { doc: 'docs/a.md' as PosixPath, target: 'src/b.ts' as PosixPath },
      { doc: 'docs/c.md' as PosixPath, target: 'src/other.ts' as PosixPath },
    ];
    expect(docsReferencing(links, ['src/b.ts'])).toEqual([
      { doc: 'docs/a.md', target: 'src/b.ts' },
      { doc: 'docs/b.md', target: 'src/b.ts' },
    ]);
  });
});

describe('renderDocLinks (advisory card section)', () => {
  const links: readonly DocRef[] = [
    { doc: 'docs/guide.md' as PosixPath, target: 'src/x.ts' as PosixPath },
    { doc: 'docs/guide.md' as PosixPath, target: 'src/y.ts' as PosixPath },
  ];

  it('lists each doc→changed-target pair under a heading', () => {
    const lines = renderDocLinks(links, ['src/x.ts'], 10, 500, cardText('en'));
    expect(lines.join('\n')).toContain('### 📄 Docs referencing changed files');
    expect(lines.join('\n')).toContain('docs/guide.md');
    expect(lines.join('\n')).toContain('src/x.ts');
    expect(lines.join('\n')).not.toContain('src/y.ts');
  });

  it('is empty when no changed file is referenced', () => {
    expect(renderDocLinks(links, ['src/else.ts'], 10, 500, cardText('en'))).toEqual([]);
  });

  it('caps the list and appends a remaining-count line', () => {
    const lines = renderDocLinks(links, ['src/x.ts', 'src/y.ts'], 1, 500, cardText('en'));
    expect(lines.join('\n')).toContain('docs/guide.md');
    expect(lines.join('\n')).toMatch(/1 more/);
  });
});

describe('docLinks config (Additive-Only)', () => {
  it('accepts an opt-in docLinks block and normalises its paths', async () => {
    const { validateConfigObject } = await import('../../src/domain/config.js');
    const res = validateConfigObject({ version: 1, specPaths: ['tests/**'], docLinks: { paths: ['./docs/**', '*.md'] } });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.docLinks?.paths).toEqual(['docs/**', '*.md']);
  });

  it('rejects an empty paths list and unknown docLinks keys', async () => {
    const { validateConfigObject } = await import('../../src/domain/config.js');
    expect(validateConfigObject({ version: 1, specPaths: ['tests/**'], docLinks: { paths: [] } }).ok).toBe(false);
    expect(validateConfigObject({ version: 1, specPaths: ['tests/**'], docLinks: { paths: ['d/**'], extra: 1 } }).ok).toBe(false);
  });

  it('leaves a config without docLinks untouched', async () => {
    const { validateConfigObject } = await import('../../src/domain/config.js');
    const res = validateConfigObject({ version: 1, specPaths: ['tests/**'] });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.docLinks).toBeUndefined();
  });
});
