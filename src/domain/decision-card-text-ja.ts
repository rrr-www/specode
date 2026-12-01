/**
 * Japanese Decision Card wording. Untrusted text (paths, LLM output) is never
 * part of these strings; callers escape it. Pure module.
 */

import type { CardText, ListKind } from './decision-card-text.js';

const JA_KIND: Readonly<Record<ListKind, string>> = {
  items: '件の項目', risks: '件のリスク', specFiles: '件の仕様ファイル', tests: '件のテスト', files: '件のファイル',
  violations: '件の違反（すべて見るには `specode check --json` を実行してください）',
  candidates: '件の候補', branches: '件の分岐', functions: '件の関数', signals: '件のシグナル', gaps: '件の仕様の穴',
};

export const JA: CardText = {
  verdict: {
    pass: '🟢 specode — 合格',
    observe: '🟡 specode — 観測（違反あり・mode=observe のため止めません）',
    stale: '🟡 specode — 古い結果（再検証が必要です）',
    fail: '🔴 specode — 不合格',
    stuck: '🛑 specode — 人の対応が必要（自動修復の上限に達しました）',
  },
  header: (tier, certified, mode) => `**リスク Tier:** \`${tier}\` · **証明した SHA:** ${certified} · **モード:** \`${mode}\``,
  unverified: '未検証',
  more: (n, kind) => `- _…ほか ${n} ${JA_KIND[kind]}（コメントの長さの上限に合わせて省略しました）_`,
  specChanges: '### 📋 仕様の変更',
  llmNote: '_LLM が生成した要約です。文章は検証していませんが、ファイル:行 の引用は機械的に確かめています。_',
  unverifiedCitation: ' `[⚠️ 引用を確認できません]`',
  testLink: { linked: ' `[✅ テストあり]`', unverified: ' `[⚠️ テストが見つかりません]`', missing: ' `[🧪 テストなし]`' },
  testGaps: (n) => `**テストで確かめられていない仕様の変更: ${n} 件**`,
  llmRisks: '**LLM が挙げたリスク** _（LLM による生成）_:',
  noSpecChanges: '_この PR では仕様ファイルは変更されていません。_',
  specChanged: '仕様の変更',
  testAdded: 'テストの追加',
  changedFunctions: '### 🧩 変更された関数',
  humanReview: '### ⚠️ 人の確認が必要な点',
  remediationStopped: (a) => `**自動修復は ${a} 回試して停止しました**（サーキットブレーカーが作動）。残りの違反は人が直す必要があります。`,
  tier2Intro: '**リスク Tier 2**: 影響の大きいファイルが変更されています。',
  matched: (p) => `（パターン ${p} に一致）`,
  newSpecFiles: '**新しい仕様ファイル**（まだロックされていません）:',
  none: '_ありません。_',
  violationCount: (n) => `**${n} 件の違反:**`,
  repo: '（リポジトリ）',
  acknowledged: ' _（承認済み）_',
  why: '理由',
  fix: '直し方',
  breakingIntro: '**破壊的変更の候補**: 公開 API の削除や、データを壊す SQL があります。',
  untestedIntro: '**テストされていない分岐**: この PR で変更した仕様・テストファイルは、次のファイルを参照していません。',
  gaps: {
    heading: '### ❓ 仕様の穴',
    intro: (locked) =>
      `_\`specode mutate\` が次の行を書き換えても、${locked ? 'ロック済みの仕様テスト' : 'テストコマンド'}は成功しました。どれも仕様が決めていない点です。仕様テストで固定するか、どちらでもよいことを確認してください。_`,
    question: {
      boundaryValue: '境界の値そのもの（両辺が等しいとき）を含めるべきですか？',
      inverted: 'この条件を反転しても、何も失敗しません。それぞれの分岐は、どの入力のためのものですか？',
      logical: '両方の条件を満たす必要がありますか？ それとも片方で十分ですか？',
      boolean: 'このフラグはどの動作を選びますか？ その動作は仕様で決まっていますか？',
      offByOne: 'ここでの正確な上限・下限はいくつですか（1 ずれていませんか）？',
      earlyReturn: 'この早期 return はどの入力を扱うためのもので、結果はどうなるべきですか？',
      arithmetic: 'ここで期待する計算結果はどれですか？',
    },
    blank: '（空）',
    removed: '（削除）',
  },
  machine: {
    summary: '🔍 機械による検証', head: '| 検査 | 結果 |',
    certifiedSha: '証明した SHA', riskTier: 'リスク Tier', filesChanged: '変更したファイル数', specLock: '仕様のロック',
    escapeHatches: '抜け道', boundaries: 'アーキテクチャの境界', specSeparation: '仕様と実装の分離', clean: '問題なし', noneFound: 'なし',
    violations: (n) => `${n} 件の違反`, found: (n) => `${n} 件`,
    mutation: 'ミューテーションスコア', mutationLockedSpecs: 'ミューテーションスコア（ロック済みの仕様だけで判定）', notRun: '未実行', mutationStale: '古い結果（`specode mutate` を実行し直してください）',
    mutationDetail: (s, k, sv, t) => `${s}（検出 ${k} / 見逃し ${sv} / タイムアウト ${t}）`,
    evidence: '実行証跡', noneRecorded: '記録なし',
    fresh: (n) => `最新 ${n}`, staleCount: (n) => `古い ${n}`, failed: (n) => `失敗 ${n}`,
    sha: 'SHA の確認', shaStatus: { verified: '確認済み', unverified: '未検証', mismatch: '不一致' },
    viaMerge: 'PR のマージコミット経由', supersedes: (s) => `\`${s}\` のカードを置き換え`,
    insights: '変更の分析',
    breaking: (n) => (n === 0 ? '破壊的変更の候補なし' : `破壊的変更の候補 ${n} 件`),
    untested: (n) => (n === 0 ? 'テストされていない分岐なし' : `テストされていない分岐 ${n} 件`),
    partial: (n, max) => `${n} ファイルは削除行が ${max} 行を超えたため、export の削除を一部しか調べていません`,
    audit: '監査', auditStale: '古い結果（`specode audit` を実行し直してください）',
    auditFindings: (n, d) => `${n} 件の指摘（${d}）`,
    reverseSpec: '逆仕様化', deterministic: '決定的（LLM なし）',
    fromLlm: (n) => `LLM による ${n} 件`, llmFallback: '決定的（LLM が使えなかったため）',
    duration: '所要時間',
  },
  staleNotice: (s) => `> ⚠️ 新しいコミットが push されました。現在の HEAD は \`${s}\` です。このカードは古い結果で、再検証しています。`,
  weakening: {
    heading: '### 🔬 仕様の弱体化のシグナル',
    intro: '_参考情報です。この PR では仕様ファイルが変更されています。テスト数が同じ場合や、ロックの更新が承認された場合は Spec Lock を通りますが、検査が弱くなっている可能性があります。承認する前に確認してください。_',
    none: '_変更された仕様ファイルに、弱体化のシグナルはありません。_',
    kind: { assertions_removed: 'アサーションの削除', matcher_weakened: 'マッチャーの弱体化', expected_value_changed: '期待値の変更' },
    partial: (n) => `_${n} ファイルは削除行をすべて取得できなかったため、一部しか調べていません。_`,
    row: '仕様の弱体化', rowValue: (n) => (n === 0 ? 'シグナルなし' : `シグナル ${n} 件（参考）`),
  },
  docLinks: {
    heading: '### 📄 変更されたファイルを参照しているドキュメント',
    intro: '_参考情報です。この PR で変更されたファイルを参照しているドキュメントです。説明が古くなっていないか確認してください。_',
  },
};
