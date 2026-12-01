/**
 * specode.yaml Zod schema and the config types inferred from it.
 * Pure module.
 */

import { z } from 'zod/v3';
import { DEFAULT_LLM_LIMITS } from './llm-budget.js';
import { FORGES } from './forge.js';

export const escapeHatchRuleSchema = z.enum(['type_bypass', 'lint_bypass', 'test_skip']);
export type EscapeHatchRule = z.infer<typeof escapeHatchRuleSchema>;

export const slopRuleSchema = z.enum([
  'debug_leftover',
  'commented_out_code',
  'swallowed_error',
  'duplicate_added_block',
]);
export type SlopRule = z.infer<typeof slopRuleSchema>;

export const languageSchema = z.enum(['typescript', 'python']);
export type ConfigLanguage = z.infer<typeof languageSchema>;

export const riskTiersSchema = z
  .object({
    tier2: z.array(z.string().min(1)).default([]),
    tier1: z.array(z.string().min(1)).default([]),
    tier0: z.array(z.string().min(1)).default([]),
  })
  .strict();

export const boundaryRuleSchema = z
  .object({
    name: z.string().min(1),
    from: z.array(z.string().min(1)).min(1),
    forbidImports: z.array(z.string().min(1)).min(1),
    adr: z.string().min(1).optional(),
  })
  .strict();
export type BoundaryRule = z.infer<typeof boundaryRuleSchema>;

export const llmLimitsSchema = z
  .object({
    /** Estimated input tokens (see `estimateTokens`) per provider call. */
    maxInputTokensPerCall: z.number().int().positive().max(1_000_000).default(DEFAULT_LLM_LIMITS.maxInputTokensPerCall),
    /** Output tokens requested per call (`max_tokens`). */
    maxOutputTokensPerCall: z.number().int().positive().max(64_000).default(DEFAULT_LLM_LIMITS.maxOutputTokensPerCall),
    /** Provider calls per CLI invocation. */
    maxCallsPerRun: z.number().int().positive().max(20).default(DEFAULT_LLM_LIMITS.maxCallsPerRun),
    /** Estimated input + reserved output tokens per CLI invocation. */
    maxTokensPerRun: z.number().int().positive().max(5_000_000).default(DEFAULT_LLM_LIMITS.maxTokensPerRun),
    /** Estimated USD per CLI invocation; 0 disables LLM calls. */
    maxCostUsdPerRun: z.number().min(0).max(100).default(DEFAULT_LLM_LIMITS.maxCostUsdPerRun),
    /** Price assumptions (USD per million tokens) for the cost estimate. */
    inputCostPerMTokUsd: z.number().min(0).max(1_000).default(DEFAULT_LLM_LIMITS.inputCostPerMTokUsd),
    outputCostPerMTokUsd: z.number().min(0).max(1_000).default(DEFAULT_LLM_LIMITS.outputCostPerMTokUsd),
    /** Files whose content is sent in one audit/remediation call. */
    maxFilesPerCall: z.number().int().positive().max(200).default(DEFAULT_LLM_LIMITS.maxFilesPerCall),
  })
  .strict();

export const configSchema = z
  .object({
  version: z.literal(1),
  mode: z.enum(['observe', 'enforce']).default('observe'),
  // Output language of the terminal and the Decision Card (optional,
  // Additive-Only). Absent: SPECODE_LANG or the OS locale decides.
  language: z.enum(['en', 'ja']).optional(),
  presets: z.array(z.string().min(1)).max(16).default([]),
  specPaths: z.array(z.string().min(1)).default([]),
  // Optional (Additive-Only): `tier2` flags a change that edits a spec and
  // tier2 implementation together (SPEC_IMPL_COUPLED). Absent = off.
  specSeparation: z.enum(['off', 'tier2']).optional(),
  riskTiers: riskTiersSchema.default({ tier2: [], tier1: [], tier0: [] }),
  boundaries: z.array(boundaryRuleSchema).default([]),
  mutation: z
    .object({
      maxMutantsPerPr: z.number().int().positive().max(200).default(20),
      minScore: z.number().min(0).max(1).default(0.8),
      timeoutSec: z.number().positive().default(15),
      budgetSec: z.number().positive().default(90),
      testCommand: z.array(z.string().min(1)).default([]),
      // Optional (Additive-Only). `judge: spec` scores mutants with
      // `specCommand` — the locked spec tests only — instead of testCommand.
      judge: z.enum(['suite', 'spec']).optional(),
      specCommand: z.array(z.string().min(1)).min(1).optional(),
    })
    .strict()
    .default({ maxMutantsPerPr: 20, minScore: 0.8, timeoutSec: 15, budgetSec: 90, testCommand: [] }),
  evidence: z
    .object({
      required: z.array(z.string().min(1).max(64)).max(32).default([]),
      // Optional expected argv per kind (e.g. { tests: ["npm", "test"] });
      // a recorded command that differs is refused / flagged by the gate.
      commands: z.record(z.string().min(1).max(64), z.array(z.string().min(1)).min(1).max(64)).optional(),
      // Conditional requirements (Additive-Only): a rule fires when the diff
      // touches one of its `files` globs, making `kinds` required too.
      requiredWhen: z
        .array(
          z
            .object({
              files: z.array(z.string().min(1).max(200)).min(1).max(64),
              kinds: z.array(z.string().min(1).max(64)).min(1).max(32),
            })
            .strict(),
        )
        .max(32)
        .default([]),
    })
    .strict()
    .default({ required: [] }),
  remediation: z
    .object({
      // Charter cap: the auto-remediation loop runs at most 3 times. Values
      // above 3 (accepted by v0.3 up to 5) are rejected with a Fix hint.
      maxAttempts: z.number().int().min(1).max(3).default(3),
      maxEditsPerRun: z.number().int().min(1).max(100).default(20),
      // Opt-in Silence Until Ready: `specode ci` withholds a failing card
      // until the circuit breaker trips, even before the loop has recorded
      // an attempt. Off by default (Additive-Only).
      auto: z.boolean().default(false),
    })
    .strict()
    .default({ maxAttempts: 3, maxEditsPerRun: 20, auto: false }),
  factory: z
    .object({
      tier0AutoMerge: z.boolean().default(false),
      botLogins: z
        .array(z.string().min(1))
        .max(32)
        .default(['github-actions[bot]', 'specode[bot]']),
    })
    .strict()
    .default({ tier0AutoMerge: false, botLogins: ['github-actions[bot]', 'specode[bot]'] }),
  // Which code forge `specode ci` publishes to (Additive-Only, default
  // `github`). `none` runs the same pipeline but posts nothing — the
  // Decision Card goes to stdout so any CI can gate on the exit code.
  forge: z.enum(FORGES).default('github'),
  // `specode ci` extras. Opt-in (Additive-Only): `commitStatus` posts the
  // `specode/verify` commit status on the PR head; the workflow then needs
  // `statuses: write`.
  ci: z
    .object({ commitStatus: z.boolean().default(false) })
    .strict()
    .default({ commitStatus: false }),
  escapeHatches: z
    .object({
      languages: z
        .union([z.literal('auto'), z.array(languageSchema).min(1)])
        .default('auto'),
      rules: z
        .array(escapeHatchRuleSchema)
        .min(1)
        .default(['type_bypass', 'lint_bypass', 'test_skip']),
    })
    .strict()
    .default({ languages: 'auto', rules: ['type_bypass', 'lint_bypass', 'test_skip'] }),
  // Optional (Additive-Only): deterministic slop rules over added lines.
  // Opt-in — absent or `rules: []` disables the SLOP violation family.
  slop: z
    .object({
      languages: z
        .union([z.literal('auto'), z.array(languageSchema).min(1)])
        .default('auto'),
      rules: z.array(slopRuleSchema).max(8).default([]),
    })
    .strict()
    .default({ languages: 'auto', rules: [] }),
  decisionCard: z
    .object({
      llm: z.boolean().default(true),
      maxFilesForLlm: z.number().int().positive().max(200).default(20),
    })
    .strict()
    .default({ llm: true, maxFilesForLlm: 20 }),
  // LLM token/cost caps per CLI run (card, audit, remediate). Optional and
  // defaulted (Additive-Only). A call that would exceed a cap is never sent;
  // the command falls back to deterministic output instead.
  llm: llmLimitsSchema.default({ ...DEFAULT_LLM_LIMITS }),
  // Optional (Additive-Only): markdown files whose machine-checkable
  // references (links, anchors, `specode` commands, yaml config keys,
  // specode:ref markers) are verified by `specode check`. Absent = off.
  docLinks: z
    .object({ paths: z.array(z.string().min(1)).min(1).max(64) })
    .strict()
    .optional(),
})
  .strict();

export type RiskTiers = z.infer<typeof riskTiersSchema>;
export type SpecodeConfig = z.infer<typeof configSchema>;

/** Top-level specode.yaml keys — the known-key set of the doc-link check. */
export const CONFIG_TOP_KEYS: ReadonlySet<string> = new Set(Object.keys(configSchema.shape));
