/**
 * Japanese catalog for the violations `specode check` reports. Keys are
 * the exact English texts the detectors produce; when one of them changes,
 * tests/specs/i18n-ja.spec.ts fails until the entry here is updated.
 * Pure module.
 */

import type { Catalog, Template } from './i18n.js';
import { JA_CONFIG_EXACT, JA_CONFIG_TEMPLATES } from './i18n-ja-config.js';

const tpl = (re: RegExp, ja: (m: readonly string[]) => string): Template => ({ re, ja });
const g = (m: readonly string[], i: number): string => m[i] ?? '';

const EXACT: readonly (readonly [string, string])[] = [
  // Escape hatches (escape-hatch-patterns.ts, escape-hatch.ts)
  ['It weakens the type system and hides defects the spec cannot see.', '型チェックが弱まり、仕様では見つけられないバグが隠れます。'],
  ['It suppresses lint checks locally instead of fixing the root cause.', '根本の原因を直さずに、その場だけ lint の指摘を止めています。'],
  ['It silently disables or narrows tests, weakening the executable spec.', 'テストが黙って無効にされたり範囲を狭められたりして、実行できる仕様が弱まります。'],
  ['An assertion that is always true passes without checking any behaviour.', '常に成り立つアサーションは、何も確かめないまま合格してしまいます。'],
  ['Give the value a precise type (or `unknown` plus narrowing) instead of bypassing the checker.', 'チェックを回避せず、値に正確な型を付けてください（または `unknown` にしてから型を絞り込んでください）。'],
  ['Fix the underlying lint issue and delete the suppression comment.', 'lint が指摘している問題を直し、指摘を止めるコメントを削除してください。'],
  ['Remove the skip/focus modifier so the test runs unconditionally, fixing the test if it fails.', 'skip / only の指定を外して、テストが必ず実行されるようにしてください。失敗する場合はテストを直してください。'],
  ['Assert on the value the code under test returns (e.g. `assert result == expected`).', 'テスト対象のコードが返す値を確かめるアサーションにしてください（例: `assert result == expected`）。'],
  [
    'This line is too complex for the scanner: more readings of it (regex or division, JSX or comparison) were possible than it follows, so the check for escape hatches on it cannot be guaranteed.',
    'この行は複雑すぎて検査しきれません。正規表現か割り算か、JSX か比較か、といった読み方の候補が多すぎるため、抜け道がないことを保証できません。',
  ],
  ['Split the line into shorter, simpler statements.', '行を短く単純な文に分けてください。'],
  // Spec/implementation separation (spec-separation.ts)
  [
    'When one change writes both a spec and the code it constrains, they can be fitted to each other: the lock then pins whatever the code already does, not what a human intended.',
    '1つの変更で仕様とそれが縛るコードの両方を書くと、互いに辻褄を合わせられてしまいます。その場合ロックが固定するのは、人が意図した動作ではなく、コードがすでにしている動作です。',
  ],
  [
    'Split the PR — merge the spec change first after human review, then the implementation — or re-run with `--allow-spec-change` to acknowledge the intended coupling (CI derives the flag from the `spec-change-approved` label after human review).',
    'PR を分けてください。仕様の変更を人がレビューして先にマージし、そのあとで実装をマージします。分けない場合は `--allow-spec-change` を付けて再実行し、意図した結合であることを承認してください（CI では、人がレビューしたあと `spec-change-approved` ラベルからフラグが導かれます）。',
  ],
  // Spec lock and governance (spec-lock.ts, governance.ts)
  [
    'Spec files are the contract: silent edits erode the link between code and spec. An intended spec change needs a re-lock (`specode lock --reason "<why>"`) acknowledged with `--allow-spec-change` (CI derives the flag from the `spec-change-approved` label).',
    '仕様ファイルはコードとの約束です。黙って書き換えると、コードと仕様のつながりが失われます。意図した仕様の変更なら、ロックを作り直し（`specode lock --reason "<理由>"`）、`--allow-spec-change` で承認してください（CI では `spec-change-approved` ラベルからフラグが導かれます）。',
  ],
  [
    'specode.yaml, its preset files, .specode.lock.json, .gitattributes, CI workflows and actions, and CODEOWNERS are the harness contract — a PR that edits, renames or deletes them can silently weaken or forge every other check.',
    'specode.yaml とそのプリセット、.specode.lock.json、.gitattributes、CI のワークフローとアクション、CODEOWNERS は、specode の約束事そのものです。これらを編集・名前変更・削除する PR は、ほかのすべての検査を黙って弱めたり偽ったりできます。',
  ],
  ['Re-run with `--allow-spec-change` to acknowledge an intended governance change (CI derives the flag from the `spec-change-approved` label after human review).', '意図したガバナンスの変更なら、`--allow-spec-change` を付けて再実行してください（CI では、人がレビューしたあと `spec-change-approved` ラベルからフラグが導かれます）。'],
  [
    'An unreadable lock pins nothing: every spec file would go unverified while the check still looks green.',
    '読めないロックは何も守りません。検査は合格に見えたまま、すべての仕様ファイルが確かめられなくなります。',
  ],
  // SHA discipline (sha-discipline.ts)
  [
    'Only the exact commit under review can be certified; results for another commit can hide later changes, so this run certifies nothing.',
    '証明できるのは、レビュー対象のコミットそのものだけです。別のコミットの結果では後から加えた変更が隠れるため、この実行では何も証明しません。',
  ],
  [
    'Check out the PR head (or its merge ref) and re-run `specode ci` so the checked commit is the commit under review.',
    'PR の最新コミット（またはそのマージ用の ref）をチェックアウトし、`specode ci` を実行し直してください。',
  ],
  // Entropy GC (gc.ts)
  [
    'A glob that matches nothing is dead config — it misleads readers into thinking coverage exists.',
    '一致するファイルがない glob は、機能していない設定です。カバー範囲があるように見せてしまいます。',
  ],
  ['Without a manifest, silent spec edits cannot be detected.', 'ロックファイルがないと、仕様への黙った変更を検出できません。'],
  [
    'The spec scope changed but the lock still tracks the old file — stale entries obscure real violations.',
    '仕様の対象範囲は変わったのに、ロックが古いファイルを追跡したままです。古い項目があると、本当の違反が見えにくくなります。',
  ],
  [
    'Harness state accumulated drift: stale artifacts hide whether the current tree was ever verified.',
    'ハーネスの状態にずれが残っています。古い結果があると、現在のツリーを検証したかどうかが分からなくなります。',
  ],
  [
    'Leftover loop state means a remediation never converged — the circuit breaker memory blocks future retries.',
    '自動修復が収束せず、ループ状態が残っています。この記録があると、暴走停止の判断で後の再試行が止まります。',
  ],
  [
    'specode reads its state only through regular files below the specode root; a symlink or special file there could stand in for another file, so nothing behind it was verified.',
    'specode は、specode ルート配下の通常ファイルだけを状態として読みます。シンボリックリンクや特殊ファイルは別のファイルに見せかけられるため、その内容は検証していません。',
  ],
  [
    'Orphaned records bloat the evidence file and suggest gates that no longer exist.',
    '不要な記録は証跡ファイルを膨らませ、もう存在しない検査があるように見せます。',
  ],
  ['Spec files exist but no spec-lock manifest was found', '仕様ファイルがありますが、仕様のロックファイルが見つかりません'],
  ['Run `specode lock` to generate .specode.lock.json.', '`specode lock` を実行して .specode.lock.json を生成してください。'],
  [
    'Run `specode lock --reason "spec scope changed"` to regenerate the manifest.',
    '`specode lock --reason "spec scope changed"` を実行して、ロックファイルを作り直してください。',
  ],
  [
    'Resolve the underlying violations, or delete .specode/remediate.json to reset the loop.',
    '元の違反を解消するか、.specode/remediate.json を削除してループをリセットしてください。',
  ],
  // Evidence (evidence.ts)
  [
    'A green check must prove the runtime gate actually ran — absent evidence can hide a skipped suite.',
    '合格の結果には、テストなどを本当に実行した証拠が必要です。証跡がないと、テストを飛ばしたことが隠れてしまいます。',
  ],
  [
    'Evidence only certifies the gate when it ran the configured command — any other command (even `true`) proves nothing.',
    '証跡が検査を証明するのは、設定したコマンドを実行したときだけです。ほかのコマンド（たとえ `true` でも）では何も証明できません。',
  ],
  ['The recorded gate run did not pass, so it cannot certify this change.', '記録された実行が合格していないため、この変更を証明できません。'],
  ['Evidence recorded before the latest commits no longer proves the current tree works.', '最新のコミットより前に記録した証跡では、今のコードが動くことを証明できません。'],
  ['A malformed record cannot certify anything; the other records are still honored.', '形式が正しくないレコードは何も証明できません。ほかのレコードは引き続き有効です。'],
];

const TEMPLATES: readonly Template[] = [
  tpl(/^(.+) glob "(.+)" matches no file in the repo$/s, (m) => `${g(m, 1)} の glob "${g(m, 2)}" はリポジトリ内のどのファイルにも一致しません`),
  tpl(
    /^Remove "(.+)" from (.+) in specode\.yaml, or fix the path it was meant to cover\.$/s,
    (m) => `specode.yaml の ${g(m, 2)} から "${g(m, 1)}" を削除するか、対象にしたかったパスを直してください。`,
  ),
  tpl(/^Locked entry "(.+)" no longer matches specPaths$/s, (m) => `ロック項目 "${g(m, 1)}" は現在の specPaths に一致しません`),
  tpl(
    /^Mutation report certifies (\S+) but HEAD is (\S+)$/s,
    (m) => `ミューテーションの記録はコミット ${g(m, 1)} のものですが、現在の HEAD は ${g(m, 2)} です`,
  ),
  tpl(
    /^Audit report certifies (\S+) but HEAD is (\S+)$/s,
    (m) => `監査の記録はコミット ${g(m, 1)} のものですが、現在の HEAD は ${g(m, 2)} です`,
  ),
  tpl(
    /^Learn report certifies (\S+) but HEAD is (\S+)$/s,
    (m) => `再発防止の記録はコミット ${g(m, 1)} のものですが、現在の HEAD は ${g(m, 2)} です`,
  ),
  tpl(/^Re-run `specode mutate` or delete \.specode\/mutation\.json\.$/s, () => '`specode mutate` を実行し直すか、.specode/mutation.json を削除してください。'),
  tpl(/^Re-run `specode audit` or delete \.specode\/audit\.json\.$/s, () => '`specode audit` を実行し直すか、.specode/audit.json を削除してください。'),
  tpl(/^Re-run `specode learn` or delete \.specode\/learn\.json\.$/s, () => '`specode learn` を実行し直すか、.specode/learn.json を削除してください。'),
  tpl(/^(\d+) remediation attempt\(s\) left unfinished$/s, (m) => `自動修復の未完了の試行が ${g(m, 1)} 件残っています`),
  tpl(/^(.+) was not read \((.+)\)$/s, (m) => `${g(m, 1)} は読み取りませんでした（${g(m, 2)}）`),
  tpl(
    /^Delete (.+) \(and make sure \.specode is a real directory, not a link\)\.$/s,
    (m) => `${g(m, 1)} を削除してください（.specode がリンクではなく通常のディレクトリであることも確認してください）。`,
  ),
  tpl(/^Evidence record "(.+)" is not in evidence\.required$/s, (m) => `実行証跡 "${g(m, 1)}" は evidence.required にありません`),
  tpl(
    /^Remove the "(.+)" record from \.specode\/evidence\.json, or add it to evidence\.required\.$/s,
    (m) => `.specode/evidence.json から "${g(m, 1)}" の記録を削除するか、evidence.required に追加してください。`,
  ),
  tpl(/^Escape hatch `(.+?)` added in (.+)$/s, (m) => `抜け道 \`${g(m, 1)}\` が ${g(m, 2)} に追加されました`),
  tpl(/^Line too complex to verify for escape hatches in (.+)$/s, (m) => `${g(m, 1)} に、抜け道の有無を検査しきれない複雑な行があります`),
  tpl(/^Restore (.+) to its locked content — for an intended spec change, run `specode lock --reason "<why>"` instead\.$/s, (m) => `${g(m, 1)} をロックした時点の内容に戻してください。意図した仕様の変更なら、代わりに \`specode lock --reason "<理由>"\` を実行してください。`),
  tpl(/^Locked spec file was deleted: (.+)$/s, (m) => `ロックした仕様ファイルが削除されました: ${g(m, 1)}`),
  tpl(/^Locked spec file changed: (.+) \(content hash mismatch\)$/s, (m) => `ロックした仕様ファイルが変更されました: ${g(m, 1)}（内容のハッシュが一致しません）`),
  tpl(/^Test count in (.+) dropped (\d+) → (\d+)$/s, (m) => `${g(m, 1)} のテスト数が ${g(m, 2)} → ${g(m, 3)} に減りました`),
  tpl(/^Restore the removed or skipped test cases in (.+)\.$/s, (m) => `${g(m, 1)} で削除またはスキップしたテストケースを元に戻してください。`),
  tpl(/^Governance file changed: (.+)$/s, (m) => `ガバナンスファイル（specode の約束事）が変更されました: ${g(m, 1)}`),
  tpl(/^Spec lock manifest is invalid \((.+)\)$/s, (m) => `仕様のロックファイルが不正です（${g(m, 1)}）`),
  tpl(/^Regenerate (.+) with `specode lock`\.$/s, (m) => `\`specode lock\` で ${g(m, 1)} を作り直してください。`),
  tpl(/^Boundary '(.+?)' violated: (.+) imports forbidden '(.+)'$/s, (m) => `境界ルール '${g(m, 1)}' の違反: ${g(m, 2)} が禁止された '${g(m, 3)}' を import しています`),
  tpl(
    /^Rule '(.+?)' forbids '(.+?)' for files matching (.+?)(?: \(ADR: (.+)\))?\.$/s,
    (m) => `ルール '${g(m, 1)}' は、${g(m, 3)} に一致するファイルが '${g(m, 2)}' を使うことを禁止しています${m[4] !== '' ? `（ADR: ${g(m, 4)}）` : ''}。`,
  ),
  tpl(
    /^Move the dependency behind an interface owned by '(.+?)' and inject it, instead of importing '(.+)' directly\.$/s,
    (m) => `'${g(m, 2)}' を直接 import せず、'${g(m, 1)}' 側のインターフェースを通して依存を注入してください。`,
  ),
  tpl(
    /^Checked commit (\S+) is not the commit under review \((\S+)\); nothing is certified$/,
    (m) => `検査したコミット ${g(m, 1)} は、レビュー対象のコミット（${g(m, 2)}）ではありません。何も証明されていません`,
  ),
  tpl(/^Required evidence kind '(.+)' has no record$/s, (m) => `必須の実行証跡 '${g(m, 1)}' の記録がありません`),
  tpl(/^Run `(.+)` to record a fresh run\.$/s, (m) => `\`${g(m, 1)}\` を実行して、新しい記録を残してください。`),
  tpl(
    /^Evidence '(.+?)' ran (.+) but evidence\.commands\.(.+?) is (.+)$/s,
    (m) => `実行証跡 '${g(m, 1)}' は ${g(m, 2)} を実行しましたが、evidence.commands.${g(m, 3)} には ${g(m, 4)} が指定されています`,
  ),
  tpl(/^Spec and tier2 implementation changed together: (.+)$/s, (m) => `仕様と tier2 の実装が同じ変更で書き換えられています: ${g(m, 1)}`),
  tpl(/^Run `(.+)`\.$/s, (m) => `\`${g(m, 1)}\` を実行してください。`),
  tpl(/^Evidence '(.+)' recorded a failing run \(exit (\d+)\)$/s, (m) => `実行証跡 '${g(m, 1)}' には失敗した実行が記録されています（終了コード ${g(m, 2)}）`),
  tpl(/^Fix the failure, then re-run `(.+)`\.$/s, (m) => `失敗の原因を直してから、\`${g(m, 1)}\` を実行し直してください。`),
  tpl(/^Evidence '(.+)' certifies (\S+) but HEAD is (\S+)$/s, (m) => `実行証跡 '${g(m, 1)}' はコミット ${g(m, 2)} のものですが、現在の HEAD は ${g(m, 3)} です`),
  tpl(/^Re-run `(.+)` at the current HEAD\.$/s, (m) => `現在の HEAD で \`${g(m, 1)}\` を実行し直してください。`),
  tpl(
    /^Evidence record #(\d+)(?: \('(.+?)'\))? is invalid and was ignored: (.+)$/s,
    (m) => `実行証跡のレコード #${g(m, 1)}${m[2] !== '' ? `（'${g(m, 2)}'）` : ''} は不正なため無視しました: ${g(m, 3)}`,
  ),
  tpl(
    /^Re-record it with `(.+)` \(this rewrites the file without the bad record\)\.$/s,
    (m) => `\`${g(m, 1)}\` で記録し直してください（不正なレコードを除いてファイルを書き直します）。`,
  ),
];

export const JA_DOMAIN_CATALOG: Catalog = {
  exact: new Map([...EXACT, ...JA_CONFIG_EXACT]),
  templates: [...TEMPLATES, ...JA_CONFIG_TEMPLATES],
};
