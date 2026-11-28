/**
 * Shared LLM transport: budget reservation BEFORE the request, a clamped
 * timeout (≤ 15s), `max_tokens` from the configured cap, and classification
 * of every failure into a FallbackReason. Node built-in fetch only.
 *
 * Anthropic replies may carry `thinking` blocks before the `text` block, and
 * thinking counts against `max_tokens`: a reply cut by the cap
 * (`stop_reason: "max_tokens"`) can have partial text or none at all. That
 * case is reported as `output_truncated`, not `invalid_response`. The request
 * carries no `thinking` / effort / sampling parameters — which of them a
 * model accepts differs per model, and `SPECODE_LLM_MODEL` is free-form.
 */

import { z } from 'zod/v3';
import {
  clampTimeoutMs,
  DEFAULT_LLM_LIMITS,
  estimateTokens,
  reserveLlmCall,
  ZERO_USAGE,
} from '../domain/llm-budget.js';
import type { LlmLimits, LlmUsage, Reservation } from '../domain/llm-budget.js';
import type { LlmConfig, LlmConfigFailure } from './llm-config.js';

export type FallbackReason =
  | LlmConfigFailure
  | 'http_error'
  | 'timeout'
  | 'invalid_response'
  /**
   * The provider stopped at `llm.maxOutputTokensPerCall` before a complete
   * JSON reply. The call WAS made (and billed) — it counts as an attempt.
   */
  | 'output_truncated'
  /** The prompt alone exceeds `llm.maxInputTokensPerCall` — not sent. */
  | 'input_cap_exceeded'
  /** Calls / tokens / estimated cost for this run are spent — not sent. */
  | 'run_budget_exceeded';

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** Per-run spend tracker; create one per CLI invocation and share it. */
export class LlmBudget {
  usage: LlmUsage = ZERO_USAGE;
  /** Human-readable reason of the most recent denial, for reporting. */
  lastDenial: string | undefined;
  readonly limits: LlmLimits;
  constructor(limits: LlmLimits = DEFAULT_LLM_LIMITS) {
    this.limits = limits;
  }

  reserve(inputTokens: number): Reservation {
    const r = reserveLlmCall(this.limits, this.usage, inputTokens);
    if (r.ok) this.usage = r.usage;
    else this.lastDenial = r.detail;
    return r;
  }
}

export interface LlmCallOptions {
  readonly timeoutMs?: number;
  readonly fetchFn?: FetchFn;
  readonly budget?: LlmBudget;
}

/**
 * Defuse wrapper delimiters inside untrusted text. Every `<untrusted_…>` or
 * `</untrusted_…>` lookalike gets its `<` escaped so data can never close
 * (or open) a wrapper and smuggle instructions outside it.
 */
export function neutralizeUntrusted(text: string): string {
  return text.replace(/<(?=\s*\/?\s*untrusted_)/gi, '&lt;');
}

/** Wrap untrusted text in a tag after neutralising embedded delimiters. */
export function wrapUntrusted(tag: string, text: string): string {
  return [`<untrusted_${tag}>`, neutralizeUntrusted(text), `</untrusted_${tag}>`].join('\n');
}

/** The reply was cut by the output cap before a usable JSON object. */
class TruncatedError extends Error {}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

function extractJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON object in response');
  return JSON.parse(text.slice(start, end + 1));
}

// Transport envelopes are external input too — validate before digging.
const openAiBodySchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string().nullish() }).optional(),
      }),
    )
    .optional(),
});
// Blocks other than `text` (thinking, redacted_thinking, tool use, …) have
// their own fields; only `type` and a string `text` are read.
const anthropicBodySchema = z.object({
  stop_reason: z.string().nullish(),
  content: z.array(z.object({ type: z.string().optional(), text: z.unknown() })).optional(),
});

/** Parse the reply text; a reply cut by the output cap is `TruncatedError` unless its JSON is complete. */
function parseReply(text: string | undefined, truncated: boolean, missing: string): unknown {
  try {
    if (text === undefined) throw new Error(missing);
    return extractJsonObject(text);
  } catch (e) {
    throw truncated ? new TruncatedError('reply stopped at the output token cap') : e;
  }
}

interface Req {
  readonly cfg: LlmConfig;
  readonly system: string;
  readonly user: string;
  readonly maxTokens: number;
  readonly signal: AbortSignal;
  readonly fetchFn: FetchFn;
}

async function post(r: Req, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const res = await r.fetchFn(url, {
    method: 'POST',
    signal: r.signal,
    redirect: 'manual', // never follow redirects — auth headers could leak
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new HttpError(res.status);
  return res.json();
}

async function callOpenAi(r: Req): Promise<unknown> {
  const json = await post(r, `${r.cfg.baseUrl}/chat/completions`, { authorization: `Bearer ${r.cfg.apiKey}` }, {
    model: r.cfg.model,
    temperature: 0,
    max_tokens: r.maxTokens,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: r.system },
      { role: 'user', content: r.user },
    ],
  });
  const choice = openAiBodySchema.parse(json).choices?.[0];
  return parseReply(choice?.message?.content ?? undefined, choice?.finish_reason === 'length', 'missing choices[0].message.content');
}

async function callAnthropic(r: Req): Promise<unknown> {
  const json = await post(
    r,
    `${r.cfg.baseUrl}/v1/messages`,
    { 'x-api-key': r.cfg.apiKey, 'anthropic-version': '2023-06-01' },
    { model: r.cfg.model, max_tokens: r.maxTokens, system: r.system, messages: [{ role: 'user', content: r.user }] },
  );
  const body = anthropicBodySchema.parse(json);
  const texts = (body.content ?? []).flatMap((c) => (c.type === 'text' && typeof c.text === 'string' ? [c.text] : []));
  return parseReply(texts.length > 0 ? texts.join('') : undefined, body.stop_reason === 'max_tokens', 'missing text content block');
}

/**
 * Shared transport: budget check (no request when a cap would be exceeded),
 * provider call with a ≤15s timeout, and fallback classification.
 */
export async function callProvider(
  cfg: LlmConfig,
  systemPrompt: string,
  userPrompt: string,
  options: LlmCallOptions = {},
): Promise<{ raw: unknown } | FallbackReason> {
  const budget = options.budget ?? new LlmBudget();
  const reservation = budget.reserve(estimateTokens(systemPrompt) + estimateTokens(userPrompt));
  if (!reservation.ok) return reservation.reason;
  const fetchFn: FetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), clampTimeoutMs(options.timeoutMs));
  const req: Req = {
    cfg,
    system: systemPrompt,
    user: userPrompt,
    maxTokens: budget.limits.maxOutputTokensPerCall,
    signal: controller.signal,
    fetchFn,
  };
  try {
    return { raw: cfg.provider === 'anthropic' ? await callAnthropic(req) : await callOpenAi(req) };
  } catch (e) {
    if (controller.signal.aborted) return 'timeout';
    if (e instanceof HttpError) return 'http_error';
    if (e instanceof TruncatedError) return 'output_truncated';
    return 'invalid_response';
  } finally {
    clearTimeout(timer);
  }
}
