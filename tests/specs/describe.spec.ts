/**
 * `specode describe` domain — a deterministic outline of each named file
 * (declarations + decision points) plus a list of spec-draft candidates.
 * The LLM may contribute descriptions and drafts, but every citation is
 * verified against the real file contents and the fallback path needs no
 * network at all.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  MAX_DESCRIBE_DRAFTS,
  MAX_DESCRIBE_FILE_CHARS,
  draftsFromOutline,
  mergeDrafts,
  outlineFile,
  renderDescribeDoc,
} from '../../src/domain/describe.js';
import { describeText } from '../../src/domain/describe-text.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { SpecDraft } from '../../src/domain/describe.js';

const TS = [
  'export function price(n: number): number {',
  '  if (n <= 0) return 0;',
  '  return n * 2;',
  '}',
].join('\n');

const PY = [
  'def total(items):',
  '    if not items:',
  '        return 0',
  '    raise ValueError("empty")',
].join('\n');

const file = (path: string, content: string, truncated = false) => ({
  path: toPosixPath(path),
  content,
  truncated,
});

describe('outlineFile: declarations', () => {
  it('lists named declarations with their line numbers (TS)', () => {
    const o = outlineFile(file('src/price.ts', TS));
    expect(o.path).toBe('src/price.ts');
    expect(o.language).toBe('typescript');
    expect(o.lineCount).toBe(4);
    expect(o.declarations.map((d) => d.name)).toContain('price');
    expect(o.declarations.find((d) => d.name === 'price')?.line).toBe(1);
    expect(o.declarations.find((d) => d.name === 'price')?.exported).toBe(true);
  });

  it('lists Python def/class declarations', () => {
    const o = outlineFile(file('src/total.py', PY));
    expect(o.language).toBe('python');
    expect(o.declarations.map((d) => d.name)).toContain('total');
  });

  it('marks non-exported declarations as not exported', () => {
    const o = outlineFile(file('src/x.ts', 'function helper() {\n  return 1;\n}\n'));
    expect(o.declarations.find((d) => d.name === 'helper')?.exported).toBe(false);
  });
});

describe('outlineFile: decision points', () => {
  it('finds branch openers and return/throw points', () => {
    const o = outlineFile(file('src/price.ts', TS));
    const kinds = o.decisions.map((d) => `${d.kind}:${d.line}`);
    expect(kinds).toContain('branch:2');
    expect(kinds).toContain('return:3');
  });

  it('finds Python branches, returns and raises', () => {
    const o = outlineFile(file('src/total.py', PY));
    const kinds = o.decisions.map((d) => `${d.kind}:${d.line}`);
    expect(kinds).toContain('branch:2');
    expect(kinds).toContain('return:3');
    expect(kinds).toContain('throw:4');
  });

  it('ignores branch words inside comments and strings', () => {
    const src = [
      'export function f() {',
      '  // if (debug) return early — a comment, not code',
      "  const s = 'if (x) return';",
      '  return 1;',
      '}',
    ].join('\n');
    const o = outlineFile(file('src/f.ts', src));
    // Only the real `return 1;` on line 4 is a decision point.
    expect(o.decisions.map((d) => `${d.kind}:${d.line}`)).toEqual(['return:4']);
  });

  it('keeps a masked snippet of each decision line', () => {
    const o = outlineFile(file('src/price.ts', TS));
    const branch = o.decisions.find((d) => d.kind === 'branch');
    expect(branch?.snippet).toContain('if');
  });

  it('produces no declarations or decisions for unsupported languages', () => {
    const o = outlineFile(file('README.md', '# Title\nif (x) return;\n'));
    expect(o.language).toBeNull();
    expect(o.declarations).toEqual([]);
    expect(o.decisions).toEqual([]);
  });
});

describe('outlineFile: determinism and safety', () => {
  it('never throws and keeps every line reference inside the file', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (content, name) => {
        const o = outlineFile(file(`src/${name.replace(/\W/g, '') || 'x'}.ts`, content));
        for (const d of [...o.declarations, ...o.decisions]) {
          expect(d.line).toBeGreaterThanOrEqual(1);
          expect(d.line).toBeLessThanOrEqual(Math.max(1, o.lineCount));
        }
      }),
    );
  });

  it('is a pure function of the input', () => {
    const a = outlineFile(file('src/price.ts', TS));
    const b = outlineFile(file('src/price.ts', TS));
    expect(a).toEqual(b);
  });
});

describe('draftsFromOutline: spec-draft candidates', () => {
  it('emits a draft per exported declaration and per decision point', () => {
    const drafts = draftsFromOutline(outlineFile(file('src/price.ts', TS)));
    // `price` export + the `if` branch + two returns.
    expect(drafts.length).toBeGreaterThanOrEqual(3);
    for (const d of drafts) {
      expect(d.file).toBe('src/price.ts');
      expect(d.line).toBeGreaterThanOrEqual(1);
      expect(d.source).toBe('static');
      expect(d.text.length).toBeGreaterThan(0);
    }
  });

  it('cites the declaration line for contract drafts and the decision line for branch drafts', () => {
    const drafts = draftsFromOutline(outlineFile(file('src/price.ts', TS)));
    expect(drafts.some((d) => d.line === 1 && d.text.includes('price'))).toBe(true);
    expect(drafts.some((d) => d.line === 2)).toBe(true);
  });

  it('sorts drafts by file, then line, then text', () => {
    const drafts = draftsFromOutline(outlineFile(file('src/price.ts', TS)));
    const keys = drafts.map((d) => `${d.file}:${String(d.line).padStart(6, '0')}:${d.text}`);
    expect([...keys].sort()).toEqual(keys);
  });

  it('caps the draft list at MAX_DESCRIBE_DRAFTS', () => {
    const big = Array.from({ length: 300 }, (_, i) => `export function f${i}() {\n  if (x) return ${i};\n  return 0;\n}`).join('\n');
    const drafts = draftsFromOutline(outlineFile(file('src/big.ts', big)));
    expect(drafts.length).toBeLessThanOrEqual(MAX_DESCRIBE_DRAFTS);
  });

  it('is empty for a file with nothing to pin down', () => {
    expect(draftsFromOutline(outlineFile(file('src/empty.ts', '')))).toEqual([]);
  });

  it('phrases each decision kind distinctly, in both locales', () => {
    const outline = outlineFile(file('src/guard.ts', 'export function g(x: number) {\n  if (x < 0) {\n    throw new Error("neg");\n  }\n  return x;\n}\n'));
    const en = draftsFromOutline(outline, describeText('en'));
    const ja = draftsFromOutline(outline, describeText('ja'));
    for (const kind of ['branch', 'return', 'throw'] as const) {
      const e = en.find((d) => outline.decisions.some((o) => o.kind === kind && o.line === d.line));
      const j = ja.find((d) => outline.decisions.some((o) => o.kind === kind && o.line === d.line));
      expect(e?.text).not.toBe(j?.text);
    }
    // The exported contract draft localizes too.
    expect(en.find((d) => d.text.includes("'g'"))?.text).not.toBe(ja.find((d) => d.text.includes("'g'"))?.text);
  });
});

describe('mergeDrafts: LLM drafts join the static list only when verifiable', () => {
  const staticDrafts = draftsFromOutline(outlineFile(file('src/price.ts', TS)));
  const lineCounts = new Map([['src/price.ts', 4]]);

  it('marks LLM drafts verified only when file and line exist in the input', () => {
    const llm: SpecDraft[] = [
      { file: toPosixPath('src/price.ts'), line: 2, text: 'price is 0 at the boundary', source: 'llm' },
      { file: toPosixPath('src/price.ts'), line: 99, text: 'invented line', source: 'llm' },
      { file: toPosixPath('src/other.ts'), line: 1, text: 'invented file', source: 'llm' },
    ];
    const merged = mergeDrafts(staticDrafts, llm, lineCounts);
    const byText = new Map(merged.map((d) => [d.text, d]));
    expect(byText.get('price is 0 at the boundary')?.verified).toBe(true);
    expect(byText.get('invented line')?.verified).toBe(false);
    expect(byText.get('invented file')?.verified).toBe(false);
  });

  it('keeps static drafts verified regardless of the map', () => {
    const merged = mergeDrafts(staticDrafts, [], new Map());
    expect(merged.every((d) => d.verified !== false)).toBe(true);
  });

  it('stays sorted and capped after merging', () => {
    const llm: SpecDraft[] = Array.from({ length: MAX_DESCRIBE_DRAFTS }, (_, i) => ({
      file: toPosixPath('src/price.ts'),
      line: 1,
      text: `llm draft ${String(i).padStart(3, '0')}`,
      source: 'llm',
    }));
    const merged = mergeDrafts(staticDrafts, llm, lineCounts);
    expect(merged.length).toBeLessThanOrEqual(MAX_DESCRIBE_DRAFTS);
    const keys = merged.map((d) => `${d.file}:${String(d.line).padStart(6, '0')}:${d.text}`);
    expect([...keys].sort()).toEqual(keys);
  });
});

describe('renderDescribeDoc', () => {
  const files = [outlineFile(file('src/price.ts', TS))];
  const drafts = draftsFromOutline(files[0]!);

  it('renders a Description section and a Spec draft section', () => {
    const doc = renderDescribeDoc({ files, drafts, llm: 'disabled', skipped: [] });
    const T = describeText('en');
    expect(doc).toContain(T.descriptionHeading);
    expect(doc).toContain(T.draftHeading);
  });

  it('names each file and cites every draft as file:line', () => {
    const doc = renderDescribeDoc({ files, drafts, llm: 'disabled', skipped: [] });
    expect(doc).toContain('src/price.ts');
    for (const d of drafts) expect(doc).toContain(`${d.file}:${d.line}`);
  });

  it('is deterministic — no timestamps, no input-order dependence for drafts', () => {
    const a = renderDescribeDoc({ files, drafts, llm: 'disabled', skipped: [] });
    const b = renderDescribeDoc({ files, drafts: [...drafts].reverse(), llm: 'disabled', skipped: [] });
    expect(a).toBe(b);
  });

  it('localizes headings (ja)', () => {
    const ja = renderDescribeDoc({ files, drafts, llm: 'disabled', skipped: [] }, describeText('ja'));
    expect(ja).toContain(describeText('ja').draftHeading);
    expect(ja).not.toBe(renderDescribeDoc({ files, drafts, llm: 'disabled', skipped: [] }));
  });

  it('notes skipped files instead of dropping them silently', () => {
    const doc = renderDescribeDoc({
      files,
      drafts,
      llm: 'disabled',
      skipped: [{ path: toPosixPath('src/gone.ts'), reason: 'missing' }],
    });
    expect(doc).toContain('src/gone.ts');
  });

  it('notes truncated files', () => {
    const big = 'x'.repeat(MAX_DESCRIBE_FILE_CHARS + 1);
    const o = outlineFile(file('src/big.ts', big.slice(0, MAX_DESCRIBE_FILE_CHARS), true));
    const doc = renderDescribeDoc({ files: [o], drafts: [], llm: 'disabled', skipped: [] });
    expect(doc).toContain(describeText('en').truncatedNote);
  });

  it('neutralizes markdown metacharacters in file names and snippets', () => {
    const evil = outlineFile(file('src/`rm -rf`.ts', 'export function a() {\n  return 1;\n}\n'));
    const doc = renderDescribeDoc({ files: [evil], drafts: draftsFromOutline(evil), llm: 'disabled', skipped: [] });
    // The path renders inside a fence longer than its own backtick run.
    expect(doc).toContain('``src/`rm -rf`.ts``');
    expect(doc).not.toContain('### `src/`');
  });

  it('renders something useful even with no files and no drafts', () => {
    const doc = renderDescribeDoc({ files: [], drafts: [], llm: 'disabled', skipped: [] });
    expect(doc.trim().length).toBeGreaterThan(0);
    expect(doc).toContain(describeText('en').descriptionHeading);
  });

  it('groups LLM descriptions under their cited file and marks unverified ones', () => {
    const T = describeText('en');
    const doc = renderDescribeDoc({
      files,
      drafts,
      llm: 'llm',
      skipped: [],
      descriptions: [
        { file: toPosixPath('src/price.ts'), line: 2, text: 'clamps totals below zero', verified: true },
        { file: toPosixPath('src/price.ts'), line: 1, text: 'hallucinated claim', verified: false },
      ],
    });
    expect(doc).toContain('clamps totals below zero');
    expect(doc).toContain(`hallucinated claim — \`src/price.ts:1\` ${T.unverified}`);
  });

  it('says so when a file yields no outline at all', () => {
    const o = outlineFile(file('src/empty.ts', ''));
    const doc = renderDescribeDoc({ files: [o], drafts: [], llm: 'disabled', skipped: [] });
    expect(doc).toContain(describeText('en').noOutline);
  });

  it('renders decision-only and export-only files without invented lines', () => {
    const onlyDecisions = outlineFile(file('src/cfg.ts', 'const x = 1;\nif (x) {\n  console.log(x);\n}\n'));
    const onlyExports = outlineFile(file('src/api.ts', 'export const go = () => 1;\n'));
    const doc = renderDescribeDoc({ files: [onlyDecisions, onlyExports], drafts: [], llm: 'disabled', skipped: [] });
    expect(doc).toContain('decision points: 1');
    expect(doc).toContain('exports: `go`');
  });

  it('marks unverified drafts in the Spec draft section', () => {
    const doc = renderDescribeDoc({
      files,
      drafts: [{ file: toPosixPath('src/price.ts'), line: 999, text: 'invented', source: 'llm', verified: false }],
      llm: 'llm',
      skipped: [],
    });
    expect(doc).toContain(describeText('en').unverified);
  });
});
