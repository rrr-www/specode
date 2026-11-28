import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { generateAuditReview, generateFixes } from '../../src/adapters/llm-remediation.js';
import type { FixRequest } from '../../src/adapters/llm-remediation.js';
import { LlmBudget } from '../../src/adapters/llm-transport.js';
import { DEFAULT_LLM_LIMITS, estimateTokens } from '../../src/domain/llm-budget.js';

const ENV = {
  SPECODE_LLM_API_KEY: 'sk-test',
  SPECODE_LLM_MODEL: 'gpt-4o-mini',
  SPECODE_LLM_BASE_URL: 'https://llm.example.test/v1',
};

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const okFetch = (content = '{"edits":[]}') =>
  vi.fn<Fetch>(
    async () =>
      new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
  );

interface Sent {
  readonly tokens: number;
  readonly user: string;
}
const sent = (f: ReturnType<typeof okFetch>): Sent => {
  const body = JSON.parse(String(f.mock.calls[0]![1].body)) as { messages: { content: string }[] };
  return { tokens: body.messages.reduce((n, m) => n + estimateTokens(m.content), 0), user: body.messages[1]!.content };
};
const v = (file: string, line = 1): FixRequest['violations'][number] => ({ code: 'ESCAPE_HATCH', file, line, message: `bad ${file}`, fix: 'remove it' });
const file = (path: string, chars: number, ch = 'q') => ({ path, content: `// ${path}\n${ch.repeat(chars)}` });

describe('generateFixes: whole-file selection under the input cap', () => {
  it('sends as many whole files as fit the default cap instead of falling back', async () => {
    const files = Array.from({ length: 10 }, (_, i) => file(`src/f${i}.ts`, 19_000));
    const budget = new LlmBudget(DEFAULT_LLM_LIMITS);
    const f = okFetch();
    const r = await generateFixes({ violations: files.map((x) => v(x.path)), files }, ENV, { fetchFn: f, budget });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    const s = sent(f);
    expect(s.tokens).toBeLessThanOrEqual(DEFAULT_LLM_LIMITS.maxInputTokensPerCall);
    expect(r.sentFiles).toEqual(files.slice(0, 7).map((x) => x.path)); // 7 × ≈6.3k tokens fit 50k
    expect(r.omittedFiles).toEqual(files.slice(7).map((x) => x.path));
    for (const x of files) {
      const included = r.sentFiles?.includes(x.path) === true;
      expect(s.user.includes(`--- ${x.path}\n${x.content}\n`)).toBe(included); // whole file or nothing
      expect(s.user.includes(`--- ${x.path}`)).toBe(included);
    }
  });

  it('prefers files cited by violations, in violation order', async () => {
    const files = Array.from({ length: 10 }, (_, i) => file(`src/f${i}.ts`, 19_000));
    const f = okFetch();
    const r = await generateFixes({ violations: [v('src/f9.ts'), v('src/f8.ts'), v('src/f9.ts', 7)], files }, ENV, { fetchFn: f });
    expect(r).toMatchObject({ status: 'ok', sentFiles: ['src/f9.ts', 'src/f8.ts', 'src/f0.ts', 'src/f1.ts', 'src/f2.ts', 'src/f3.ts', 'src/f4.ts'] });
  });

  it('skips a file that does not fit, keeps filling with smaller ones, and hides the skipped file’s violations', async () => {
    const files = [file('src/a.ts', 6_000), file('src/big.ts', 6_000), file('src/c.ts', 300)];
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: 3_000 });
    const f = okFetch();
    const r = await generateFixes({ violations: [v('src/a.ts'), v('src/big.ts'), v('src/c.ts'), v('tests/x.spec.ts')], files }, ENV, { fetchFn: f, budget });
    expect(r).toMatchObject({ status: 'ok', sentFiles: ['src/a.ts', 'src/c.ts'], omittedFiles: ['src/big.ts'] });
    const { user, tokens } = sent(f);
    expect(tokens).toBeLessThanOrEqual(3_000);
    expect(user).not.toContain('src/big.ts');
    expect(user).toContain('bad src/a.ts');
    expect(user).toContain('bad tests/x.spec.ts'); // violations of files that were never candidates stay listed
  });

  it('does not let the violations of a file that is left out crowd out files that fit', async () => {
    // 7 small files with 1 violation each, then one file too big to send with 85 violations.
    const small = Array.from({ length: 7 }, (_, i) => file(`src/f${i}.ts`, 1_200));
    const big = file('src/big.ts', 20_000);
    const violations = [...small.map((x) => v(x.path)), ...Array.from({ length: 85 }, (_, i) => v(big.path, i + 1))];
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: 3_400 });
    const f = okFetch();
    const r = await generateFixes({ violations, files: [...small, big] }, ENV, { fetchFn: f, budget });
    expect(r).toMatchObject({ status: 'ok', sentFiles: small.map((x) => x.path), omittedFiles: [big.path] });
    const { user, tokens } = sent(f);
    expect(tokens).toBeLessThanOrEqual(3_400);
    expect(user).not.toContain('src/big.ts');
  });

  it('a later file pays for its own violations: it is left out when they do not fit with it', async () => {
    const files = [file('src/a.ts', 1_200), file('src/b.ts', 1_200)];
    const violations = [v('src/a.ts'), ...Array.from({ length: 85 }, (_, i) => v('src/b.ts', i + 1))];
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: 1_400 });
    const f = okFetch();
    const r = await generateFixes({ violations, files }, ENV, { fetchFn: f, budget });
    expect(r).toMatchObject({ status: 'ok', sentFiles: ['src/a.ts'], omittedFiles: ['src/b.ts'] });
    expect(sent(f).tokens).toBeLessThanOrEqual(1_400);
  });

  it('counts CJK content by the estimate when deciding what fits', async () => {
    const files = [file('src/ja.ts', 2_500, 'あ'), file('src/en.ts', 2_500)];
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: 3_000 });
    const f = okFetch();
    const r = await generateFixes({ violations: [v('src/en.ts'), v('src/ja.ts')], files }, ENV, { fetchFn: f, budget });
    expect(r).toMatchObject({ status: 'ok', sentFiles: ['src/en.ts'], omittedFiles: ['src/ja.ts'] });
    expect(sent(f).tokens).toBeLessThanOrEqual(3_000);
  });

  it('honours maxFilesPerCall on the selected set', async () => {
    const files = Array.from({ length: 5 }, (_, i) => file(`src/f${i}.ts`, 10));
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxFilesPerCall: 2 });
    const r = await generateFixes({ violations: [v('src/f4.ts')], files }, ENV, { fetchFn: okFetch(), budget });
    expect(r).toMatchObject({ status: 'ok', sentFiles: ['src/f4.ts', 'src/f0.ts'], omittedFiles: ['src/f1.ts', 'src/f2.ts', 'src/f3.ts'] });
  });

  it('falls back with input_cap_exceeded (no request) when no single file fits', async () => {
    const files = [file('src/a.ts', 9_000), file('src/b.ts', 12_000)];
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: 1_000 });
    const f = okFetch();
    const r = await generateFixes({ violations: [v('src/b.ts')], files }, ENV, { fetchFn: f, budget });
    expect(r).toEqual({ status: 'fallback', reason: 'input_cap_exceeded' });
    expect(f).not.toHaveBeenCalled();
    expect(budget.lastDenial).toContain('llm.maxInputTokensPerCall');
    expect(budget.usage.calls).toBe(0);
  });

  it('reports no sent files when there was nothing to send', async () => {
    const r = await generateFixes({ violations: [], files: [] }, ENV, { fetchFn: okFetch() });
    expect(r).toEqual({ status: 'ok', edits: [], sentFiles: [], omittedFiles: [] });
  });

  it('applies the same whole-file selection to the audit review but keeps every violation', async () => {
    const files = [file('src/a.ts', 6_000), file('src/big.ts', 6_000), file('src/c.ts', 300)];
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: 3_000 });
    const f = okFetch('{"findings":[]}');
    const r = await generateAuditReview({ violations: [v('src/a.ts'), v('src/big.ts')], files }, ENV, { fetchFn: f, budget });
    expect(r.status).toBe('ok');
    const { user, tokens } = sent(f);
    expect(tokens).toBeLessThanOrEqual(3_000);
    expect(user).toContain('--- src/a.ts');
    expect(user).toContain('--- src/c.ts');
    expect(user).not.toContain('--- src/big.ts');
    expect(user).toContain('bad src/big.ts');
  });

  it('PBT: deterministic, within the cap, and sent/omitted partition the input', async () => {
    const unit = fc.constantFrom('a', '\n', '<', 'あ', '😀');
    const fileArb = fc.tuple(fc.array(unit, { maxLength: 300 }), fc.boolean());
    await fc.assert(
      fc.asyncProperty(
        fc.array(fileArb, { maxLength: 8 }),
        fc.integer({ min: 120, max: 700 }),
        fc.integer({ min: 1, max: 8 }),
        async (specs, cap, maxFiles) => {
          const files = specs.map(([parts], i) => ({ path: `src/f${i}.ts`, content: parts.join('') }));
          const violations = specs.flatMap(([, cited], i) => (cited ? [v(`src/f${i}.ts`)] : [])).reverse();
          const run = async () => {
            const f = okFetch();
            const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: cap, maxFilesPerCall: maxFiles });
            const r = await generateFixes({ violations, files }, ENV, { fetchFn: f, budget });
            return { r, f };
          };
          const { r, f } = await run();
          const again = await run();
          if (JSON.stringify(r) !== JSON.stringify(again.r)) return false;
          if (r.status !== 'ok') return r.reason === 'input_cap_exceeded' && f.mock.calls.length === 0;
          const s = sent(f);
          if (s.user !== sent(again.f).user || s.tokens > cap) return false;
          const sentFiles = r.sentFiles ?? [];
          const omitted = r.omittedFiles ?? [];
          if (sentFiles.length > maxFiles) return false;
          if (files.length > 0 && sentFiles.length === 0) return false;
          const all = [...sentFiles, ...omitted].sort();
          if (JSON.stringify(all) !== JSON.stringify(files.map((x) => x.path).sort())) return false;
          return files.every((x) => s.user.includes(`--- ${x.path}\n`) === sentFiles.includes(x.path));
        },
      ),
      { numRuns: 150 },
    );
  });
});
