/**
 * `specode describe <target...>` — a deep-path command agents call to get a
 * Description + Spec draft document for named files. Advisory: exit 0, no
 * writes, deterministic output; the LLM is optional and every citation is
 * verified. Targets are positional (paths relative to the specode root,
 * directories, or glob patterns); anything that cannot be read is skipped
 * with a reason, and a run with nothing readable is a coded failure.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseCli, UsageError } from '../../src/cli/args.js';
import { cmdDescribe } from '../../src/cli/commands/describe.js';
import { describeReportSchema } from '../../src/cli/json-schema-reports.js';
import { describeView } from '../../src/cli/views-insights.js';
import { MAX_DESCRIBE_FILE_CHARS } from '../../src/domain/describe.js';
import { describeText } from '../../src/domain/describe-text.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const YAML = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n';
const PRICE = 'export function price(n: number): number {\n  if (n <= 0) return 0;\n  return n * 2;\n}\n';

function repo(files: Record<string, string>, yaml = YAML): string {
  const top = mkdtempSync(join(tmpdir(), 'specode-describe-'));
  dirs.push(top);
  for (const [rel, text] of Object.entries({ 'specode.yaml': yaml, ...files })) {
    mkdirSync(dirname(join(top, rel)), { recursive: true });
    writeFileSync(join(top, rel), text);
  }
  return top;
}

const LLM_ENV = {
  SPECODE_LLM_API_KEY: 'sk-test',
  SPECODE_LLM_MODEL: 'gpt-4o-mini',
  SPECODE_LLM_BASE_URL: 'https://llm.example.test/v1',
};

const LLM_PAYLOAD = {
  choices: [
    {
      message: {
        content: JSON.stringify({
          descriptions: [{ summary: 'price computes the doubled non-negative amount', file: 'src/price.ts', line: 1 }],
          drafts: [{ statement: 'price(0) must return 0', file: 'src/price.ts', line: 2 }],
        }),
      },
    },
  ],
};

describe('argument parsing', () => {
  it('accepts any number of positional file targets', () => {
    expect(parseCli(['describe', 'src/a.ts', 'src/b.py']).positionals).toEqual(['src/a.ts', 'src/b.py']);
    expect(parseCli(['describe', 'src/**']).positionals).toEqual(['src/**']);
  });

  it('accepts --no-llm', () => {
    expect(parseCli(['describe', '--no-llm', 'src/a.ts']).options['no-llm']).toBe(true);
  });

  it('still rejects arguments after `--` like every command but evidence', () => {
    expect(() => parseCli(['describe', '--', 'src/a.ts'])).toThrow(UsageError);
    expect(() => parseCli(['describe', '--', 'src/a.ts'])).toThrow(/unexpected argument/);
  });
});

describe('cmdDescribe: targets', () => {
  it('describes the named file and exits 0', async () => {
    const top = repo({ 'src/price.ts': PRICE });
    const r = await cmdDescribe({ cwd: top }, ['src/price.ts'], { env: {} });
    expect(r.error).toBeUndefined();
    expect(r.result?.exitCode).toBe(0);
    expect(r.result?.files.map((f) => f.path)).toEqual(['src/price.ts']);
    expect(r.result?.markdown).toContain('src/price.ts');
    expect(r.result?.markdown).toContain('price');
  });

  it('takes several files and directories at once', async () => {
    const top = repo({ 'src/a.ts': 'export const a = 1;\n', 'src/sub/b.py': 'def b():\n    return 2\n' });
    const r = await cmdDescribe({ cwd: top }, ['src'], { env: {} });
    expect(r.result?.files.map((f) => f.path)).toEqual(['src/a.ts', 'src/sub/b.py']);
  });

  it('normalizes `./` and `.` positionals to canonical repo paths', async () => {
    const top = repo({ 'src/a.ts': 'export const a = 1;\n', 'src/b.py': 'x = 1\n' });
    const dotSlash = await cmdDescribe({ cwd: top }, ['./src'], { env: {} });
    expect(dotSlash.result?.files.map((f) => f.path)).toEqual(['src/a.ts', 'src/b.py']);
    const canonical = await cmdDescribe({ cwd: top }, ['./src/a.ts'], { env: {} });
    expect(canonical.result?.files.map((f) => f.path)).toEqual(['src/a.ts']);
  });

  it('treats `.` as the specode root — every walked file', async () => {
    const top = repo({ 'src/a.ts': 'export const a = 1;\n', 'README.md': '# x\n' });
    const r = await cmdDescribe({ cwd: top }, ['.'], { env: {} });
    expect(r.result?.exitCode).toBe(0);
    expect(r.result?.files.map((f) => f.path)).toEqual(['README.md', 'specode.yaml', 'src/a.ts']);
  });

  it('dedups equivalent spellings of the same target', async () => {
    const top = repo({ 'src/a.ts': 'export const a = 1;\n' });
    const r = await cmdDescribe({ cwd: top }, ['src/a.ts', './src/a.ts', 'src/./a.ts'], { env: {} });
    expect(r.result?.files.map((f) => f.path)).toEqual(['src/a.ts']);
  });

  it('expands glob positionals against the repo files', async () => {
    const top = repo({ 'src/a.ts': 'export const a = 1;\n', 'src/b.py': 'x = 1\n', 'tests/t.spec.ts': 'it("x", () => {})\n' });
    const r = await cmdDescribe({ cwd: top }, ['src/*.ts'], { env: {} });
    expect(r.result?.files.map((f) => f.path)).toEqual(['src/a.ts']);
  });

  it('a positional matching nothing is reported as skipped, not fatal', async () => {
    const top = repo({ 'src/a.ts': 'export const a = 1;\n' });
    const r = await cmdDescribe({ cwd: top }, ['src/a.ts', 'src/nope.ts', 'src/no-*.ts'], { env: {} });
    expect(r.result?.exitCode).toBe(0);
    expect(r.result?.files.map((f) => f.path)).toEqual(['src/a.ts']);
    const skipped = r.result?.skipped.map((s) => s.path) ?? [];
    expect(skipped).toContain('src/nope.ts');
    expect(skipped).toContain('src/no-*.ts');
  });

  it('a target that resolves to nothing fails coded DESCRIBE_NO_TARGET with a Fix', async () => {
    const top = repo({ 'src/a.ts': 'export const a = 1;\n' });
    const r = await cmdDescribe({ cwd: top }, ['src/nope.ts'], { env: {} });
    expect(r.result).toBeUndefined();
    expect(r.failure?.code).toBe('DESCRIBE_NO_TARGET');
    expect(r.failure?.why.length).toBeGreaterThan(0);
    expect(r.failure?.fix.length).toBeGreaterThan(0);
  });

  it('skips paths outside the root, absolute paths and non-regular files', async () => {
    const top = repo({ 'src/a.ts': 'export const a = 1;\n' });
    symlinkSync(join(top, 'specode.yaml'), join(top, 'src/link.ts'));
    mkdirSync(join(top, 'src/dir'));
    const r = await cmdDescribe(
      { cwd: top },
      ['src/a.ts', '../outside.ts', '/etc/passwd', 'src/dir'],
      { env: {} },
    );
    expect(r.result?.files.map((f) => f.path)).toEqual(['src/a.ts']);
    const skipped = r.result?.skipped.map((s) => s.path) ?? [];
    expect(skipped).toContain('../outside.ts');
    expect(skipped).toContain('/etc/passwd');
  });

  it('marks files cut at the char cap as truncated', async () => {
    const big = `export const x = 1;\n${'// pad\n'.repeat(Math.ceil(MAX_DESCRIBE_FILE_CHARS / 6))}`;
    const top = repo({ 'src/big.ts': big });
    const r = await cmdDescribe({ cwd: top }, ['src/big.ts'], { env: {} });
    expect(r.result?.files[0]?.truncated).toBe(true);
  });
});

describe('cmdDescribe: LLM mode', () => {
  it('is disabled by --no-llm', async () => {
    const top = repo({ 'src/price.ts': PRICE });
    const r = await cmdDescribe({ cwd: top, 'no-llm': true }, ['src/price.ts'], { env: LLM_ENV });
    expect(r.result?.llm).toBe('disabled');
  });

  it('falls back deterministically without an API key', async () => {
    const top = repo({ 'src/price.ts': PRICE });
    const r = await cmdDescribe({ cwd: top }, ['src/price.ts'], { env: {} });
    expect(r.result?.llm).toBe('fallback');
    expect(r.result?.markdown).toContain('src/price.ts');
  });

  it('merges verified LLM descriptions and drafts into the document', async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify(LLM_PAYLOAD), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const top = repo({ 'src/price.ts': PRICE });
    const r = await cmdDescribe({ cwd: top }, ['src/price.ts'], { env: LLM_ENV, fetchFn });
    expect(r.result?.llm).toBe('llm');
    expect(r.result?.markdown).toContain('doubled non-negative amount');
    expect(r.result?.drafts.some((d) => d.source === 'llm' && d.verified === true)).toBe(true);
  });
});

describe('cmdDescribe: output contract', () => {
  it('--json validates against describeReportSchema', async () => {
    const top = repo({ 'src/price.ts': PRICE });
    const r = await cmdDescribe({ cwd: top }, ['src/price.ts'], { env: {} });
    const doc = JSON.parse(describeView.json(r.result!));
    expect(() => describeReportSchema.parse(doc)).not.toThrow();
    expect(doc.command).toBe('describe');
    expect(doc.files[0].path).toBe('src/price.ts');
    expect(doc.markdown).toContain('src/price.ts');
  });

  it('text output is the markdown document itself', async () => {
    const top = repo({ 'src/price.ts': PRICE });
    const r = await cmdDescribe({ cwd: top }, ['src/price.ts'], { env: {} });
    const text = describeView.text(r.result!, false, 'en');
    expect(text.stdout).toContain('src/price.ts');
  });

  it('writes nothing into the repo (advisory, Spec Lock untouched)', async () => {
    const top = repo({ 'src/price.ts': PRICE });
    const before = readdirSync(top).sort();
    await cmdDescribe({ cwd: top }, ['src/price.ts'], { env: {} });
    expect(readdirSync(top).sort()).toEqual(before);
  });
});

describe('cmdDescribe: overview mode', () => {
  const TIERED_YAML = [
    'version: 1',
    'mode: enforce',
    'specPaths: ["tests/**"]',
    'riskTiers:',
    '  tier2: ["src/domain/**"]',
    '  tier1: ["src/**"]',
    '  tier0: ["docs/**"]',
    '',
  ].join('\n');

  const OVERVIEW_PAYLOAD = {
    choices: [
      {
        message: {
          content: JSON.stringify({
            summaries: [
              { dir: '.', summary: 'a tiny repo' },
              { dir: 'src', summary: 'the source modules' },
              { dir: 'not/a/dir', summary: 'invented path' },
            ],
          }),
        },
      },
    ],
  };

  it('with no positional targets renders the repo overview, exit 0', async () => {
    const top = repo({ 'src/a.ts': PRICE, 'tests/a.spec.ts': 'it("x", () => {})\n' });
    const r = await cmdDescribe({ cwd: top }, [], { env: {} });
    expect(r.error).toBeUndefined();
    expect(r.result?.exitCode).toBe(0);
    expect(r.result?.markdown).toContain('## Overview');
    expect(r.result?.overview?.map((n) => n.path)).toEqual(['.', 'src', 'tests']);
  });

  it('counts files recursively and flags specPaths matches', async () => {
    const top = repo({
      'src/domain/a.ts': 'export const a = 1;\n',
      'src/cli/b.ts': 'export const b = 1;\n',
      'tests/a.spec.ts': 'it("x", () => {})\n',
    });
    const r = await cmdDescribe({ cwd: top }, [], { env: {} });
    const nodes = r.result?.overview ?? [];
    const root = nodes.find((n) => n.path === '.');
    const src = nodes.find((n) => n.path === 'src');
    // specode.yaml itself is a walked file too.
    expect(root?.files).toBe(4);
    expect(root?.specFiles).toBe(1);
    expect(src?.files).toBe(2);
    expect(src?.specFiles).toBe(0);
  });

  it('annotates each directory with the highest configured tier it contains', async () => {
    const top = repo(
      {
        'src/domain/a.ts': 'export const a = 1;\n',
        'src/cli/b.ts': 'export const b = 1;\n',
        'docs/readme.md': '# x\n',
      },
      TIERED_YAML,
    );
    const r = await cmdDescribe({ cwd: top }, [], { env: {} });
    const nodes = r.result?.overview ?? [];
    expect(nodes.find((n) => n.path === 'src/domain')?.tier).toBe('tier2');
    expect(nodes.find((n) => n.path === 'src/cli')?.tier).toBe('tier1');
    expect(nodes.find((n) => n.path === 'src')?.tier).toBe('tier2');
    expect(nodes.find((n) => n.path === 'docs')?.tier).toBe('tier0');
    expect(nodes.find((n) => n.path === '.')?.tier).toBe('tier2');
  });

  it('unconfigured riskTiers default every file to tier1', async () => {
    const top = repo({ 'src/a.ts': PRICE });
    const r = await cmdDescribe({ cwd: top }, [], { env: {} });
    expect(r.result?.overview?.find((n) => n.path === 'src')?.tier).toBe('tier1');
  });

  it('per-file fields stay empty — overview is a roll-up, not a per-file doc', async () => {
    const top = repo({ 'src/a.ts': PRICE });
    const r = await cmdDescribe({ cwd: top }, [], { env: {} });
    expect(r.result?.files).toEqual([]);
    expect(r.result?.drafts).toEqual([]);
    expect(r.result?.descriptions).toEqual([]);
    expect(r.result?.skipped).toEqual([]);
  });

  it('--json validates against describeReportSchema and carries overview.nodes', async () => {
    const top = repo({ 'src/a.ts': PRICE, 'tests/a.spec.ts': 'it("x", () => {})\n' });
    const r = await cmdDescribe({ cwd: top }, [], { env: {} });
    const doc = JSON.parse(describeView.json(r.result!));
    expect(() => describeReportSchema.parse(doc)).not.toThrow();
    expect(doc.command).toBe('describe');
    expect(doc.overview.nodes[0].path).toBe('.');
    expect(doc.overview.nodes.map((n: { path: string }) => n.path)).toEqual(['.', 'src', 'tests']);
    expect(doc.overview.nodes.find((n: { path: string }) => n.path === 'tests')?.specFiles).toBe(1);
  });

  it('reads no file contents — a binary or unreadable file still counts', async () => {
    const top = repo({ 'src/a.ts': PRICE });
    writeFileSync(join(top, 'src/blob.bin'), Buffer.from([0, 1, 2]));
    const r = await cmdDescribe({ cwd: top }, [], { env: {} });
    expect(r.result?.overview?.find((n) => n.path === 'src')?.files).toBe(2);
  });

  it('is still advisory — writes nothing into the repo', async () => {
    const top = repo({ 'src/a.ts': PRICE });
    const before = readdirSync(top).sort();
    await cmdDescribe({ cwd: top }, [], { env: {} });
    expect(readdirSync(top).sort()).toEqual(before);
  });

  it('attaches LLM summaries to real directory nodes only', async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify(OVERVIEW_PAYLOAD), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const top = repo({ 'src/a.ts': PRICE });
    const r = await cmdDescribe({ cwd: top }, [], { env: LLM_ENV, fetchFn });
    expect(r.result?.llm).toBe('llm');
    const nodes = r.result?.overview ?? [];
    expect(nodes.find((n) => n.path === 'src')?.summary).toBe('the source modules');
    expect(nodes.find((n) => n.path === '.')?.summary).toBe('a tiny repo');
    expect(nodes.some((n) => n.summary === 'invented path')).toBe(false);
    expect(r.result?.markdown).toContain('the source modules');
  });

  it('falls back deterministically without an API key — no summaries, same tree', async () => {
    const top = repo({ 'src/a.ts': PRICE });
    const r = await cmdDescribe({ cwd: top }, [], { env: {} });
    expect(r.result?.llm).toBe('fallback');
    expect(r.result?.overview?.every((n) => n.summary === undefined)).toBe(true);
    expect(r.result?.markdown).toContain('`src`');
  });

  it('--no-llm disables the summary pass', async () => {
    const top = repo({ 'src/a.ts': PRICE });
    const r = await cmdDescribe({ cwd: top, 'no-llm': true }, [], { env: LLM_ENV });
    expect(r.result?.llm).toBe('disabled');
  });

  it('sends direct subdirectory names too — container dirs are not empty context', async () => {
    const fetchFn = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summaries: [] }) } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const top = repo({ 'pkg/inner/a.ts': PRICE });
    await cmdDescribe({ cwd: top }, [], { env: LLM_ENV, fetchFn });
    const body = String(fetchFn.mock.calls[0]?.[1]?.body);
    // 'pkg' holds no files directly — its only signal is the 'inner' subdir,
    // sent with a trailing slash; the bare name also appears in `pkg/inner`.
    expect(body).toContain('inner/');
    expect(body).toContain('a.ts');
  });

  it('marks the document when the LLM ran, and counts directories never offered', async () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 55; i++) many[`d${String(i).padStart(2, '0')}/f.ts`] = 'export const x = 1;\n';
    const top = repo(many);
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summaries: [] }) } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const r = await cmdDescribe({ cwd: top }, [], { env: LLM_ENV, fetchFn });
    expect(r.result?.llm).toBe('llm');
    expect(r.result?.markdown).toContain(describeText('en').overviewLlmNote);
    // 56 nodes (. + 55 dirs) but the adapter offers at most 50 → ≥6 omitted.
    expect(r.result?.markdown).toContain('without LLM summary');
  });
});
