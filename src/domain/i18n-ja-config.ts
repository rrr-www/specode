/**
 * Japanese catalog for specode.yaml validation: the messages and Fix hints
 * of config.ts and the schema-validation messages they wrap.
 * Pure module.
 */

import type { Template } from './i18n.js';

const tpl = (re: RegExp, ja: (m: readonly string[]) => string): Template => ({ re, ja });
const g = (m: readonly string[], i: number): string => m[i] ?? '';

export const JA_CONFIG_EXACT: readonly (readonly [string, string])[] = [
  ['specode.yaml is not valid YAML', 'specode.yaml が YAML として正しくありません'],
  ['Fix the YAML syntax error, then re-run `specode check`.', 'YAML の書き方の誤りを直してから、`specode check` を実行し直してください。'],
  ['specode.yaml failed schema validation', 'specode.yaml の内容が設定の形式に合っていません'],
  ['specPaths must list at least one glob', 'specPaths には glob を1つ以上書く必要があります'],
  [
    'Provide at least one glob, e.g. `specPaths: ["tests/**/*.spec.ts"]` — or enable a preset that supplies one.',
    'glob を1つ以上書いてください（例: `specPaths: ["tests/**/*.spec.ts"]`）。または、glob を含むプリセットを使ってください。',
  ],
  ['Set `version: 1` — the only supported schema version.', '`version: 1` にしてください。対応している設定の形式はこれだけです。'],
  ['Use `mode: observe` or `mode: enforce`.', '`mode: observe` か `mode: enforce` のどちらかにしてください。'],
  [
    'Use `language: en` or `language: ja` (the output language; programming languages go in `escapeHatches.languages`).',
    '`language: en` か `language: ja` のどちらかにしてください（表示する言語の設定です。検査するプログラミング言語は `escapeHatches.languages` に書きます）。',
  ],
  ['Provide at least one glob, e.g. `specPaths: ["tests/**/*.spec.ts"]`.', 'glob を1つ以上書いてください（例: `specPaths: ["tests/**/*.spec.ts"]`）。'],
  ['Provide glob arrays under `riskTiers: { tier2: [], tier1: [], tier0: [] }`.', '`riskTiers: { tier2: [], tier1: [], tier0: [] }` の形で、glob の配列を書いてください。'],
  [
    'Use `boundaries: [{ name, from: [...globs], forbidImports: [...pkgs-or-globs], adr? }]`.',
    '`boundaries: [{ name, from: [...globs], forbidImports: [...パッケージ名か glob], adr? }]` の形で書いてください。',
  ],
  [
    'Use `escapeHatches: { languages: auto, rules: [type_bypass, lint_bypass, test_skip] }`.',
    '`escapeHatches: { languages: auto, rules: [type_bypass, lint_bypass, test_skip] }` の形で書いてください。',
  ],
  [
    'Use `slop: { languages: auto, rules: [debug_leftover, commented_out_code, swallowed_error, duplicate_added_block] }`.',
    '`slop: { languages: auto, rules: [debug_leftover, commented_out_code, swallowed_error, duplicate_added_block] }` の形で書いてください。',
  ],
  [
    'Set `remediation.maxAttempts` to 1, 2, or 3 — the charter caps the auto-remediation loop at 3.',
    '`remediation.maxAttempts` は 1、2、3 のどれかにしてください。自動修復は最大3回までと決められています。',
  ],
  [
    'Use `remediation: { maxAttempts: 3, maxEditsPerRun: 20 }` (maxAttempts ≤ 3).',
    '`remediation: { maxAttempts: 3, maxEditsPerRun: 20 }` の形で書いてください（maxAttempts は3以下）。',
  ],
  [
    'Use `llm: { maxInputTokensPerCall, maxOutputTokensPerCall, maxCallsPerRun, maxTokensPerRun, maxCostUsdPerRun, inputCostPerMTokUsd, outputCostPerMTokUsd, maxFilesPerCall }` with non-negative numbers (all optional).',
    '`llm: { maxInputTokensPerCall, maxOutputTokensPerCall, maxCallsPerRun, maxTokensPerRun, maxCostUsdPerRun, inputCostPerMTokUsd, outputCostPerMTokUsd, maxFilesPerCall }` の形で、0以上の数を書いてください（すべて省略できます）。',
  ],
  ['Use `specSeparation: tier2` (flag spec + tier2 code changed together) or `specSeparation: off`.', '`specSeparation: tier2`（仕様と tier2 のコードを同時に変えたら違反にする）か `specSeparation: off` を指定してください。'],
  ['Use `mutation.judge: suite` (testCommand) or `mutation.judge: spec` (specCommand, locked spec tests only).', '`mutation.judge: suite`（testCommand で判定）か `mutation.judge: spec`（specCommand で判定。ロック済みの仕様テストだけ）を指定してください。'],
  [
    'Set `mutation.specCommand` to a command that runs only the locked spec tests, e.g. ["npx", "vitest", "run", "tests/specs"].',
    '`mutation.specCommand` には、ロック済みの仕様テストだけを実行するコマンドを指定してください（例: ["npx", "vitest", "run", "tests/specs"]）。',
  ],
  ['Use `decisionCard: { llm: true, maxFilesForLlm: 20 }`.', '`decisionCard: { llm: true, maxFilesForLlm: 20 }` の形で書いてください。'],
  ['Fix the value so it matches the specode.yaml schema (see README).', 'specode.yaml の形式に合うように値を直してください（README を参照）。'],
  ['Required', '必須の項目です'],
];

const TYPE_JA: Readonly<Record<string, string>> = {
  array: '配列',
  string: '文字列',
  number: '数',
  integer: '整数',
  float: '小数',
  boolean: '真偽値（true / false）',
  object: 'オブジェクト',
  null: 'null',
  undefined: '値なし',
};
const typeJa = (t: string): string => TYPE_JA[t] ?? t;

export const JA_CONFIG_TEMPLATES: readonly Template[] = [
  tpl(
    /^Remove the unknown keys? (.+?)(?: from `(.+)`)? — specode only accepts documented keys\.$/s,
    (m) => `知らない項目 ${g(m, 1)}${m[2] !== '' ? `（\`${g(m, 2)}\` の中）` : ''} を削除してください。specode はドキュメントに載っている項目だけを受け付けます。`,
  ),
  tpl(/^Unrecognized key\(s\) in object: (.+)$/s, (m) => `知らない項目があります: ${g(m, 1)}`),
  tpl(/^Invalid literal value, expected (.+)$/s, (m) => `値が正しくありません。${g(m, 1)} にする必要があります`),
  tpl(/^Invalid enum value\. Expected (.+), received (.+)$/s, (m) => `値が正しくありません。${g(m, 1)} のどれかにする必要がありますが、${g(m, 2)} が指定されています`),
  tpl(/^Number must be greater than or equal to (\S+)$/, (m) => `${g(m, 1)} 以上の数にする必要があります`),
  tpl(/^Number must be greater than (\S+)$/, (m) => `${g(m, 1)} より大きい数にする必要があります`),
  tpl(/^Number must be less than or equal to (\S+)$/, (m) => `${g(m, 1)} 以下の数にする必要があります`),
  tpl(/^Number must be less than (\S+)$/, (m) => `${g(m, 1)} より小さい数にする必要があります`),
  tpl(/^Expected (\w+), received (\w+)$/, (m) => `${typeJa(g(m, 1))}を書く必要がありますが、${typeJa(g(m, 2))}が指定されています`),
];
