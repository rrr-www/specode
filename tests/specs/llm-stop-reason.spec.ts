import { describe, expect, it, vi } from 'vitest';
import { generateReverseSpec } from '../../src/adapters/llm.js';
import { generateFixes } from '../../src/adapters/llm-remediation.js';
import { LlmBudget } from '../../src/adapters/llm-transport.js';
import { DEFAULT_LLM_LIMITS } from '../../src/domain/llm-budget.js';
import { toPosixPath } from '../../src/domain/types.js';

const ANTHROPIC_ENV = {
  SPECODE_LLM_API_KEY: 'sk-test',
  SPECODE_LLM_MODEL: 'claude-opus-5-5',
  SPECODE_LLM_BASE_URL: 'https://llm.example.test',
};
const OPENAI_ENV = {
  SPECODE_LLM_API_KEY: 'sk-test',
  SPECODE_LLM_MODEL: 'gpt-4o-mini',
  SPECODE_LLM_BASE_URL: 'https://llm.example.test/v1',
};

const REQ = {
  diffText: 'diff --git a/x.ts b/x.ts\n@@ -0,0 +1 @@\n+const x = 1;',
  changedFiles: [toPosixPath('x.ts')],
  specGlobs: ['tests/**'],
};

const SPEC_JSON = JSON.stringify({ specChanges: [{ summary: 'x changed', file: 'x.ts', line: 1 }], risks: [] });
// Shape of a thinking block when display is omitted: empty text plus a signature.
const THINKING = { type: 'thinking', thinking: '', signature: 'c2ln' };

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const respond = (payload: unknown) =>
  vi.fn<Fetch>(async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } }));

const anthropic = (content: unknown, stop_reason: string | null) => respond({ id: 'msg_1', type: 'message', role: 'assistant', content, stop_reason });

describe('Anthropic transport: content blocks', () => {
  it('reads the text block when a thinking block comes first', async () => {
    const f = anthropic([THINKING, { type: 'text', text: SPEC_JSON }], 'end_turn');
    const r = await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: f });
    expect(r).toMatchObject({ status: 'ok', spec: { items: [{ summary: 'x changed' }] } });
  });

  it('ignores non-text blocks with unexpected fields and joins several text blocks', async () => {
    const half = Math.floor(SPEC_JSON.length / 2);
    const f = anthropic(
      [
        THINKING,
        { type: 'redacted_thinking', data: 'eA==' },
        { type: 'text', text: SPEC_JSON.slice(0, half) },
        { type: 'server_tool_use', id: 't', name: 'n', input: {}, text: 42 },
        { type: 'text', text: SPEC_JSON.slice(half) },
      ],
      'end_turn',
    );
    expect((await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: f })).status).toBe('ok');
  });

  it('accepts a missing or null stop_reason', async () => {
    const withNull = anthropic([{ type: 'text', text: SPEC_JSON }], null);
    expect((await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: withNull })).status).toBe('ok');
    const without = respond({ content: [{ type: 'text', text: SPEC_JSON }] });
    expect((await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: without })).status).toBe('ok');
  });

  it('stays invalid_response when a finished reply has no text block', async () => {
    const f = anthropic([THINKING], 'end_turn');
    expect(await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: f })).toEqual({ status: 'fallback', reason: 'invalid_response' });
    const refused = anthropic([], 'refusal');
    expect(await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: refused })).toEqual({ status: 'fallback', reason: 'invalid_response' });
    const badType = respond({ content: [{ type: 'text', text: SPEC_JSON }], stop_reason: 7 });
    expect(await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: badType })).toEqual({ status: 'fallback', reason: 'invalid_response' });
  });
});

describe('output_truncated: the reply hit the output cap', () => {
  it('reports output_truncated when thinking used the whole max_tokens (no text block)', async () => {
    const budget = new LlmBudget(DEFAULT_LLM_LIMITS);
    const f = anthropic([THINKING], 'max_tokens');
    const r = await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: f, budget });
    expect(r).toEqual({ status: 'fallback', reason: 'output_truncated' });
    // The call was made and billed: it stays on the run budget.
    expect(f).toHaveBeenCalledTimes(1);
    expect(budget.usage.calls).toBe(1);
  });

  it('reports output_truncated when the JSON text was cut mid-way', async () => {
    const f = anthropic([THINKING, { type: 'text', text: SPEC_JSON.slice(0, SPEC_JSON.length - 9) }], 'max_tokens');
    expect(await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: f })).toEqual({ status: 'fallback', reason: 'output_truncated' });
    const fix = anthropic([{ type: 'text', text: '{"edits":[{"file":"a.ts","find":"x","repl' }], 'max_tokens');
    expect(await generateFixes({ violations: [], files: [] }, ANTHROPIC_ENV, { fetchFn: fix })).toEqual({ status: 'fallback', reason: 'output_truncated' });
  });

  it('still uses a reply whose JSON object is complete despite max_tokens', async () => {
    const f = anthropic([{ type: 'text', text: `${SPEC_JSON}\nNote: the` }], 'max_tokens');
    expect((await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: f })).status).toBe('ok');
  });

  it('maps OpenAI finish_reason "length" the same way (null or cut content)', async () => {
    const empty = respond({ choices: [{ finish_reason: 'length', message: { content: null } }] });
    expect(await generateReverseSpec(REQ, OPENAI_ENV, { fetchFn: empty })).toEqual({ status: 'fallback', reason: 'output_truncated' });
    const cut = respond({ choices: [{ finish_reason: 'length', message: { content: '{"specChanges":[{"summ' } }] });
    expect(await generateReverseSpec(REQ, OPENAI_ENV, { fetchFn: cut })).toEqual({ status: 'fallback', reason: 'output_truncated' });
    const done = respond({ choices: [{ finish_reason: 'stop', message: { content: '{"specChanges":[{"summ' } }] });
    expect(await generateReverseSpec(REQ, OPENAI_ENV, { fetchFn: done })).toEqual({ status: 'fallback', reason: 'invalid_response' });
  });
});

describe('Anthropic request shape is unchanged', () => {
  it('sends max_tokens from the configured cap and no thinking / sampling parameters', async () => {
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxOutputTokensPerCall: 4096 });
    const f = anthropic([{ type: 'text', text: SPEC_JSON }], 'end_turn');
    await generateReverseSpec(REQ, ANTHROPIC_ENV, { fetchFn: f, budget });
    const body = JSON.parse(String(f.mock.calls[0]![1].body)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'system']);
    expect(body['max_tokens']).toBe(4096);
  });
});
