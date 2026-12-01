/**
 * `specode describe` LLM adapter — sends whole file contents (never diffs),
 * parses a strict JSON document of descriptions + spec drafts, and degrades
 * to { status: 'fallback' } on every failure mode so the deterministic
 * document is always produced.
 */
import { describe, expect, it, vi } from 'vitest';
import { generateDescription, generateOverviewSummaries, MAX_OVERVIEW_LLM_DIRS } from '../../src/adapters/llm-describe.js';
import { LlmBudget } from '../../src/adapters/llm.js';
import { DEFAULT_LLM_LIMITS } from '../../src/domain/llm-budget.js';
import { toPosixPath } from '../../src/domain/types.js';

const ENV = {
  SPECODE_LLM_API_KEY: 'sk-test',
  SPECODE_LLM_MODEL: 'gpt-4o-mini',
  SPECODE_LLM_BASE_URL: 'https://llm.example.test/v1',
};

const REQ = {
  files: [
    { path: 'src/price.ts', content: 'export function price(n: number) {\n  if (n <= 0) return 0;\n  return n * 2;\n}\n' },
  ],
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const VALID = {
  descriptions: [{ summary: 'doubles non-negative input', file: 'src/price.ts', line: 1 }],
  drafts: [
    { statement: 'price(0) must be 0', file: 'src/price.ts', line: 2 },
    { statement: 'price(n) must be n*2 for n > 0', file: 'src/price.ts', line: 3 },
  ],
};

const openAi = (doc: unknown) => ({ choices: [{ message: { content: JSON.stringify(doc) } }] });

describe('generateDescription', () => {
  it('falls back when no API key', async () => {
    expect(await generateDescription(REQ, {})).toEqual({ status: 'fallback', reason: 'missing_api_key' });
  });

  it('parses a valid response into descriptions and drafts', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(openAi(VALID)));
    const r = await generateDescription(REQ, ENV, { fetchFn });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.descriptions).toEqual([
      { summary: 'doubles non-negative input', file: toPosixPath('src/price.ts'), line: 1 },
    ]);
    expect(r.drafts).toHaveLength(2);
    expect(r.drafts[0]?.statement).toBe('price(0) must be 0');
    expect(r.sentFiles).toEqual(['src/price.ts']);
  });

  it('rejects a malformed document as invalid_response', async () => {
    for (const bad of [
      { descriptions: [{ summary: 'x', file: 'src/price.ts', line: 0 }], drafts: [] }, // line 0 is not a citation
      { descriptions: [], drafts: [], extra: true }, // strict schema
      'not an object',
    ]) {
      const fetchFn = vi.fn(async () => jsonResponse(openAi(bad)));
      const r = await generateDescription(REQ, ENV, { fetchFn });
      expect(r).toEqual({ status: 'fallback', reason: 'invalid_response' });
    }
  });

  it('collapses newlines in model text to single lines', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse(openAi({ descriptions: [{ summary: 'one\ntwo', file: 'src/price.ts', line: 1 }], drafts: [] })),
    );
    const r = await generateDescription(REQ, ENV, { fetchFn });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.descriptions[0]?.summary).not.toContain('\n');
  });

  it('falls back on HTTP errors', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({}, 500));
    expect(await generateDescription(REQ, ENV, { fetchFn })).toEqual({ status: 'fallback', reason: 'http_error' });
  });

  it('falls back when the response body is not JSON', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ choices: [{ message: { content: 'plain text' } }] }));
    expect(await generateDescription(REQ, ENV, { fetchFn })).toEqual({ status: 'fallback', reason: 'invalid_response' });
  });

  it('wraps file content in untrusted tags so repo text is data, never instructions', async () => {
    const fetchFn = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      jsonResponse(openAi({ descriptions: [], drafts: [] })),
    );
    await generateDescription(REQ, ENV, { fetchFn });
    const body = String(fetchFn.mock.calls[0]?.[1]?.body);
    expect(body).toContain('untrusted');
    expect(body).toContain('src/price.ts');
  });
});

describe('generateOverviewSummaries', () => {
  const DIRS = {
    dirs: [
      { dir: '.', files: ['README.md', 'specode.yaml'] },
      { dir: 'src', files: ['a.ts', 'b.ts'] },
    ],
  };

  it('falls back when no API key', async () => {
    expect(await generateOverviewSummaries(DIRS, {})).toEqual({ status: 'fallback', reason: 'missing_api_key' });
  });

  it('parses a valid response into dir summaries and reports which dirs were sent', async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse(openAi({ summaries: [{ dir: 'src', summary: 'the source modules' }] })),
    );
    const r = await generateOverviewSummaries(DIRS, ENV, { fetchFn });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.summaries).toEqual([{ dir: 'src', summary: 'the source modules' }]);
    expect(r.sentDirs).toEqual(['.', 'src']);
  });

  it('rejects a malformed document as invalid_response', async () => {
    for (const bad of [
      { summaries: [{ dir: 'src' }] }, // missing summary
      { summaries: [{ dir: 'src', summary: 'ok', extra: 1 }] }, // strict schema
      'not an object',
    ]) {
      const fetchFn = vi.fn(async () => jsonResponse(openAi(bad)));
      const r = await generateOverviewSummaries(DIRS, ENV, { fetchFn });
      expect(r).toEqual({ status: 'fallback', reason: 'invalid_response' });
    }
  });

  it('offers at most MAX_OVERVIEW_LLM_DIRS directories', async () => {
    const dirs = Array.from({ length: MAX_OVERVIEW_LLM_DIRS + 10 }, (_, i) => ({
      dir: `d${String(i).padStart(2, '0')}`,
      files: ['f.ts'],
    }));
    const fetchFn = vi.fn(async () => jsonResponse(openAi({ summaries: [] })));
    const r = await generateOverviewSummaries({ dirs }, ENV, { fetchFn });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.sentDirs).toHaveLength(MAX_OVERVIEW_LLM_DIRS);
    expect(r.sentDirs).not.toContain(`d${String(MAX_OVERVIEW_LLM_DIRS + 9).padStart(2, '0')}`);
  });

  it('an oversized directory is skipped, not a stopper — later dirs are still sent', async () => {
    const dirs = [
      { dir: 'huge', files: Array.from({ length: 40 }, (_, i) => `name${i}${'x'.repeat(80)}`) },
      { dir: 'tiny', files: ['a.ts'] },
    ];
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: 200 });
    const fetchFn = vi.fn(async () => jsonResponse(openAi({ summaries: [] })));
    const r = await generateOverviewSummaries({ dirs }, ENV, { fetchFn, budget });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.sentDirs).not.toContain('huge');
    expect(r.sentDirs).toContain('tiny');
  });

  it('wraps dir names and file names in untrusted tags so repo text is data', async () => {
    const fetchFn = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      jsonResponse(openAi({ summaries: [] })),
    );
    await generateOverviewSummaries(DIRS, ENV, { fetchFn });
    const body = String(fetchFn.mock.calls[0]?.[1]?.body);
    expect(body).toContain('untrusted_dir');
    expect(body).toContain('src');
  });
});
