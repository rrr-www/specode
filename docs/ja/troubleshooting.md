# 7. 困ったとき

[目次へ戻る](./README.md) | 前: [6. 設定リファレンス](./configuration.md) | 次: [8. 他のツールとの併用](./integrations.md)

エラーが出たときの直し方と、よくある質問をまとめます。

## まず見るところ

specode のエラーには、必ず次の3つが付いています。**まずは「直し方」に従ってください。** たいていはそれで解決します。

| 部分 | 意味 |
| --- | --- |
| 先頭のコード（例: `REF_NOT_FOUND`） | 何が起きたか。下の表で探せます |
| `理由`（英語表示では `Why`） | なぜ問題なのか |
| `直し方`（英語表示では `Fix`） | どう直すか |

終了コードでも状況がわかります。

| 終了コード | 意味 | すること |
| --- | --- | --- |
| `0` | 合格 | なし |
| `1` | 違反が見つかった | 違反を直す |
| `2` | specode を動かせなかった（使い方、設定、git の問題） | エラーの「直し方」に従う |

```mermaid
flowchart TD
  run["specode を実行"] --> code{"終了コードは?"}
  code -->|0| ok["合格 — そのまま進める"]
  code -->|1| vio{"違反の種類は?"}
  code -->|2| env["使い方・設定・git の問題<br/>「動かせないとき」へ"]
  vio -->|"SPEC_LOCK_VIOLATION"| lock["仕様ファイルが変わった<br/>意図的なら lock --reason<br/>+ PR で承認"]
  vio -->|"ESCAPE_HATCH など"| hatch["追加したコードの抜け道<br/>指摘された行を直す"]
  vio -->|"SHA_MISMATCH"| sha["認定したコミットと違う<br/>最新の変更で ci を回し直す"]
  vio -->|"そのほか"| table["下の表でコードを探す"]
```

## エラーコード別の直し方

### 動かせないとき（終了コード 2）

| コード | よくある原因 | 直し方 |
| --- | --- | --- |
| `CONFIG_NOT_FOUND` | `specode.yaml` がない | リポジトリの一番上で `specode init` を実行する。別の場所にあるなら `--config <パス>` で指定する |
| `CONFIG_INVALID` | 設定の書き間違い、値の範囲外 | 表示された項目を直す（[設定リファレンス](./configuration.md)） |
| `CONFIG_EXISTS` | すでに `specode.yaml` があるのに `init` を実行した | 設定は直接編集する。作り直したいときだけ `--force` |
| `REF_NOT_FOUND` | `--base` に指定したブランチがない | `git branch -a` で名前を確認する。`origin/main` を指定するとうまくいくことが多い |
| `COMMAND_MISSING` | `specode` だけを実行した | `specode check` のようにコマンドを付ける。一覧は `specode --help` |
| `UNEXPECTED_ARGUMENT` | 余計な引数がある | `specode <コマンド> --help` でオプションを確認する |

### 違反が見つかったとき（終了コード 1）

| コード | 意味 | 直し方 |
| --- | --- | --- |
| `ESCAPE_HATCH` | 追加した行に抜け道（`any`、`@ts-ignore`、`.skip(` など）がある | 正しい型を付ける、テストを有効に戻すなど、抜け道を使わずに直す |
| `SPEC_LOCK_VIOLATION`（仕様ファイル） | ロックした仕様ファイルが変更・削除された、またはテスト数が減った | うっかりなら元に戻す。意図した変更なら `specode lock --reason "理由"` を実行し、PR で承認を受ける |
| `SPEC_LOCK_VIOLATION`（Governance file） | `specode.yaml`、ロックファイル、ワークフローなどが変わった | 人がレビューし、PR に `spec-change-approved` ラベルを付ける |
| `BOUNDARY_VIOLATION` | 禁止された import を追加した | 依存の向きを見直す（[boundaries](./configuration.md#boundariesimport-の禁止ルール)） |
| `SHA_MISMATCH` | 検査したコミットが、PR の最新のコミットと違う | 最新のコミットで実行し直す |
| `EVIDENCE_MISSING` | 必須の実行証跡がない | `specode evidence --kind <名前> -- <コマンド>` を実行する |
| `EVIDENCE_STALE` | 実行証跡が古いコミットのもの | 最新のコミットで記録し直す |
| `EVIDENCE_FAILED` | 記録したテストが失敗していた | テストを直してから記録し直す |

### evidence を記録できないとき

| コード | 意味 | 直し方 |
| --- | --- | --- |
| `EVIDENCE_DIRTY_WORKTREE` | コミットしていない変更や、git 管理外のファイルがある | 変更をコミットする。テストが作るファイルは `.gitignore` に入れる |
| `EVIDENCE_TREE_CHANGED` | テストの実行中に、git 管理下のファイルが書き換わった | テストがリポジトリ内のファイルを書き換えないようにする |
| `EVIDENCE_COMMAND_MISMATCH` | `evidence.commands` で決めたコマンドと違うコマンドで記録しようとした | 決められたコマンドで記録する |

### GitHub Actions での警告

次の警告が出ても、チェックの合否は変わりません。カードは Actions の実行結果ページ（ジョブサマリー）に表示されます。

| コード | 意味 | 直し方 |
| --- | --- | --- |
| `COMMENT_FORBIDDEN` | PR にコメントする権限がない（フォークからの PR など） | ワークフローの `permissions` に `issues: write` と `pull-requests: write` があるか確認する。フォークからの PR では仕様上コメントできない |
| `COMMENT_RATE_LIMITED` | GitHub API の回数制限にかかった | 時間をおいて実行し直す |
| `STATUS_FORBIDDEN` | `specode/verify` を投稿する権限がない | `permissions` に `statuses: write` を追加する |

ここにないコードは、表示される「理由」と「直し方」を読んでください。英語の [README](../../README.en.md) でも検索できます。

## 途中で止まったときの回復

Ctrl+C や CI のタイムアウトで実行が途切れても、specode は決定的なので**同じコマンドをもう一度実行するだけ**で回復できます。`.specode/` の状態ファイルは途中で書き換わったものが残るだけで、次の実行で正しく上書きされます。

| 状態 | 回復方法 |
| --- | --- |
| `check` / `card` の実行が途切れた | もう一度実行する（状態を持ちません） |
| `remediate` の試行記録が残っている | `.specode/remediate.json` は自動修復の試行回数の記録です。回数をリセットしたいときだけ削除します |
| 古い `.specode/*.json` が警告になる | `specode gc` を実行すると、消してよいものと実行し直すべきものを一覧します |
| evidence の記録が古い | 最新のコミットで `specode evidence -- <コマンド>` を記録し直します |

状態ファイルが壊れて読めない場合も、specode は中身を消さずにエラーで止まります。ファイルを自分で削除するか、正しい JSON に直してから再実行してください。

## よくある質問

### Q. 表示が英語のままです

OS の言語設定が英語になっている可能性があります。次のどちらかで日本語にできます。

- 自分のターミナルだけ: `export SPECODE_LANG=ja`
- チーム全員と PR のコメント: `specode.yaml` に `language: ja` を書く

詳しくは [設定リファレンスの language](./configuration.md#language表示する言語) を参照してください。

### Q. 一部のメッセージが英語のままです

日本語で表示されるのは、`init`、`lock`、`check`、`card`、`ci`、ヘルプ、`check` が報告する違反、
設定・git・コマンドの使い方のエラーです。`mutate`、`evidence`、`audit`、`remediate`、`learn`、`gc` のメッセージも日本語で表示されます。
違反のコード（`ESCAPE_HATCH` など）と `--json` の出力は、機械で読み取るためのものなので、日本語にはなりません。

### Q. 合格したのに、さっき書いた `any` が検出されません

コミットしたあとに `specode check`（`--base` なし）を実行していませんか。
`--base` を付けないと、**まだコミットしていない変更** だけを調べます。コミット済みの変更は、
`specode check --base main` で調べてください。

### Q. 既存のコードにある `any` が大量に指摘されないか心配です

指摘されません。抜け道の検出は **今回追加した行だけ** が対象です。既存のコードはそのままで導入できます。

### Q. 文字列やコメントの中の `any` も検出されますか

されません。`"do not use : any"` のような文字列や、普通のコメントは区別しています。
ただし、`@ts-ignore` や `eslint-disable` のように、コメントとして書いて効果を持つものは検出します。

### Q. 新しいテストファイルを追加しましたが、何も言われません

新しいファイルはロックに入っていないので、守られていません。`specode lock` を実行して、ロックに加えてください。

### Q. CI で `REF_NOT_FOUND` になります

`actions/checkout` の `fetch-depth` が足りず、比較に使うコミットが取得されていないことが多いです。
`fetch-depth: 0` を指定してください（[GitHub Actions で使う](./github-actions.md#自分でワークフローを書く場合)）。

### Q. AI の API キーがないと使えませんか

使えます。AI を使うのは Decision Card の説明文、`audit`、`remediate` だけです。`check` は AI もネットワークも使いません。
キーがない、エラー、タイムアウトのときは、AI を使わない出力に自動で切り替わります。

### Q. AI の料金が心配です

`specode.yaml` の `llm.maxCostUsdPerRun` で、1回の実行の上限を決められます（既定は1米ドル）。
`0` にすると AI を一切使いません（[設定リファレンス](./configuration.md#llmai-の使用量の上限)）。

### Q. AI が勝手にテストを書き換えて、検査をすり抜けることはありませんか

できません。仕様ファイルやロックファイルの変更は必ず違反になり、人間の承認（`spec-change-approved`）が必要です。
自動修復（`remediate`）も、仕様ファイル、設定、ロック、ワークフローを変える修正を必ず断ります。

### Q. Decision Card の通知が来ません

自動修復の作業中（`in_progress`）や、前回と同じ状態のときは、カードを編集するだけなので通知されません。
「合格した」か「人の対応が必要」に変わったときだけ通知されます（[通知のタイミング](./github-actions.md#decision-card-が通知されるタイミング)）。

### Q. 一時的に止めたいです

`specode.yaml` の `mode` を `observe` にしてください。違反は報告されますが、止まらなくなります。
ただし、`specode.yaml` 自体の変更も PR では承認が必要です。

### Q. やめたいときは？

[使い方ガイドの「一時停止とアンインストール」](./guide.md#一時停止とアンインストール) を参照してください。specode は関連ファイルを消すだけで取り除けます。
