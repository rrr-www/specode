/**
 * Japanese exact-match catalog (the EXACT half of the domain catalog):
 * keys are the verbatim English texts the detectors produce. Grouped by the
 * module that emits them. Merged into JA_DOMAIN_CATALOG in i18n-ja.ts.
 */

export const JA_DOMAIN_EXACT: readonly (readonly [string, string])[] = [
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
  // Slop (slop.ts, slop-patterns.ts)
  [
    'A leftover debug call ships unintended output or an unexpected halt to users; the spec cannot see it because it changes nothing the tests observe.',
    '残ったデバッグ呼び出しは、意図しない出力や予期しない停止をユーザーに届けます。テストが見る動作を変えないため、仕様では検出できません。',
  ],
  ['Delete the debug statement; use a logger when the output is needed.', 'デバッグ用の文を削除してください。出力が必要ならロガーを使ってください。'],
  [
    'An empty handler swallows the error silently; failures the spec watches for die before anyone sees them.',
    '空のハンドラはエラーを黙って飲み込み、仕様が見張っているはずの失敗が誰にも見えないまま消えます。',
  ],
  [
    'Handle the error (log and rethrow, a fallback, or propagate) or delete the handler.',
    'エラーを処理してください（ログして再送出するか、フォールバックするか、伝播させるか）。不要ならハンドラ自体を削除してください。',
  ],
  [
    'A copy-pasted block diverges silently — a fix in one copy will not reach the other, and the spec cannot tell which copy is right.',
    'コピー＆ペーストのブロックは黙って乖離します。片方への修正はもう片方に届かず、仕様にはどちらが正しいか分かりません。',
  ],
  [
    'Extract the shared block into one function and call it from both places.',
    '共通のブロックを1つの関数に切り出し、両方の場所から呼び出してください。',
  ],
  [
    'Dead code left as comments is generated noise — it rots silently while looking load-bearing.',
    'コメントに残ったデッドコードは生成ノイズです。支えているように見えながら、黙って腐ります。',
  ],
  [
    'Delete the commented-out lines; git history keeps the old version.',
    'コメントアウトした行を削除してください。古い版は git の履歴に残っています。',
  ],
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
  // Doc links (doc-link.ts)
  [
    'Docs are part of the contract surface: a link to nothing, a phantom command, or a misspelled config key teaches a workflow that does not exist.',
    'ドキュメントは契約面の一部です。行き先のないリンクや存在しないコマンドは、実在しない手順を教えてしまいます。',
  ],
];
