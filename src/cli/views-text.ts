/**
 * Fixed wording of the core commands' text output, per output language.
 * The English entries are the historical output, byte for byte.
 */

import type { Locale } from '../domain/locale.js';

export interface CoreText {
  readonly initDone: (mode: string) => string;
  readonly skipped: string;
  readonly next: string;
  readonly nextLocked: (check: string, lock: string) => string;
  readonly nextUnlocked: (check: string, lock: string) => string;
  readonly lockWritten: (path: string, files: number, tests: number, delta: string) => string;
  readonly lockDelta: (added: number, removed: number, changed: number) => string;
  readonly lockEmpty: string;
  readonly checkPassed: (tier: string, files: number, ms: number) => string;
  readonly observeSuffix: string;
  readonly checkFailed: (n: number, tier: string, ms: number) => string;
  readonly observeNonBlocking: string;
  readonly observeGovernance: string;
  readonly cardWritten: (path: string, verdict: string) => string;
  readonly ciSummary: (r: CiSummary) => string;
  readonly weakeningNotice: (n: number) => string;
  readonly weakeningMore: (n: number) => string;
  readonly uncommittedNote: (n: number) => string;
  readonly stateNote: string;
}

export interface CiSummary {
  readonly verdict: string;
  readonly state: string;
  readonly comment: string;
  readonly allowSpecChange: boolean;
  readonly baseRef: string | null;
  readonly certifiedSha: string | null;
  readonly warnings: number;
}

const EN: CoreText = {
  initDone: (mode) => `initialized specode (${mode} mode)`,
  skipped: 'skipped existing',
  next: 'Next',
  nextLocked: (check, lock) => `run ${check} (specs are already locked — re-run ${lock} after adding spec files)`,
  nextUnlocked: (check, lock) => `run ${lock} then ${check}`,
  lockWritten: (path, files, tests, delta) => `${path} written — ${files} spec file(s), ${tests} test(s)${delta}`,
  lockDelta: (a, r, c) => ` (+${a} / -${r} / ~${c})`,
  lockEmpty: '  No spec files matched — check that specPaths in specode.yaml matches your spec/test files.\n',
  checkPassed: (tier, files, ms) => `specode check passed — tier ${tier}, ${files} file(s), ${ms}ms`,
  observeSuffix: ' (mode=observe)',
  checkFailed: (n, tier, ms) => `specode check — ${n} violation(s) [tier ${tier}, ${ms}ms]`,
  observeNonBlocking: 'mode=observe → violations reported but not blocking (exit 0)',
  observeGovernance: 'mode=observe → governance violations block regardless of mode (exit 1)',
  cardWritten: (path, verdict) => `decision card → ${path} (${verdict})`,
  ciSummary: (r) =>
    `specode ci — verdict ${r.verdict}, state: ${r.state}, comment: ${r.comment}, spec-change allowed: ${r.allowSpecChange}, ` +
    `base: ${r.baseRef ?? '(working tree vs HEAD)'}, certified: ${r.certifiedSha ?? '(HEAD)'}` +
    (r.warnings > 0 ? `, ${r.warnings} warning(s)` : ''),
  weakeningNotice: (n) => `spec weakening (advisory, not a violation) — ${n} signal(s) in the changed spec files:`,
  weakeningMore: (n) => `… and ${n} more (see \`specode check --json\`)`,
  uncommittedNote: (n) => `note: --base compares commits only — ${n} uncommitted file(s) not checked (run \`specode check\` to include them)`,
  stateNote: 'Tip: deep-path commands write .specode/*.json — commit them so the CI Decision Card can show their results.',
};

const JA_MODE: Readonly<Record<string, string>> = { greenfield: '新規プロジェクト', brownfield: '既存プロジェクト' };

const JA: CoreText = {
  initDone: (mode) => `specode を導入しました（${JA_MODE[mode] ?? mode}向け）`,
  skipped: 'すでにあるため作らなかったファイル',
  next: '次の手順',
  nextLocked: (check, lock) => `${check} を実行してください（仕様ファイルはロック済みです。仕様ファイルを追加したら ${lock} を実行し直してください）`,
  nextUnlocked: (check, lock) => `${lock} を実行してから、${check} を実行してください`,
  lockWritten: (path, files, tests, delta) => `${path} を書き込みました（仕様ファイル ${files} 件、テスト ${tests} 件${delta}）`,
  lockDelta: (a, r, c) => `。追加 ${a}・削除 ${r}・変更 ${c}`,
  lockEmpty: '  仕様ファイルが1つも見つかりません。specode.yaml の specPaths が仕様・テストのファイルに一致しているか確認してください。\n',
  checkPassed: (tier, files, ms) => `specode check 合格（${tier}、${files} ファイル、${ms}ms）`,
  observeSuffix: '（mode=observe）',
  checkFailed: (n, tier, ms) => `specode check — ${n} 件の違反（${tier}、${ms}ms）`,
  observeNonBlocking: 'mode=observe → 違反を報告しましたが、止めません（終了コード 0）',
  observeGovernance: 'mode=observe → ガバナンスの違反は、モードにかかわらず止めます（終了コード 1）',
  cardWritten: (path, verdict) => `Decision Card を書き出しました → ${path}（${verdict}）`,
  ciSummary: (r) =>
    `specode ci — 判定 ${r.verdict}、状態 ${r.state}、コメント ${r.comment}、仕様変更の承認 ${r.allowSpecChange ? 'あり' : 'なし'}、` +
    `基準 ${r.baseRef ?? '（作業ツリーと HEAD）'}、証明したコミット ${r.certifiedSha ?? '（HEAD）'}` +
    (r.warnings > 0 ? `、警告 ${r.warnings} 件` : ''),
  weakeningNotice: (n) => `仕様の弱体化のシグナル（参考情報で、違反ではありません）: 変更された仕様ファイルに ${n} 件あります。`,
  weakeningMore: (n) => `…ほか ${n} 件（\`specode check --json\` で確認できます）`,
  uncommittedNote: (n) => `注: --base はコミットどうしを比べます。コミット前の変更 ${n} 件は検査していません（含めるには \`specode check\` を実行してください）`,
  stateNote: 'ヒント: 重い検証が書き出す .specode/*.json はコミットしてください。CI の Decision Card がその結果を読みます。',
};

export function coreText(locale: Locale | undefined): CoreText {
  return locale === 'ja' ? JA : EN;
}
