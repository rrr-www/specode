/**
 * specode.yaml schema, parsing, and normalization.
 * Pure module: validates raw YAML text → typed config or structured error.
 */

import type { z } from 'zod/v3';
import { parseDocument } from 'yaml';
import { at, err, ok, toPosixPath } from './types.js';
import { noun } from './plural.js';
import type { PosixPath, Result } from './types.js';
import { configSchema } from './config-schema.js';
import type { SpecodeConfig } from './config-schema.js';

export {
  boundaryRuleSchema,
  configSchema,
  escapeHatchRuleSchema,
  languageSchema,
  llmLimitsSchema,
  riskTiersSchema,
  slopRuleSchema,
} from './config-schema.js';
export type { BoundaryRule, SpecodeConfig, ConfigLanguage, EscapeHatchRule, RiskTiers, SlopRule } from './config-schema.js';

export interface ConfigIssue {
  readonly path: string;
  readonly message: string;
  readonly fix: string;
}

export interface ConfigError {
  readonly code: 'CONFIG_ERROR';
  readonly message: string;
  readonly issues: readonly ConfigIssue[];
}

function fixHintFor(issue: z.ZodIssue): string {
  const path = issue.path.join('.');
  if (issue.code === 'unrecognized_keys') {
    const where = path === '' ? '' : ` from \`${path}\``;
    return `Remove the unknown ${noun(issue.keys.length, 'key')} ${issue.keys.map((k) => `"${k}"`).join(', ')}${where} — specode only accepts documented keys.`;
  }
  if (path === 'version') return 'Set `version: 1` — the only supported schema version.';
  if (path === 'mode') return 'Use `mode: observe` or `mode: enforce`.';
  if (path === 'language') return 'Use `language: en` or `language: ja` (the output language; programming languages go in `escapeHatches.languages`).';
  if (path === 'specPaths') return 'Provide at least one glob, e.g. `specPaths: ["tests/**/*.spec.ts"]`.';
  if (path === 'specSeparation') return 'Use `specSeparation: tier2` (flag spec + tier2 code changed together) or `specSeparation: off`.';
  if (path === 'mutation.judge') return 'Use `mutation.judge: suite` (testCommand) or `mutation.judge: spec` (specCommand, locked spec tests only).';
  if (path === 'mutation.specCommand') return 'Set `mutation.specCommand` to a command that runs only the locked spec tests, e.g. ["npx", "vitest", "run", "tests/specs"].';
  if (path.startsWith('riskTiers')) return 'Provide glob arrays under `riskTiers: { tier2: [], tier1: [], tier0: [] }`.';
  if (path.startsWith('boundaries')) return 'Use `boundaries: [{ name, from: [...globs], forbidImports: [...pkgs-or-globs], adr? }]`.';
  if (path.startsWith('escapeHatches')) return 'Use `escapeHatches: { languages: auto, rules: [type_bypass, lint_bypass, test_skip] }`.';
  if (path.startsWith('slop')) return 'Use `slop: { languages: auto, rules: [debug_leftover, commented_out_code, swallowed_error, duplicate_added_block] }`.';
  if (path === 'remediation.maxAttempts') return 'Set `remediation.maxAttempts` to 1, 2, or 3 — the charter caps the auto-remediation loop at 3.';
  if (path.startsWith('remediation')) return 'Use `remediation: { maxAttempts: 3, maxEditsPerRun: 20 }` (maxAttempts ≤ 3).';
  if (path.startsWith('llm')) return 'Use `llm: { maxInputTokensPerCall, maxOutputTokensPerCall, maxCallsPerRun, maxTokensPerRun, maxCostUsdPerRun, inputCostPerMTokUsd, outputCostPerMTokUsd, maxFilesPerCall }` with non-negative numbers (all optional).';
  if (path.startsWith('decisionCard')) return 'Use `decisionCard: { llm: true, maxFilesForLlm: 20 }`.';
  return 'Fix the value so it matches the specode.yaml schema (see README).';
}

function formatIssue(issue: z.ZodIssue): ConfigIssue {
  const path = issue.path.join('.') || '(root)';
  return { path, message: issue.message, fix: fixHintFor(issue) };
}

/** YAML text → plain object (no schema validation). */
export function parseYamlObject(rawYaml: string): Result<unknown, ConfigError> {
  try {
    const doc = parseDocument(rawYaml, { uniqueKeys: true, strict: true, logLevel: 'silent' });
    const syntaxErrors = [...doc.errors, ...doc.warnings];
    if (syntaxErrors.length > 0) {
      const first = at(syntaxErrors, 0);
      return err({
        code: 'CONFIG_ERROR',
        message: 'specode.yaml is not valid YAML',
        issues: [
          {
            path: '(root)',
            message: at(first.message.split('\n'), 0),
            fix: 'Fix the YAML syntax error, then re-run `specode check`.',
          },
        ],
      });
    }
    return ok(doc.toJS());
  } catch (e) {
    return err({
      code: 'CONFIG_ERROR',
      message: 'specode.yaml is not valid YAML',
      issues: [
        {
          path: '(root)',
          message: String(e),
          fix: 'Fix the YAML syntax error, then re-run `specode check`.',
        },
      ],
    });
  }
}

/** Validate + normalize an already-parsed config object. */
export function validateConfigObject(raw: unknown): Result<SpecodeConfig, ConfigError> {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    return err({
      code: 'CONFIG_ERROR',
      message: 'specode.yaml failed schema validation',
      issues: parsed.error.issues.map(formatIssue),
    });
  }
  if (parsed.data.specPaths.length === 0) {
    return err({
      code: 'CONFIG_ERROR',
      message: 'specode.yaml failed schema validation',
      issues: [
        {
          path: 'specPaths',
          message: 'specPaths must list at least one glob',
          fix: 'Provide at least one glob, e.g. `specPaths: ["tests/**/*.spec.ts"]` — or enable a preset that supplies one.',
        },
      ],
    });
  }
  const cfg = parsed.data;
  const normalized: SpecodeConfig = {
    ...cfg,
    specPaths: cfg.specPaths.map((p) => toPosixPath(p) as string),
    riskTiers: {
      tier2: cfg.riskTiers.tier2.map((p) => toPosixPath(p) as string),
      tier1: cfg.riskTiers.tier1.map((p) => toPosixPath(p) as string),
      tier0: cfg.riskTiers.tier0.map((p) => toPosixPath(p) as string),
    },
    boundaries: cfg.boundaries.map((b) => ({
      ...b,
      from: b.from.map((p) => toPosixPath(p) as string),
      forbidImports: b.forbidImports.map((p) => toPosixPath(p) as string),
    })),
    ...(cfg.docLinks === undefined
      ? {}
      : { docLinks: { paths: cfg.docLinks.paths.map((p) => toPosixPath(p) as string) } }),
  };
  return ok(normalized);
}

/** Parse + validate + normalize specode.yaml content (no preset expansion). */
export function parseConfig(rawYaml: string): Result<SpecodeConfig, ConfigError> {
  const obj = parseYamlObject(rawYaml);
  if (!obj.ok) return obj;
  return validateConfigObject(obj.value);
}

/** Return the specPath globs as PosixPaths. */
export function specGlobs(config: SpecodeConfig): readonly PosixPath[] {
  return config.specPaths.map((p) => toPosixPath(p));
}
