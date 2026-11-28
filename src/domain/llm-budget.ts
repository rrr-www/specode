/**
 * LLM spend caps (charter: "LLM calls have token and cost caps enforced from
 * specode.yaml"). Pure module: a deterministic character-based token
 * estimate and a reservation check run BEFORE any provider call. No I/O.
 */

export interface LlmLimits {
  /** Max estimated input tokens (system + user prompt) per provider call. */
  readonly maxInputTokensPerCall: number;
  /** Max output tokens requested per call (sent as `max_tokens`). */
  readonly maxOutputTokensPerCall: number;
  /** Max provider calls per CLI invocation. */
  readonly maxCallsPerRun: number;
  /** Max estimated input + reserved output tokens per CLI invocation. */
  readonly maxTokensPerRun: number;
  /** Max estimated USD per CLI invocation; 0 disables LLM spend entirely. */
  readonly maxCostUsdPerRun: number;
  /** USD per million input tokens used for the estimate. */
  readonly inputCostPerMTokUsd: number;
  /** USD per million output tokens used for the estimate. */
  readonly outputCostPerMTokUsd: number;
  /** Max files whose content is sent in one remediation/audit call. */
  readonly maxFilesPerCall: number;
}

export const DEFAULT_LLM_LIMITS: LlmLimits = {
  maxInputTokensPerCall: 50_000,
  maxOutputTokensPerCall: 2_048,
  maxCallsPerRun: 5,
  maxTokensPerRun: 200_000,
  maxCostUsdPerRun: 1,
  inputCostPerMTokUsd: 5,
  outputCostPerMTokUsd: 25,
  maxFilesPerCall: 20,
};

export interface LlmUsage {
  readonly calls: number;
  readonly tokens: number;
  readonly costUsd: number;
}

export const ZERO_USAGE: LlmUsage = { calls: 0, tokens: 0, costUsd: 0 };

/** Conservative chars-per-token ratio for ASCII text (real tokenizers average ~4 for code/English). */
export const CHARS_PER_TOKEN = 3;

/**
 * Deterministic token estimate. For ASCII it over-counts:
 * ceil(chars / CHARS_PER_TOKEN). Every non-ASCII UTF-16 code unit (CJK, kana,
 * full-width forms, accented letters, each half of a surrogate pair) counts
 * as one whole token on top. That is a typical figure, not an upper bound:
 * some ideographs take two or three tokens and an emoji ZWJ sequence can take
 * more tokens than it has code units, so such text may be under-counted.
 */
export function estimateTokens(text: string): number {
  let nonAscii = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x7f) nonAscii += 1;
  }
  return Math.ceil((text.length - nonAscii) / CHARS_PER_TOKEN) + nonAscii;
}

/** Charter hard cap for any single LLM call. */
export const LLM_HARD_TIMEOUT_MS = 15_000;

/** Clamp a requested timeout into [1, 15000] ms; non-finite → the cap. */
export function clampTimeoutMs(ms: number | undefined): number {
  if (ms === undefined || !Number.isFinite(ms)) return LLM_HARD_TIMEOUT_MS;
  return Math.min(LLM_HARD_TIMEOUT_MS, Math.max(1, Math.floor(ms)));
}

export type BudgetDenialReason = 'input_cap_exceeded' | 'run_budget_exceeded';

export type Reservation =
  | { readonly ok: true; readonly usage: LlmUsage }
  | { readonly ok: false; readonly reason: BudgetDenialReason; readonly detail: string };

/** Usage after one call of `inputTokens` input plus the full output allowance. */
function usageAfter(limits: LlmLimits, usage: LlmUsage, inputTokens: number): LlmUsage {
  const out = limits.maxOutputTokensPerCall;
  return {
    calls: usage.calls + 1,
    tokens: usage.tokens + inputTokens + out,
    costUsd: roundNanoUsd(
      usage.costUsd + (inputTokens * limits.inputCostPerMTokUsd + out * limits.outputCostPerMTokUsd) / 1_000_000,
    ),
  };
}

const withinRun = (limits: LlmLimits, next: LlmUsage): boolean =>
  next.tokens <= limits.maxTokensPerRun && next.costUsd <= limits.maxCostUsdPerRun;

/**
 * The largest input estimate one more call may have so that, with the full
 * output allowance, it stays within `maxTokensPerRun` and `maxCostUsdPerRun`
 * (the per-call input cap and call count are not considered). Negative when
 * not even an empty prompt is affordable. Binary search with the same
 * arithmetic as `reserveLlmCall` (usage is monotone in the input), so a
 * prompt sized to it is never refused for run budget — no float closed form.
 */
export function maxRunInputTokens(limits: LlmLimits, usage: LlmUsage): number {
  const fits = (n: number): boolean => withinRun(limits, usageAfter(limits, usage, n));
  if (!(limits.maxCostUsdPerRun > 0) || !fits(0)) return -1; // 0 disables LLM spend, as in reserveLlmCall
  let lo = 0; // fits
  let hi = Math.max(0, Math.floor(limits.maxTokensPerRun - usage.tokens - limits.maxOutputTokensPerCall)) + 1; // does not fit
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Round a running USD total to a billionth of a dollar, so binary floating
 * point error (0.1 + 0.1 + 0.1 = 0.30000000000000004) never makes a run that
 * exactly reaches `maxCostUsdPerRun` look like it exceeds it.
 */
function roundNanoUsd(usd: number): number {
  return Math.round(usd * 1e9) / 1e9;
}

/**
 * Reserve one call: input tokens plus the full output allowance (worst case,
 * since the reply size is unknown up front). Denied when the call alone or
 * the run total would exceed any cap — the caller must then not call out.
 */
export function reserveLlmCall(limits: LlmLimits, usage: LlmUsage, inputTokens: number): Reservation {
  // A zero cost cap means "LLM disabled", whatever the configured prices are.
  if (!(limits.maxCostUsdPerRun > 0)) {
    return { ok: false, reason: 'run_budget_exceeded', detail: 'llm.maxCostUsdPerRun is 0 — LLM calls are disabled' };
  }
  if (inputTokens > limits.maxInputTokensPerCall) {
    return {
      ok: false,
      reason: 'input_cap_exceeded',
      detail: `prompt ≈${inputTokens} tokens > llm.maxInputTokensPerCall (${limits.maxInputTokensPerCall})`,
    };
  }
  const next = usageAfter(limits, usage, inputTokens);
  const deny = (detail: string): Reservation => ({ ok: false, reason: 'run_budget_exceeded', detail });
  if (next.calls > limits.maxCallsPerRun) return deny(`llm.maxCallsPerRun (${limits.maxCallsPerRun}) reached`);
  if (next.tokens > limits.maxTokensPerRun) {
    return deny(`≈${next.tokens} tokens would exceed llm.maxTokensPerRun (${limits.maxTokensPerRun})`);
  }
  if (next.costUsd > limits.maxCostUsdPerRun) {
    return deny(`≈$${next.costUsd.toFixed(4)} would exceed llm.maxCostUsdPerRun ($${limits.maxCostUsdPerRun})`);
  }
  return { ok: true, usage: next };
}
