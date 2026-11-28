/**
 * Fixed wording of the Decision Card in each output language. The English
 * table is the historical card text, byte for byte. Untrusted text (paths,
 * LLM output) is never part of these strings; callers escape it.
 * Pure module.
 */

import type { Locale } from './locale.js';

export type CardVerdictKey = 'pass' | 'observe' | 'stale' | 'fail' | 'stuck';

/** What a truncated list counts, e.g. "3 more file(s)". */
export type ListKind =
  | 'items' | 'risks' | 'specFiles' | 'tests' | 'files' | 'violations' | 'candidates' | 'branches' | 'functions' | 'signals' | 'gaps';

/** Spec-weakening section (advisory; see spec-weakening.ts). */
export interface WeakeningText {
  readonly heading: string;
  readonly intro: string;
  readonly none: string;
  readonly kind: Readonly<Record<'assertions_removed' | 'matcher_weakened' | 'expected_value_changed', string>>;
  readonly partial: (n: number) => string;
  readonly row: string;
  readonly rowValue: (n: number) => string;
}

/** Which question a surviving mutant raises (see spec-gaps.ts). */
export type GapQuestionKey =
  | 'boundaryValue' | 'inverted' | 'logical' | 'boolean' | 'offByOne' | 'earlyReturn' | 'arithmetic';

export interface GapText {
  readonly heading: string;
  /** Intro line; `lockedSpecs` = judged by `mutation.judge: spec`. */
  readonly intro: (lockedSpecs: boolean) => string;
  readonly question: Readonly<Record<GapQuestionKey, string>>;
  /** Shown for an empty original / replacement (a deleted line). */
  readonly blank: string;
  readonly removed: string;
}

export interface CardText {
  readonly verdict: Readonly<Record<CardVerdictKey, string>>;
  readonly header: (tier: string, certified: string, mode: string) => string;
  readonly unverified: string;
  readonly more: (n: number, kind: ListKind) => string;
  readonly specChanges: string;
  readonly llmNote: string;
  readonly unverifiedCitation: string;
  /** Reverse-Spec ↔ test linkage badges and the review-section count (spec-test-link.ts). */
  readonly testLink: Readonly<Record<'linked' | 'unverified' | 'missing', string>>;
  readonly testGaps: (n: number) => string;
  readonly llmRisks: string;
  readonly noSpecChanges: string;
  readonly specChanged: string;
  readonly testAdded: string;
  readonly changedFunctions: string;
  readonly humanReview: string;
  readonly remediationStopped: (attempts: number) => string;
  readonly tier2Intro: string;
  readonly matched: (pattern: string) => string;
  readonly newSpecFiles: string;
  readonly none: string;
  readonly violationCount: (n: number) => string;
  readonly repo: string;
  readonly acknowledged: string;
  readonly why: string;
  readonly fix: string;
  readonly breakingIntro: string;
  readonly untestedIntro: string;
  readonly gaps: GapText;
  readonly machine: MachineText;
  readonly staleNotice: (sha: string) => string;
  readonly weakening: WeakeningText;
}

export interface MachineText {
  readonly summary: string;
  readonly head: string;
  readonly certifiedSha: string;
  readonly riskTier: string;
  readonly filesChanged: string;
  readonly specLock: string;
  readonly escapeHatches: string;
  readonly boundaries: string;
  /** `specSeparation` row (shown only when the option is set). */
  readonly specSeparation: string;
  readonly clean: string;
  readonly noneFound: string;
  readonly violations: (n: number) => string;
  readonly found: (n: number) => string;
  readonly mutation: string;
  /** Row label when the mutants were judged by the locked spec tests (`mutation.judge: spec`). */
  readonly mutationLockedSpecs: string;
  readonly notRun: string;
  readonly mutationStale: string;
  readonly mutationDetail: (score: string, killed: number, survived: number, timeouts: number) => string;
  readonly evidence: string;
  readonly noneRecorded: string;
  readonly fresh: (n: number) => string;
  readonly staleCount: (n: number) => string;
  readonly failed: (n: number) => string;
  readonly sha: string;
  readonly shaStatus: Readonly<Record<'verified' | 'unverified' | 'mismatch', string>>;
  readonly viaMerge: string;
  readonly supersedes: (sha: string) => string;
  readonly insights: string;
  readonly breaking: (n: number) => string;
  readonly untested: (n: number) => string;
  readonly partial: (n: number, max: number) => string;
  readonly audit: string;
  readonly auditStale: string;
  readonly auditFindings: (n: number, detail: string) => string;
  readonly reverseSpec: string;
  readonly deterministic: string;
  readonly fromLlm: (n: number) => string;
  readonly llmFallback: string;
  readonly duration: string;
}

const EN_KIND: Readonly<Record<ListKind, string>> = {
  items: 'item(s)', risks: 'risk(s)', specFiles: 'spec file(s)', tests: 'test(s)', files: 'file(s)',
  violations: 'violation(s) — run `specode check --json` for the full list',
  candidates: 'candidate(s)', branches: 'branch(es)', functions: 'function(s)', signals: 'signal(s)', gaps: 'gap(s)',
};
const JA_KIND: Readonly<Record<ListKind, string>> = {
  items: '件の項目', risks: '件のリスク', specFiles: '件の仕様ファイル', tests: '件のテスト', files: '件のファイル',
  violations: '件の違反（すべて見るには `specode check --json` を実行してください）',
  candidates: '件の候補', branches: '件の分岐', functions: '件の関数', signals: '件のシグナル', gaps: '件の仕様の穴',
};

const EN: CardText = {
  verdict: {
    pass: '🟢 specode — PASS',
    observe: '🟡 specode — OBSERVE (violations detected, mode=observe)',
    stale: '🟡 specode — STALE (re-verify needed)',
    fail: '🔴 specode — FAIL',
    stuck: '🛑 specode — NEEDS HUMAN (auto-remediation limit reached)',
  },
  header: (tier, certified, mode) => `**Risk tier:** \`${tier}\` · **Certified SHA:** ${certified} · **Mode:** \`${mode}\``,
  unverified: 'unverified',
  more: (n, kind) => `- _…and ${n} more ${EN_KIND[kind]} (truncated to fit the comment size limit)_`,
  specChanges: '### 📋 Spec Changes',
  llmNote: '_LLM-generated summary — unverified prose; file:line citations are checked mechanically._',
  unverifiedCitation: ' `[⚠️ unverified citation]`',
  testLink: { linked: ' `[✅ test found]`', unverified: ' `[⚠️ test not found]`', missing: ' `[🧪 no test]`' },
  testGaps: (n) => `**Spec changes not backed by a test: ${n}**`,
  llmRisks: '**LLM-flagged risks** _(LLM-generated)_:',
  noSpecChanges: '_No spec files changed in this PR._',
  specChanged: 'Spec changed',
  testAdded: 'Test added',
  changedFunctions: '### 🧩 Changed Functions',
  humanReview: '### ⚠️ Requires Human Review',
  remediationStopped: (a) => `**Auto-remediation stopped after ${a} attempt(s)** — the circuit breaker tripped. A human must fix the remaining violations.`,
  tier2Intro: '**Risk tier 2** — high-blast-radius files changed:',
  matched: (p) => ` (matched ${p})`,
  newSpecFiles: '**New spec files** (not yet locked):',
  none: '_None._',
  violationCount: (n) => `**${n} violation(s):**`,
  repo: '(repo)',
  acknowledged: ' _(acknowledged)_',
  why: 'Why',
  fix: 'Fix',
  breakingIntro: '**Breaking-change candidates** — public API removed or destructive SQL:',
  untestedIntro: '**Untested branches** — no spec or test file changed in this PR refers to these files:',
  gaps: {
    heading: '### ❓ Spec Gaps',
    intro: (locked) =>
      `_\`specode mutate\` changed these lines and ${locked ? 'the locked spec tests' : 'the test command'} still passed. Each is a decision the spec leaves open: pin it with a spec test, or confirm it does not matter._`,
    question: {
      boundaryValue: 'Should the boundary value itself (both sides equal) be included?',
      inverted: 'Nothing fails when this check is inverted. Which inputs is each branch meant for?',
      logical: 'Must both conditions hold, or is one of them enough?',
      boolean: 'Which behaviour does this flag select, and is that behaviour specified?',
      offByOne: 'What is the exact limit here (off-by-one)?',
      earlyReturn: 'Which input is this early return meant to handle, and what should the result be?',
      arithmetic: 'Which computed value is expected here?',
    },
    blank: '(blank)',
    removed: '(removed)',
  },
  machine: {
    summary: '🔍 Machine verification', head: '| Check | Result |',
    certifiedSha: 'Certified SHA', riskTier: 'Risk tier', filesChanged: 'Files changed', specLock: 'Spec lock',
    escapeHatches: 'Escape hatches', boundaries: 'Architecture boundaries', specSeparation: 'Spec/impl separation', clean: 'clean', noneFound: 'none',
    violations: (n) => `${n} violation(s)`, found: (n) => `${n} found`,
    mutation: 'Mutation score', mutationLockedSpecs: 'Mutation score (locked specs)', notRun: 'not run', mutationStale: 'stale — re-run `specode mutate`',
    mutationDetail: (s, k, sv, t) => `${s} (${k} killed / ${sv} survived / ${t} timeout)`,
    evidence: 'Runtime evidence', noneRecorded: 'none recorded',
    fresh: (n) => `${n} fresh`, staleCount: (n) => `${n} stale`, failed: (n) => `${n} failed`,
    sha: 'SHA discipline', shaStatus: { verified: 'verified', unverified: 'unverified', mismatch: 'mismatch' },
    viaMerge: 'via PR merge commit', supersedes: (s) => `supersedes card for \`${s}\``,
    insights: 'Change insights',
    breaking: (n) => (n === 0 ? 'no breaking-change candidates' : `${n} breaking-change candidate(s)`),
    untested: (n) => (n === 0 ? 'no untested branches' : `${n} untested branch(es)`),
    partial: (n, max) => `removed-export scan partial in ${n} file(s) (over ${max} removed lines)`,
    audit: 'Audit', auditStale: 'stale — re-run `specode audit`',
    auditFindings: (n, d) => `${n} finding(s) (${d})`,
    reverseSpec: 'Reverse-spec', deterministic: 'deterministic (no LLM)',
    fromLlm: (n) => `${n} item(s) from LLM`, llmFallback: 'deterministic (LLM fallback)',
    duration: 'Duration',
  },
  staleNotice: (s) => `> ⚠️ New commits were pushed — HEAD is now \`${s}\`. This card is out of date; re-verification is in progress.`,
  weakening: {
    heading: '### 🔬 Spec Weakening Signals',
    intro: '_Advisory: spec files changed in this PR. These edits can pass Spec Lock (same test count, or an approved relock) while checking less — review them before approving._',
    none: '_No weakening signals in the changed spec files._',
    kind: { assertions_removed: 'Assertions removed', matcher_weakened: 'Weaker matcher', expected_value_changed: 'Expected value changed' },
    partial: (n) => `_Removed lines were not fully available for ${n} file(s); the scan is partial._`,
    row: 'Spec weakening', rowValue: (n) => (n === 0 ? 'no signals' : `${n} signal(s) (advisory)`),
  },
};

const JA: CardText = {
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
};

export function cardText(locale: Locale | undefined): CardText {
  return locale === 'ja' ? JA : EN;
}

/** Notice lines of every language, so a relabel replaces any of them. */
export const STALE_NOTICE_PREFIXES: readonly string[] = ['> ⚠️ New commits were pushed', '> ⚠️ 新しいコミットが push されました'];
