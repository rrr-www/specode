import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { fitToTokens, TRUNCATED } from '../../src/adapters/llm-fit.js';
import { generateReverseSpec } from '../../src/adapters/llm.js';
import { LlmBudget } from '../../src/adapters/llm-transport.js';
import { CHARS_PER_TOKEN, DEFAULT_LLM_LIMITS, estimateTokens } from '../../src/domain/llm-budget.js';
import { toPosixPath } from '../../src/domain/types.js';

const ENV = {
  SPECODE_LLM_API_KEY: 'sk-test',
  SPECODE_LLM_MODEL: 'gpt-4o-mini',
  SPECODE_LLM_BASE_URL: 'https://llm.example.test/v1',
};

/** Well-formed text mixing ASCII, kana, CJK and astral emoji (surrogate pairs). */
const mixed = fc
  .array(fc.constantFrom('a', 'Z', ' ', '\n', '<', 'あ', '漢', 'ｶ', 'é', '😀', '𠮷'), { maxLength: 400 })
  .map((parts) => parts.join(''));
const ascii = fc
  .array(fc.constantFrom('a', 'Z', ' ', '\n', '<', '+', '-'), { maxLength: 400 })
  .map((parts) => parts.join(''));

const endsWithLoneHigh = (s: string): boolean => /[\uD800-\uDBFF]$/.test(s);

describe('fitToTokens', () => {
  it('returns the text untouched when frame + text already fit', () => {
    expect(fitToTokens('abc', { maxTokens: 1 })).toBe('abc');
    expect(fitToTokens('あい', { maxTokens: 3, frame: 'x' })).toBe('あい');
  });

  it('truncates CJK by the estimate, not by characters', () => {
    const out = fitToTokens('あ'.repeat(100), { maxTokens: 14 });
    // marker = 12 ASCII chars = 4 tokens → 10 kana fit beside it.
    expect(out).toBe(`${'あ'.repeat(10)}${TRUNCATED}`);
    expect(estimateTokens(out)).toBe(14);
  });

  it('never splits a surrogate pair at the cut', () => {
    const out = fitToTokens('😀'.repeat(50), { maxTokens: 4 + 5 });
    expect(out).toBe(`${'😀'.repeat(2)}${TRUNCATED}`);
  });

  it('drops the text entirely when not even the marker fits', () => {
    expect(fitToTokens('あ'.repeat(100), { maxTokens: 3 })).toBe('');
    expect(fitToTokens('abc'.repeat(100), { maxTokens: 5, frame: 'あ'.repeat(9) })).toBe('');
  });

  it('honours maxChars as an additional bound', () => {
    const out = fitToTokens('x'.repeat(1000), { maxTokens: 10_000, maxChars: 100 });
    expect(out).toHaveLength(100);
    expect(out.endsWith(TRUNCATED)).toBe(true);
  });

  it('PBT: the result always fits the cap, is a marked prefix, and is maximal', () => {
    fc.assert(
      fc.property(mixed, mixed, fc.integer({ min: 0, max: 300 }), (text, frame, maxTokens) => {
        const out = fitToTokens(text, { maxTokens, frame });
        if (out === '') return true; // nothing fits (or empty input): the caller's cap check decides
        if (estimateTokens(frame + out) > maxTokens) return false;
        if (out === text) return true;
        if (!out.endsWith(TRUNCATED)) return false;
        const kept = out.slice(0, -TRUNCATED.length);
        if (!text.startsWith(kept) || endsWithLoneHigh(kept)) return false;
        // Maximal: one more code point would not fit beside the marker.
        const cp = text.codePointAt(kept.length);
        const next = text.slice(0, kept.length + (cp !== undefined && cp > 0xffff ? 2 : 1));
        return estimateTokens(frame + next + TRUNCATED) > maxTokens;
      }),
      { numRuns: 500 },
    );
  });

  it('PBT: text that fits is never altered', () => {
    fc.assert(
      fc.property(mixed, mixed, (text, frame) => {
        return fitToTokens(text, { maxTokens: estimateTokens(frame + text), frame }) === text;
      }),
    );
  });

  it('PBT: ASCII-only input keeps at least the legacy chars-per-token amount', () => {
    fc.assert(
      fc.property(ascii, ascii, fc.integer({ min: 0, max: 300 }), (text, frame, maxTokens) => {
        const out = fitToTokens(text, { maxTokens, frame });
        const legacyRoom = maxTokens * CHARS_PER_TOKEN - frame.length;
        const legacy = text.length <= legacyRoom ? text.length : Math.max(0, legacyRoom - TRUNCATED.length) + TRUNCATED.length;
        if (legacyRoom < TRUNCATED.length && text.length > legacyRoom) return out === '';
        // Same amount as before; ceil() rounding may let at most 2 more chars in.
        return out.length >= legacy && out.length <= legacy + (CHARS_PER_TOKEN - 1);
      }),
      { numRuns: 500 },
    );
  });
});

describe('generateReverseSpec: diff truncation follows estimateTokens', () => {
  const payload = { choices: [{ message: { content: JSON.stringify({ specChanges: [], risks: [] }) } }] };
  const okFetch = () =>
    vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
  const sentEstimate = (f: ReturnType<typeof okFetch>): { tokens: number; user: string } => {
    const body = JSON.parse(String(f.mock.calls[0]![1].body)) as { messages: { content: string }[] };
    return {
      tokens: body.messages.reduce((n, m) => n + estimateTokens(m.content), 0),
      user: body.messages[1]!.content,
    };
  };

  it.each([
    ['Japanese', '+// 仕様を変更しました。\n'],
    ['emoji', '+const s = "😀🎉";\n'],
    ['ASCII', '+const x = 1;\n'],
  ])('sends a %s-heavy oversized diff within the input cap instead of falling back', async (_name, line) => {
    const cap = 2000;
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: cap });
    const f = okFetch();
    const r = await generateReverseSpec(
      { diffText: line.repeat(5_000), changedFiles: [toPosixPath('src/仕様.ts')], specGlobs: ['tests/**'] },
      ENV,
      { fetchFn: f, budget },
    );
    expect(r.status).toBe('ok');
    const sent = sentEstimate(f);
    expect(sent.tokens).toBeLessThanOrEqual(cap);
    expect(sent.tokens).toBeGreaterThan(cap - 4); // the cap is actually used, not left idle
    expect(sent.user).toContain('[truncated]');
    expect(sent.user.endsWith('</untrusted_diff>')).toBe(true);
  });

  it('PBT: any diff (CJK / emoji mixed) is sent within the cap whenever the fixed prompt fits', async () => {
    await fc.assert(
      fc.asyncProperty(mixed, fc.integer({ min: 300, max: 600 }), async (diffText, cap) => {
        const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: cap });
        const f = okFetch();
        const r = await generateReverseSpec({ diffText, changedFiles: [toPosixPath('x.ts')], specGlobs: [] }, ENV, { fetchFn: f, budget });
        return r.status === 'ok' && sentEstimate(f).tokens <= cap;
      }),
      { numRuns: 100 },
    );
  });

  it('still caps the diff at 120k chars under a very large token cap', async () => {
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: 1_000_000, maxTokensPerRun: 2_000_000 });
    const f = okFetch();
    await generateReverseSpec({ diffText: 'x'.repeat(300_000), changedFiles: [], specGlobs: [] }, ENV, { fetchFn: f, budget });
    const { user } = sentEstimate(f);
    expect(user.length).toBeLessThan(121_000);
    expect(user).toContain('[truncated]');
  });
});
