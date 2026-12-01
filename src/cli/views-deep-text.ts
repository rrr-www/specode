import type { Locale } from '../domain/locale.js';
import { plural } from '../domain/plural.js';
import type { GapKind } from '../domain/learn.js';
import type { FallbackReason } from '../adapters/llm-transport.js';
import { llmWasNotCalled } from './commands/remediate.js';

export interface DeepText {
  readonly dryRun: (planned: number, missingCommand: 'specCommand' | 'testCommand' | null) => string;
  readonly mutationPassed: (score: string, killed: number, total: number, timeouts: number, reportPath: string | undefined, locked: boolean) => string;
  readonly mutationFailed: (score: string, survived: number, timeouts: number, locked: boolean) => string;
  readonly specGap: string;
  readonly fix: string;
  readonly mutationHint: (original: string, replacement: string, file: string, line: number) => string;
  readonly evidenceRecorded: (kind: string, sha: string, exitCode: number, durationMs: number) => string;
  readonly evidenceRow: (kind: string, sha: string, exitCode: number, recordedAt: string, command: string) => string;
  readonly noEvidence: string;
  readonly audit: (source: string, findings: number, reportPath: string) => string;
  readonly remediateClean: (edits: number) => string;
  readonly remediateStuck: (attempts: number) => string;
  readonly remediateOpen: (attempts: number, edits: number) => string;
  readonly llmFallbackLine: (reason: FallbackReason, detail: string | undefined) => string;
  readonly resolveThreads: (resolved: number, skipped: number, complete: boolean) => string;
  readonly learn: (scanned: number, incidents: number, proposals: number, reportPath: string) => string;
  readonly learnProposalMessage: (kind: GapKind, incidentSha: string, file: string) => string;
  readonly learnProposalFix: (kind: GapKind, file: string, quotedGlob: string | undefined) => string;
  readonly learnIssues: (opened: number, alreadyFiled: number, deferred: number) => string;
  readonly gcClean: string;
  readonly gcFindings: (findings: number) => string;
  readonly gcObserve: string;
  readonly impactScanned: (scanned: number) => string;
  readonly impactNoTargets: string;
  readonly impactRow: (file: string, direct: number, dependents: number) => string;
  readonly impactList: (label: 'direct' | 'dependents', items: string) => string;
  readonly impactMissing: (items: string) => string;
}

const EN: DeepText = {
  dryRun: (planned, missingCommand) =>
    `dry-run — ${plural(planned, 'mutant')} would run${missingCommand === null ? '' : ` (configure mutation.${missingCommand} to execute)`}`,
  mutationPassed: (score, killed, total, timeouts, reportPath, locked) =>
    `mutation score${locked ? ' (locked specs)' : ''} ${score} — ${killed}/${total} killed` +
    (timeouts > 0 ? `, ${timeouts} timeout` : '') +
    (reportPath !== undefined ? ` → ${reportPath}` : ''),
  mutationFailed: (score, survived, timeouts, locked) =>
    `mutation score${locked ? ' (locked specs)' : ''} ${score} below threshold — ${survived} survived, ${timeouts} timeout`,
  specGap: 'Spec gap',
  fix: 'Fix',
  mutationHint: (original, replacement, file, line) => `Add a spec test that distinguishes '${original}' from '${replacement}' at ${file}:${line}.`,
  evidenceRecorded: (kind, sha, exitCode, durationMs) => `evidence '${kind}' @ ${sha} — exit ${exitCode}, ${durationMs}ms`,
  evidenceRow: (kind, sha, exitCode, recordedAt, command) => `  ${kind.padEnd(12)} ${sha}  exit ${exitCode}  ${recordedAt}  ${command}`,
  noEvidence: 'no evidence recorded — run `specode evidence --kind <name> -- <command...>`',
  audit: (source, findings, reportPath) => `audit (${source}) — ${plural(findings, 'finding')} → ${reportPath}`,
  remediateClean: (edits) => `remediate — clean after ${plural(edits, 'edit')}`,
  remediateStuck: (attempts) => `remediate — STUCK (${plural(attempts, 'attempt')}). Human needed.`,
  remediateOpen: (attempts, edits) => `remediate — open (${plural(attempts, 'attempt')}, ${plural(edits, 'edit')} applied)`,
  llmFallbackLine: (reason, detail) => {
    const what = `${reason}${detail !== undefined ? `: ${detail}` : ''}`;
    if (reason === 'output_truncated') {
      // The provider stopped at the output cap: the call was made (and counted), the patch is unusable.
      return `  LLM: no usable patch (${what}). Fix: raise llm.maxOutputTokensPerCall in specode.yaml (needs human review) or fix the violations manually.\n`;
    }
    if (!llmWasNotCalled(reason)) {
      return `  LLM: no usable patch (${what}). Fix: fix the violations manually, or retry once the provider responds.\n`;
    }
    const fix =
      reason === 'missing_api_key'
        ? 'set SPECODE_LLM_API_KEY and re-run `specode remediate`.'
        : reason === 'input_cap_exceeded' || reason === 'run_budget_exceeded'
          ? 'raise the `llm.*` limit in specode.yaml (needs human review) or fix the violations manually.'
          : 'correct the SPECODE_LLM_PROVIDER / SPECODE_LLM_BASE_URL settings and re-run.';
    return `  LLM: not called (${what}) — no attempt consumed. Fix: ${fix}\n`;
  },
  resolveThreads: (resolved, skipped, complete) =>
    `resolved ${plural(resolved, 'outdated bot thread')}, skipped ${skipped}${complete ? '' : ' (scan incomplete: page cap reached, re-run to continue)'}`,
  learn: (scanned, incidents, proposals, reportPath) =>
    `learn — ${plural(scanned, 'commit')} scanned, ${plural(incidents, 'incident')}, ${plural(proposals, 'proposal')} → ${reportPath}`,
  learnProposalMessage: (kind, incidentSha, file) =>
    kind === 'spec_gap'
      ? `Incident ${incidentSha.slice(0, 8)} touched spec-covered ${file} — the spec did not prevent it`
      : `Incident ${incidentSha.slice(0, 8)} touched ${file}, which no tier2 or boundary rule covers`,
  learnProposalFix: (kind, file, quotedGlob) =>
    kind === 'spec_gap'
      ? `Add a regression spec case capturing the reverted behavior in ${file}.`
      : `Add ${quotedGlob ?? ''} to riskTiers.tier2 in specode.yaml.`,
  learnIssues: (opened, alreadyFiled, deferred) => `  issues: ${opened} opened, ${alreadyFiled} already filed, ${deferred} deferred to a later run\n`,
  gcClean: 'gc — no entropy found',
  gcFindings: (findings) => `gc — ${plural(findings, 'finding')}`,
  gcObserve: 'mode=observe → findings reported but not blocking (exit 0)',
  impactScanned: (scanned) => `impact — ${plural(scanned, 'source file')} scanned`,
  impactNoTargets: 'impact — no changed source files to trace',
  impactRow: (file, direct, dependents) => `${file} — ${direct} direct, ${plural(dependents, 'dependent')}`,
  impactList: (label, items) => `${label}: ${items}`,
  impactMissing: (items) => `targets not found among source files: ${items}`,
};

const JA: DeepText = {
  dryRun: (planned, missingCommand) =>
    `ドライラン — ミュータント ${planned} 件を実行する予定です${missingCommand === null ? '' : `（実行するには mutation.${missingCommand} を設定してください）`}`,
  mutationPassed: (score, killed, total, timeouts, reportPath, locked) =>
    `ミューテーションスコア${locked ? '（ロック済み仕様）' : ''} ${score} — ${total} 件中 ${killed} 件を検出` +
    (timeouts > 0 ? `、タイムアウト ${timeouts} 件` : '') +
    (reportPath !== undefined ? ` → ${reportPath}` : ''),
  mutationFailed: (score, survived, timeouts, locked) =>
    `ミューテーションスコア${locked ? '（ロック済み仕様）' : ''} ${score} はしきい値未満 — 生存 ${survived} 件、タイムアウト ${timeouts} 件`,
  specGap: '仕様の隙間',
  fix: '直し方',
  mutationHint: (original, replacement, file, line) => `${file}:${line} で「${original}」と「${replacement}」を区別する仕様テストを追加してください。`,
  evidenceRecorded: (kind, sha, exitCode, durationMs) => `証跡「${kind}」@ ${sha} — 終了コード ${exitCode}、${durationMs}ms`,
  evidenceRow: (kind, sha, exitCode, recordedAt, command) => `  ${kind.padEnd(12)} ${sha}  終了コード ${exitCode}  ${recordedAt}  ${command}`,
  noEvidence: 'まだ証跡がありません — `specode evidence --kind <名前> -- <コマンド...>` を実行してください',
  audit: (source, findings, reportPath) => `監査（${source}）— 指摘 ${findings} 件 → ${reportPath}`,
  remediateClean: (edits) => `自動修復 — 編集 ${edits} 件の適用後、クリーンです`,
  remediateStuck: (attempts) => `自動修復 — 停止（試行 ${attempts} 回）。人による対応が必要です。`,
  remediateOpen: (attempts, edits) => `自動修復 — 未解決（試行 ${attempts} 回、編集 ${edits} 件を適用）`,
  llmFallbackLine: (reason, detail) => {
    const what = `${reason}${detail !== undefined ? `: ${detail}` : ''}`;
    if (reason === 'output_truncated') {
      return `  LLM: 使えるパッチがありません（${what}）。直し方: specode.yaml の llm.maxOutputTokensPerCall を上げる（人のレビューが必要）か、違反を手で直してください。\n`;
    }
    if (!llmWasNotCalled(reason)) {
      return `  LLM: 使えるパッチがありません（${what}）。直し方: 違反を手で直すか、プロバイダーが応答するようになってから再試行してください。\n`;
    }
    const fix =
      reason === 'missing_api_key'
        ? 'SPECODE_LLM_API_KEY を設定して、`specode remediate` を実行し直してください。'
        : reason === 'input_cap_exceeded' || reason === 'run_budget_exceeded'
          ? 'specode.yaml の `llm.*` の上限を上げる（人のレビューが必要）か、違反を手で直してください。'
          : 'SPECODE_LLM_PROVIDER / SPECODE_LLM_BASE_URL の設定を直して、再実行してください。';
    return `  LLM: 呼び出していません（${what}）— 試行回数は消費していません。直し方: ${fix}\n`;
  },
  resolveThreads: (resolved, skipped, complete) =>
    `古くなったボットのスレッド ${resolved} 件を解決し、${skipped} 件を飛ばしました${complete ? '' : '（途中まで: ページ上限に達しました。続きは再実行してください）'}`,
  learn: (scanned, incidents, proposals, reportPath) =>
    `再発防止 — コミット ${scanned} 件を調査し、インシデント ${incidents} 件、提案 ${proposals} 件 → ${reportPath}`,
  learnProposalMessage: (kind, incidentSha, file) =>
    kind === 'spec_gap'
      ? `インシデント ${incidentSha.slice(0, 8)} が仕様で守られている ${file} に触れましたが、仕様はそれを防げませんでした`
      : `インシデント ${incidentSha.slice(0, 8)} が ${file} に触れましたが、tier2 や boundary のルールでは守られていません`,
  learnProposalFix: (kind, file, quotedGlob) =>
    kind === 'spec_gap'
      ? `${file} で元に戻された振る舞いを捉える回帰仕様を追加してください。`
      : `specode.yaml の riskTiers.tier2 に ${quotedGlob ?? ''} を追加してください。`,
  learnIssues: (opened, alreadyFiled, deferred) => `  issue: 新規 ${opened} 件、登録済み ${alreadyFiled} 件、後の実行へ延期 ${deferred} 件\n`,
  gcClean: '掃除 — 蓄積した不要な設定はありません',
  gcFindings: (findings) => `掃除 — 指摘 ${findings} 件`,
  gcObserve: 'mode=observe → 指摘を報告しましたが、止めません（終了コード 0）',
  impactScanned: (scanned) => `影響範囲 — ${scanned} 個のソースファイルを調べました`,
  impactNoTargets: '影響範囲 — 追跡するソースの変更はありません',
  impactRow: (file, direct, dependents) => `${file} — 直接 ${direct} 件、依存 ${dependents} 件`,
  impactList: (label, items) => `${label === 'direct' ? '直接' : '依存'}: ${items}`,
  impactMissing: (items) => `ソースファイルに見つからない対象: ${items}`,
};

export function deepText(locale: Locale | undefined): DeepText {
  return locale === 'ja' ? JA : EN;
}
