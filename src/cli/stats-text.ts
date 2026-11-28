/**
 * Terminal wording of `specode stats` in English and Japanese. `--json` is
 * never localized; only these strings are. Command, flag and file names stay
 * as typed in both languages.
 */

import type { StateStatus } from '../domain/stats-state.js';
import type { Locale } from '../domain/locale.js';

const signed = (n: number): string => (n > 0 ? `+${n}` : String(n));
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export interface StatsStrings {
  heading(commits: number): string;
  noHistory: string;
  counts(c: { relocks: number; emptyReasons: number; decreases: number; unparsable: number; deleted: number; unavailable: number }): string;
  tests(first: number, last: number, net: number): string;
  window(max: number, since: string | null, truncated: boolean): string;
  decreasesHeading: string;
  recentHeading: string;
  files: string;
  tests_: string;
  reason: string;
  emptyReason: string;
  unreadable: { invalid: string; deleted: string; unavailable: string };
  more(n: number): string;
  status: Record<Exclude<StateStatus, 'ok'>, string>;
  section: { remediation: string; learn: string; evidence: string; mutation: string; audit: string };
  stateLine(section: string, file: string, text: string): string;
  attempts(n: number): string;
  halted(reason: string): string;
  incidents(n: number, revert: number, hotfix: number): string;
  proposals(n: number, promote: number, gap: number): string;
  scanned(n: number): string;
  records(n: number, passing: number, failing: number): string;
  mutation(score: string, killed: number, survived: number): string;
  audit(n: number, errors: number, source: string): string;
}

const EN: StatsStrings = {
  heading: (n) => `specode stats — spec lock history (.specode.lock.json, ${plural(n, 'commit', 'commits')}, newest first)`,
  noHistory: 'no commit changed .specode.lock.json yet — run `specode lock --reason "<why>"` and commit the lock',
  counts: (c) =>
    `relocks ${c.relocks} · empty reason ${c.emptyReasons} · test total decreased ${c.decreases} · unparsable ${c.unparsable} · deleted ${c.deleted} · not fetched ${c.unavailable}`,
  tests: (f, l, n) => `live tests ${f} → ${l} (net ${signed(n)})`,
  window: (max, since, truncated) =>
    `window: --max ${max}${since !== null ? `, --since "${since}"` : ''}${truncated ? ' (limit reached: older history not shown)' : ''}`,
  decreasesHeading: '⚠ test total decreased — review these relocks:',
  recentHeading: 'recent lock changes:',
  files: 'files',
  tests_: 'tests',
  reason: 'reason',
  emptyReason: '(empty)',
  unreadable: { invalid: 'lock does not parse (counted as unparsable)', deleted: 'lock deleted', unavailable: 'blob not fetched locally (partial clone)' },
  more: (n) => `… and ${n} more (--json lists the full history)`,
  status: { none: 'none', invalid: 'invalid file (ignored)', unsafe: 'not read (unsafe file, see warning)' },
  section: { remediation: 'remediation', learn: 'learn', evidence: 'evidence', mutation: 'mutation', audit: 'audit' },
  stateLine: (s, f, t) => `${s} (${f}): ${t}`,
  attempts: (n) => plural(n, 'attempt', 'attempts'),
  halted: (r) => `halted: ${r}`,
  incidents: (n, r, h) => `${plural(n, 'incident', 'incidents')} (revert ${r}, hotfix ${h})`,
  proposals: (n, p, g) => `${plural(n, 'proposal', 'proposals')} (promote_tier2 ${p}, spec_gap ${g})`,
  scanned: (n) => `${plural(n, 'commit', 'commits')} scanned`,
  records: (n, p, f) => `${plural(n, 'record', 'records')} (${p} passing, ${f} failing)`,
  mutation: (s, k, v) => `score ${s} (${k} killed, ${v} survived)`,
  audit: (n, e, s) => `${plural(n, 'finding', 'findings')} (${e} error, source ${s})`,
};

const JA: StatsStrings = {
  heading: (n) => `specode stats — 仕様ロックの履歴（.specode.lock.json、${n} 件のコミット、新しい順）`,
  noHistory: '.specode.lock.json を変更したコミットはまだありません。`specode lock --reason "<理由>"` を実行してロックをコミットしてください',
  counts: (c) =>
    `ロック更新 ${c.relocks} 回 · 理由なし ${c.emptyReasons} 回 · テスト数の減少 ${c.decreases} 回 · 読めない版 ${c.unparsable} · 削除 ${c.deleted} · 未取得 ${c.unavailable}`,
  tests: (f, l, n) => `テスト数 ${f} → ${l}（増減 ${signed(n)}）`,
  window: (max, since, truncated) =>
    `対象: --max ${max}${since !== null ? `、--since "${since}"` : ''}${truncated ? '（上限に達したため、それより古い履歴は表示していません）' : ''}`,
  decreasesHeading: '⚠ テスト数が減ったロック更新（レビューしてください）:',
  recentHeading: '最近のロックの変更:',
  files: 'ファイル',
  tests_: 'テスト',
  reason: '理由',
  emptyReason: '（なし）',
  unreadable: { invalid: 'ロックを読み取れません（読めない版として数えます）', deleted: 'ロックが削除されました', unavailable: 'blob をローカルに取得していません（部分クローン）' },
  more: (n) => `… ほか ${n} 件（全履歴は --json で確認できます）`,
  status: { none: 'なし', invalid: '不正なファイル（無視しました）', unsafe: '読み込んでいません（安全でないファイル。警告を参照）' },
  section: { remediation: '自動修復', learn: '再発防止', evidence: '実行証跡', mutation: 'ミューテーションテスト', audit: '監査' },
  stateLine: (s, f, t) => `${s}（${f}）: ${t}`,
  attempts: (n) => `試行 ${n} 回`,
  halted: (r) => `停止: ${r}`,
  incidents: (n, r, h) => `インシデント ${n} 件（revert ${r}、hotfix ${h}）`,
  proposals: (n, p, g) => `提案 ${n} 件（promote_tier2 ${p}、spec_gap ${g}）`,
  scanned: (n) => `${n} 件のコミットを調査`,
  records: (n, p, f) => `記録 ${n} 件（成功 ${p}、失敗 ${f}）`,
  mutation: (s, k, v) => `スコア ${s}（killed ${k}、survived ${v}）`,
  audit: (n, e, s) => `指摘 ${n} 件（error ${e}、情報源 ${s}）`,
};

export function statsStrings(locale: Locale): StatsStrings {
  return locale === 'ja' ? JA : EN;
}
