/**
 * Token estimate for non-ASCII text and the "cost cap 0 disables LLM" rule.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { CHARS_PER_TOKEN, DEFAULT_LLM_LIMITS, ZERO_USAGE, estimateTokens, reserveLlmCall } from '../../src/domain/llm-budget.js';

const uni = fc.string({ unit: 'binary' });
const legacy = (s: string): number => Math.ceil(s.length / CHARS_PER_TOKEN);

describe('estimateTokens: non-ASCII text', () => {
  it('counts CJK, kana and full-width characters as at least one token each', () => {
    expect(estimateTokens('日本語の仕様書')).toBeGreaterThanOrEqual(7);
    expect(estimateTokens('ひらがなカタカナ')).toBeGreaterThanOrEqual(8);
    expect(estimateTokens('ＡＢＣ１２３')).toBeGreaterThanOrEqual(6);
    expect(estimateTokens('한국어')).toBeGreaterThanOrEqual(3);
    expect(estimateTokens('é')).toBeGreaterThanOrEqual(1);
  });

  it('adds the non-ASCII count on top of the ASCII estimate', () => {
    expect(estimateTokens('abc日本')).toBe(3);
    expect(estimateTokens('abcd日本')).toBe(4);
    expect(estimateTokens(`${'a'.repeat(30)}${'語'.repeat(10)}`)).toBe(20);
  });

  it('keeps the ASCII estimate exactly at ceil(chars / CHARS_PER_TOKEN)', () => {
    expect(estimateTokens('a'.repeat(31))).toBe(11);
    expect(estimateTokens('const x = 1;\n')).toBe(legacy('const x = 1;\n'));
  });

  it('PBT: ASCII-only text never estimates below the legacy value', () => {
    const ascii = fc.string({ unit: fc.integer({ min: 0, max: 0x7f }).map((c) => String.fromCharCode(c)) });
    fc.assert(fc.property(ascii, (s) => estimateTokens(s) >= legacy(s)));
  });

  it('PBT: never below the legacy value and at least one token per non-ASCII code unit', () => {
    fc.assert(
      fc.property(uni, (s) => {
        const nonAscii = [...Array(s.length).keys()].filter((i) => s.charCodeAt(i) > 0x7f).length;
        const t = estimateTokens(s);
        return t >= legacy(s) && t >= nonAscii;
      }),
    );
  });

  it('PBT: monotone — adding characters anywhere never lowers the estimate', () => {
    fc.assert(
      fc.property(uni, uni, uni, (a, b, c) => {
        const whole = estimateTokens(a + b + c);
        return whole >= estimateTokens(a + c) && whole >= estimateTokens(b);
      }),
    );
  });
});

describe('reserveLlmCall: maxCostUsdPerRun = 0 disables LLM calls', () => {
  it('denies even when both prices are 0', () => {
    const limits = { ...DEFAULT_LLM_LIMITS, maxCostUsdPerRun: 0, inputCostPerMTokUsd: 0, outputCostPerMTokUsd: 0 };
    const r = reserveLlmCall(limits, ZERO_USAGE, 1);
    expect(r).toMatchObject({ ok: false, reason: 'run_budget_exceeded' });
    if (r.ok) return;
    expect(r.detail).toContain('maxCostUsdPerRun');
  });

  it('denies a zero-token call too', () => {
    const limits = { ...DEFAULT_LLM_LIMITS, maxCostUsdPerRun: 0, inputCostPerMTokUsd: 0, outputCostPerMTokUsd: 0 };
    expect(reserveLlmCall(limits, ZERO_USAGE, 0).ok).toBe(false);
  });

  it('still allows free models under a positive cost cap', () => {
    const limits = { ...DEFAULT_LLM_LIMITS, inputCostPerMTokUsd: 0, outputCostPerMTokUsd: 0 };
    expect(reserveLlmCall(limits, ZERO_USAGE, 10).ok).toBe(true);
  });

  it('PBT: a zero cost cap denies every call', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100_000 }), fc.double({ min: 0, max: 1000, noNaN: true }), (input, price) => {
        const limits = { ...DEFAULT_LLM_LIMITS, maxCostUsdPerRun: 0, inputCostPerMTokUsd: price, outputCostPerMTokUsd: price };
        return !reserveLlmCall(limits, ZERO_USAGE, input).ok;
      }),
    );
  });
});
