import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  CHARS_PER_TOKEN,
  DEFAULT_LLM_LIMITS,
  LLM_HARD_TIMEOUT_MS,
  ZERO_USAGE,
  clampTimeoutMs,
  estimateTokens,
  reserveLlmCall,
} from '../../src/domain/llm-budget.js';
import type { LlmLimits } from '../../src/domain/llm-budget.js';

const L = (over: Partial<LlmLimits> = {}): LlmLimits => ({ ...DEFAULT_LLM_LIMITS, ...over });

describe('estimateTokens', () => {
  it('is a conservative ceil(chars / CHARS_PER_TOKEN)', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a')).toBe(1);
    expect(estimateTokens('a'.repeat(CHARS_PER_TOKEN * 10))).toBe(10);
    expect(estimateTokens('a'.repeat(CHARS_PER_TOKEN * 10 + 1))).toBe(11);
  });

  it('PBT: monotone in length and never under-counts by more than one token', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        const t = estimateTokens(a + b);
        return t >= estimateTokens(a) && t * CHARS_PER_TOKEN >= (a + b).length;
      }),
    );
  });
});

describe('clampTimeoutMs', () => {
  it('never exceeds the 15s charter cap and defaults to it', () => {
    expect(LLM_HARD_TIMEOUT_MS).toBe(15_000);
    expect(clampTimeoutMs(undefined)).toBe(15_000);
    expect(clampTimeoutMs(16_500)).toBe(15_000);
    expect(clampTimeoutMs(5)).toBe(5);
    expect(clampTimeoutMs(0)).toBe(1);
    expect(clampTimeoutMs(Number.NaN)).toBe(15_000);
    expect(clampTimeoutMs(Number.POSITIVE_INFINITY)).toBe(15_000);
  });

  it('PBT: always within [1, 15000]', () => {
    fc.assert(
      fc.property(fc.double(), (ms) => {
        const t = clampTimeoutMs(ms);
        return t >= 1 && t <= 15_000;
      }),
    );
  });
});

describe('reserveLlmCall', () => {
  it('reserves input + worst-case output tokens and the matching cost', () => {
    const limits = L({ maxOutputTokensPerCall: 100, inputCostPerMTokUsd: 1, outputCostPerMTokUsd: 2 });
    const r = reserveLlmCall(limits, ZERO_USAGE, 1000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.usage.calls).toBe(1);
    expect(r.usage.tokens).toBe(1100);
    expect(r.usage.costUsd).toBeCloseTo(1000 / 1e6 + 200 / 1e6, 12);
  });

  it('denies a call whose input exceeds the per-call cap', () => {
    const r = reserveLlmCall(L({ maxInputTokensPerCall: 10 }), ZERO_USAGE, 11);
    expect(r).toMatchObject({ ok: false, reason: 'input_cap_exceeded' });
    if (r.ok) return;
    expect(r.detail).toContain('maxInputTokensPerCall');
  });

  it('denies once the per-run call cap is reached', () => {
    const r = reserveLlmCall(L({ maxCallsPerRun: 1 }), { calls: 1, tokens: 0, costUsd: 0 }, 1);
    expect(r).toMatchObject({ ok: false, reason: 'run_budget_exceeded' });
    if (r.ok) return;
    expect(r.detail).toContain('maxCallsPerRun');
  });

  it('denies when the run token budget would be exceeded', () => {
    const limits = L({ maxTokensPerRun: 1000, maxOutputTokensPerCall: 100 });
    const r = reserveLlmCall(limits, { calls: 0, tokens: 950, costUsd: 0 }, 10);
    expect(r).toMatchObject({ ok: false, reason: 'run_budget_exceeded' });
    if (r.ok) return;
    expect(r.detail).toContain('maxTokensPerRun');
  });

  it('denies when the estimated run cost would be exceeded (0 disables LLM spend)', () => {
    const r = reserveLlmCall(L({ maxCostUsdPerRun: 0 }), ZERO_USAGE, 1);
    expect(r).toMatchObject({ ok: false, reason: 'run_budget_exceeded' });
    if (r.ok) return;
    expect(r.detail).toContain('maxCostUsdPerRun');
  });

  it('PBT: an approved reservation never pushes usage past any cap', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 200_000 }),
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 500_000 }),
        (input, calls, tokens) => {
          const limits = DEFAULT_LLM_LIMITS;
          const r = reserveLlmCall(limits, { calls, tokens, costUsd: 0 }, input);
          if (!r.ok) return true;
          return (
            input <= limits.maxInputTokensPerCall &&
            r.usage.calls <= limits.maxCallsPerRun &&
            r.usage.tokens <= limits.maxTokensPerRun &&
            r.usage.costUsd <= limits.maxCostUsdPerRun
          );
        },
      ),
    );
  });
});

describe('reserveLlmCall: a run may spend exactly its cost cap', () => {
  // 1000 output tokens at $100/MTok = $0.10 per call, no input cost.
  const tenCents = (cap: number) =>
    L({ maxCostUsdPerRun: cap, inputCostPerMTokUsd: 0, maxOutputTokensPerCall: 1000, outputCostPerMTokUsd: 100 });

  it('$0.30 cap with $0.10 reservations allows the third call and denies the fourth', () => {
    let usage = ZERO_USAGE;
    for (let i = 0; i < 3; i += 1) {
      const r = reserveLlmCall(tenCents(0.3), usage, 0);
      expect(r.ok, `call ${i + 1}`).toBe(true);
      if (r.ok) usage = r.usage;
    }
    expect(usage.costUsd).toBeLessThanOrEqual(0.3);
    const fourth = reserveLlmCall(tenCents(0.3), usage, 0);
    expect(fourth.ok).toBe(false);
    if (!fourth.ok) expect(fourth.reason).toBe('run_budget_exceeded');
  });

  it('PBT: n calls of c cents fit a cap of n·c cents exactly, the next one never does', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 99 }), (n, cents) => {
        const limits = L({
          maxCostUsdPerRun: (n * cents) / 100,
          maxCallsPerRun: 1000,
          maxTokensPerRun: 10_000_000,
          inputCostPerMTokUsd: 0,
          maxOutputTokensPerCall: 1000,
          outputCostPerMTokUsd: cents * 10,
        });
        let usage = ZERO_USAGE;
        for (let i = 0; i < n; i += 1) {
          const r = reserveLlmCall(limits, usage, 0);
          expect(r.ok).toBe(true);
          if (r.ok) usage = r.usage;
        }
        expect(usage.costUsd).toBeLessThanOrEqual(limits.maxCostUsdPerRun);
        expect(reserveLlmCall(limits, usage, 0).ok).toBe(false);
      }),
    );
  });
});
