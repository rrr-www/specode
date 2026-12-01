/**
 * Japanese template catalog (the TEMPLATES half of the domain catalog):
 * regex-keyed translations for messages with interpolated values.
 * Merged into JA_DOMAIN_CATALOG in i18n-ja.ts.
 */

import type { Template } from './i18n.js';

const tpl = (re: RegExp, ja: (m: readonly string[]) => string): Template => ({ re, ja });
const g = (m: readonly string[], i: number): string => m[i] ?? '';

export const JA_DOMAIN_TEMPLATES: readonly Template[] = [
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
  tpl(/^(\d+) remediation attempts? left unfinished$/s, (m) => `自動修復の未完了の試行が ${g(m, 1)} 件残っています`),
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
  tpl(/^Slop `(.+?)` added in (.+)$/s, (m) => `スロップ \`${g(m, 1)}\` が ${g(m, 2)} に追加されました`),
  tpl(/^Commented-out code added in (.+)$/s, (m) => `コメントアウトされたコードが ${g(m, 1)} に追加されました`),
  tpl(
    /^Identical (\d+)-line block added (\d+) times in the diff$/s,
    (m) => `同一の ${g(m, 1)} 行ブロックが diff に ${g(m, 2)} 回追加されました`,
  ),
  tpl(/^Line too complex to verify for escape hatches in (.+)$/s, (m) => `${g(m, 1)} に、抜け道の有無を検査しきれない複雑な行があります`),
  tpl(
    /^Restore (.+) to its locked content — or, for an intended spec change, re-lock with `specode lock --reason "<why>"` and re-run with --allow-spec-change\.$/s,
    (m) => `${g(m, 1)} をロックした時点の内容に戻すか、意図した仕様の変更なら \`specode lock --reason "<理由>"\` でロックを作り直し、--allow-spec-change を付けて再検査してください。`,
  ),
  tpl(/^Locked spec file was deleted: (.+)$/s, (m) => `ロックした仕様ファイルが削除されました: ${g(m, 1)}`),
  tpl(/^Locked spec file changed: (.+) \(content hash mismatch\)$/s, (m) => `ロックした仕様ファイルが変更されました: ${g(m, 1)}（内容のハッシュが一致しません）`),
  tpl(/^Test count in (.+) dropped (\d+) → (\d+)$/s, (m) => `${g(m, 1)} のテスト数が ${g(m, 2)} → ${g(m, 3)} に減りました`),
  tpl(
    /^Restore the removed or skipped test cases in (.+) — or, for an intended spec change, re-lock with `specode lock --reason "<why>"` and re-run with --allow-spec-change\.$/s,
    (m) => `${g(m, 1)} で削除またはスキップしたテストケースを元に戻すか、意図した仕様の変更なら \`specode lock --reason "<理由>"\` でロックを作り直してください。`,
  ),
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
  tpl(
    /^Required evidence kind '(.+)' \(requiredWhen: a changed file matches "(.+)"\) has no record$/s,
    (m) => `必須の実行証跡 '${g(m, 1)}' の記録がありません（requiredWhen: 変更ファイルが "${g(m, 2)}" に合致しました）`,
  ),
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
  // Doc links (doc-link.ts)
  tpl(/^Docs reference an unknown command: `specode (.+)`$/s, (m) => `不明なコマンド \`specode ${g(m, 1)}\` を参照しています`),
  tpl(/^Docs show an unknown specode\.yaml key: (.+)$/s, (m) => `specode.yaml の不明なキー ${g(m, 1)} が書かれています`),
  tpl(/^specode:ref payload cannot be verified: (.+)$/s, (m) => `specode:ref の指定を検証できません: ${g(m, 1)}`),
  tpl(
    /^Docs reference a (specode:ref|link) target that does not exist: (.+)$/s,
    (m) => `${g(m, 1) === 'link' ? 'リンク' : 'specode:ref マーカー'}が存在しない対象を参照しています: ${g(m, 2)}`,
  ),
  tpl(/^specode:ref line (\d+) is past the end of (.+)$/s, (m) => `specode:ref の行番号 ${g(m, 1)} は ${g(m, 2)} の末尾を超えています`),
  tpl(/^Anchor (L\d+) is past the end of (.+)$/s, (m) => `アンカー ${g(m, 1)} は ${g(m, 2)} の末尾を超えています`),
  tpl(/^Anchor #(.+) on directory (.+) resolves only through (.+)$/s, (m) => `ディレクトリ ${g(m, 2)} のアンカー #${g(m, 1)} は ${g(m, 3)} 経由でのみ解決できます`),
  tpl(
    /^Anchor #(.+) on (.+) — only #L<n> anchors resolve on non-markdown files$/s,
    (m) => `${g(m, 2)} のアンカー #${g(m, 1)} — markdown 以外では #L<n> のみ解決できます`,
  ),
  tpl(/^Anchor #(.+) matches no heading in (.+)$/s, (m) => `アンカー #${g(m, 1)} に一致する見出しが ${g(m, 2)} にありません`),
  tpl(/^Update (.+) to point at an existing path — or remove the reference\.$/s, (m) => `${g(m, 1)} を実在のパスに直すか、参照を削除してください。`),
  tpl(/^Fix the command name at (.+) — `specode --help` lists the real ones\.$/s, (m) => `${g(m, 1)} のコマンド名を直してください（一覧は \`specode --help\`）。`),
  tpl(
    /^Rename "(.+)" to a documented key or drop it at (.+)\.$/s,
    (m) => `"${g(m, 1)}" を記載のあるキー名に直すか、${g(m, 2)} から削除してください。`,
  ),
  tpl(
    /^Rewrite the marker at (.+) as `<!-- specode:ref path\[:line\] -->`\.$/s,
    (m) => `${g(m, 1)} のマーカーを \`<!-- specode:ref path[:line] -->\` の形に書き直してください。`,
  ),
];
