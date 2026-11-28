import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { generateAuditReview, generateFixes } from '../../src/adapters/llm-remediation.js';
import type { FixRequest } from '../../src/adapters/llm-remediation.js';
import { buildFilePrompt } from '../../src/adapters/llm-fit.js';
import type { PromptViolation } from '../../src/adapters/llm-fit.js';
import { LlmBudget } from '../../src/adapters/llm-transport.js';
import { DEFAULT_LLM_LIMITS, estimateTokens, maxRunInputTokens, reserveLlmCall } from '../../src/domain/llm-budget.js';
import type { LlmLimits } from '../../src/domain/llm-budget.js';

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
const sentTokens = (f: ReturnType<typeof okFetch>): number => {
  const body = JSON.parse(String(f.mock.calls[0]![1].body)) as { messages: { content: string }[] };
  return body.messages.reduce((n, m) => n + estimateTokens(m.content), 0);
};
const v = (file: string, line = 1): FixRequest['violations'][number] => ({ code: 'ESCAPE_HATCH', file, line, message: `bad ${file}`, fix: 'remove it' });
const file = (path: string, chars: number) => ({ path, content: `// ${path}\n${'q'.repeat(chars)}` });
const L = (over: Partial<LlmLimits> = {}): LlmLimits => ({ ...DEFAULT_LLM_LIMITS, ...over });

describe('maxRunInputTokens: the largest input the run caps still allow', () => {
  it('is the run token budget left after the output allowance', () => {
    expect(maxRunInputTokens(L({ maxTokensPerRun: 5_000, maxOutputTokensPerCall: 2_048 }), { calls: 0, tokens: 0, costUsd: 0 })).toBe(2_952);
    expect(maxRunInputTokens(L({ maxTokensPerRun: 5_000, maxOutputTokensPerCall: 2_048 }), { calls: 1, tokens: 1_000, costUsd: 0 })).toBe(1_952);
  });

  it('is bounded by the cost cap too, and negative when nothing is affordable', () => {
    const limits = L({ maxCostUsdPerRun: 0.01, inputCostPerMTokUsd: 1, outputCostPerMTokUsd: 0, maxOutputTokensPerCall: 0 });
    expect(maxRunInputTokens(limits, { calls: 0, tokens: 0, costUsd: 0 })).toBe(10_000);
    expect(maxRunInputTokens(L({ maxCostUsdPerRun: 0 }), { calls: 0, tokens: 0, costUsd: 0 })).toBeLessThan(0);
    expect(maxRunInputTokens(L({ maxCostUsdPerRun: 0, inputCostPerMTokUsd: 0, outputCostPerMTokUsd: 0 }), { calls: 0, tokens: 0, costUsd: 0 })).toBeLessThan(0);
    expect(maxRunInputTokens(L({ maxTokensPerRun: 100, maxOutputTokensPerCall: 200 }), { calls: 0, tokens: 0, costUsd: 0 })).toBeLessThan(0);
  });

  it('PBT: exactly the boundary reserveLlmCall applies on run tokens and cost', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 0, max: 8_000 }),
        fc.oneof(fc.constant(0), fc.double({ min: 0, max: 2, noNaN: true })),
        fc.double({ min: 0, max: 50, noNaN: true }),
        fc.double({ min: 0, max: 50, noNaN: true }),
        fc.integer({ min: 0, max: 100_000 }),
        (runTokens, out, cost, inPrice, outPrice, used) => {
          const limits = L({
            maxInputTokensPerCall: Number.MAX_SAFE_INTEGER,
            maxCallsPerRun: 1_000,
            maxTokensPerRun: runTokens,
            maxOutputTokensPerCall: out,
            maxCostUsdPerRun: cost,
            inputCostPerMTokUsd: inPrice,
            outputCostPerMTokUsd: outPrice,
          });
          const usage = { calls: 0, tokens: used, costUsd: (used * inPrice) / 1e6 };
          const n = maxRunInputTokens(limits, usage);
          if (n >= 0 && !reserveLlmCall(limits, usage, n).ok) return false;
          return !reserveLlmCall(limits, usage, Math.max(0, n + 1)).ok || n + 1 < 0;
        },
      ),
    );
  });
});

describe('remediation/audit selection respects the remaining run budget (P17-1)', () => {
  it('sends the files that fit the run budget instead of a larger selection the run refuses', async () => {
    const files = [file('src/a.ts', 6_000), file('src/b.ts', 6_000), file('src/c.ts', 6_000)];
    // Per-call input cap fits two files, but the run cap minus the 2,048 output allowance fits one.
    const budget = new LlmBudget(L({ maxInputTokensPerCall: 4_340, maxTokensPerRun: 5_000, maxOutputTokensPerCall: 2_048 }));
    const f = okFetch();
    const r = await generateFixes({ violations: files.map((x) => v(x.path)), files }, ENV, { fetchFn: f, budget });
    expect(r).toMatchObject({ status: 'ok', sentFiles: ['src/a.ts'], omittedFiles: ['src/b.ts', 'src/c.ts'] });
    expect(f).toHaveBeenCalledTimes(1);
    expect(sentTokens(f) + 2_048).toBeLessThanOrEqual(5_000);
    expect(budget.usage.tokens).toBeLessThanOrEqual(5_000);
    expect(budget.usage.calls).toBe(1);
  });

  it('accounts for what earlier calls in the same run already reserved', async () => {
    const files = [file('src/a.ts', 3_000), file('src/b.ts', 3_000)];
    const budget = new LlmBudget(L({ maxInputTokensPerCall: 10_000, maxTokensPerRun: 8_000, maxOutputTokensPerCall: 2_000 }));
    const f1 = okFetch();
    const first = await generateFixes({ violations: files.map((x) => v(x.path)), files }, ENV, { fetchFn: f1, budget });
    expect(first).toMatchObject({ status: 'ok', sentFiles: ['src/a.ts', 'src/b.ts'] });
    const f2 = okFetch();
    const second = await generateFixes({ violations: files.map((x) => v(x.path)), files }, ENV, { fetchFn: f2, budget });
    expect(second).toMatchObject({ status: 'ok', sentFiles: ['src/a.ts'], omittedFiles: ['src/b.ts'] });
    expect(budget.usage.tokens).toBeLessThanOrEqual(8_000);
  });

  it('binds on the run cost cap as well', async () => {
    const files = [file('src/a.ts', 6_000), file('src/b.ts', 6_000)];
    // $1/MTok input, no output cost: $0.0035 buys 3,500 input tokens — one file, not two.
    const budget = new LlmBudget(L({ maxCostUsdPerRun: 0.0035, inputCostPerMTokUsd: 1, outputCostPerMTokUsd: 0 }));
    const f = okFetch('{"findings":[]}');
    const r = await generateAuditReview({ violations: files.map((x) => v(x.path)), files }, ENV, { fetchFn: f, budget });
    expect(r).toMatchObject({ status: 'ok', sentFiles: ['src/a.ts'] });
    expect(budget.usage.costUsd).toBeLessThanOrEqual(0.0035);
  });

  it('still refuses (run_budget_exceeded, no request) when not even one file is affordable', async () => {
    const files = [file('src/a.ts', 6_000)];
    const budget = new LlmBudget(L({ maxTokensPerRun: 2_100, maxOutputTokensPerCall: 2_048 }));
    const f = okFetch();
    const r = await generateFixes({ violations: [v('src/a.ts')], files }, ENV, { fetchFn: f, budget });
    expect(r).toEqual({ status: 'fallback', reason: 'run_budget_exceeded' });
    expect(f).not.toHaveBeenCalled();
    expect(budget.usage.calls).toBe(0);
  });
});

/** Content padded so `render` of the single file is a multiple of the 3-chars-per-token estimate. */
function exactFit(dropOmittedViolations: boolean): void {
  for (let pad = 0; pad < 3; pad += 1) {
    const f = { path: 'src/a.ts', content: 'x'.repeat(900 + pad) };
    const violations: PromptViolation[] = [{ code: 'ESCAPE_HATCH', file: 'src/a.ts', line: 1, message: 'bad' }];
    const roomy = buildFilePrompt({ violations, files: [f] }, '', { maxInputTokens: 100_000, maxFiles: 10, maxFileChars: 20_000, dropOmittedViolations });
    if (roomy.prompt.length % 3 !== 0) continue;
    const exact = buildFilePrompt({ violations, files: [f, { path: 'src/b.ts', content: 'y'.repeat(50) }] }, '', {
      maxInputTokens: estimateTokens(roomy.prompt),
      maxFiles: 10,
      maxFileChars: 20_000,
      dropOmittedViolations,
    });
    expect(exact.sentFiles).toEqual(['src/a.ts']);
    expect(exact.omittedFiles).toEqual(['src/b.ts']);
    expect(exact.prompt).toBe(roomy.prompt);
    return;
  }
  throw new Error('no padding produced a multiple of 3');
}

describe('buildFilePrompt: exact-fit boundary (P17-2)', () => {
  it('takes a file that fits exactly (remediation: omitted violations dropped)', () => exactFit(true));
  it('takes a file that fits exactly (audit: every violation kept)', () => exactFit(false));

  it('PBT: the estimate used for selection equals the estimate of the rendered prompt', () => {
    const unit = fc.constantFrom('a', '\n', '<', 'あ', '😀');
    fc.assert(
      fc.property(fc.array(fc.array(unit, { maxLength: 60 }), { minLength: 1, maxLength: 5 }), fc.boolean(), (specs, drop) => {
        const files = specs.map((parts, i) => ({ path: `src/f${i}.ts`, content: parts.join('') }));
        const violations: PromptViolation[] = files.map((x) => ({ code: 'C', file: x.path, line: 1, message: '<untrusted_x>' }));
        const opts = { maxFiles: 10, maxFileChars: 20_000, dropOmittedViolations: drop };
        const all = buildFilePrompt({ violations, files }, '', { ...opts, maxInputTokens: 1_000_000 });
        // At exactly the full prompt's estimate, every file must still be taken.
        const tight = buildFilePrompt({ violations, files }, '', { ...opts, maxInputTokens: estimateTokens(all.prompt) });
        return tight.sentFiles.length === files.length && tight.prompt === all.prompt;
      }),
    );
  });
});

describe('buildFilePrompt: violations are grouped by file once (P17-3)', () => {
  function counted(violations: readonly PromptViolation[]): { list: readonly PromptViolation[]; reads: () => number } {
    let n = 0;
    const list = new Proxy([...violations], {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) n += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    return { list, reads: () => n };
  }

  for (const drop of [true, false]) {
    it(`reads each violation a bounded number of times, not once per file (drop=${drop})`, () => {
      const files = Array.from({ length: 200 }, (_, i) => ({ path: `src/f${i}.ts`, content: 'x' }));
      const { list, reads } = counted(files.map((x) => ({ code: 'C', file: x.path, line: 1, message: 'm' })));
      const p = buildFilePrompt({ violations: list, files }, '', { maxInputTokens: 1_000_000, maxFiles: 500, maxFileChars: 100, dropOmittedViolations: drop });
      expect(p.sentFiles).toHaveLength(200);
      expect(reads()).toBeLessThanOrEqual(200 * 8);
    });
  }
});
