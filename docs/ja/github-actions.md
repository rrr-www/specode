# 4. GitHub Actions で使う

[目次へ戻る](./README.md) | 前: [3. 使い方ガイド](./guide.md) | 次: [5. 重い検証（Deep Path）](./deep-path.md)

PR を出すたびに specode を自動で動かし、結果を **Decision Card** として PR にコメントする設定です。
GitHub Actions は、GitHub に用意されている自動実行の仕組みです。

```mermaid
flowchart LR
  push["PR を作成・更新"] --> gha["GitHub Actions が起動"]
  gha --> ci["specode ci"]
  ci --> check["検査"]
  check --> card["Decision Card を作成"]
  card --> comment["PR にコメント<br/>（いつも1件だけ）"]
  check --> status["チェックの成否<br/>（緑 / 赤）"]
```

## 基本の設定（3ステップ）

### ステップ1: ワークフローファイルを作る

初めて導入するときに、`--with-ci` を一緒に付けます。

```bash
specode init --greenfield --with-ci    # 既存プロジェクトなら --brownfield --with-ci
```

`specode.yaml` などと一緒に `.github/workflows/specode.yml` が作られます。

すでに `specode init` を済ませている場合、もう一度 `init` を実行すると `CONFIG_EXISTS` で止まります
（設定ファイルを勝手に上書きしないためです）。その場合は、下の
[自分でワークフローを書く場合](#自分でワークフローを書く場合) の例を `.github/workflows/specode.yml` として保存してください。
`--force` を付けると設定ファイルとロックファイルまで作り直されるので、おすすめしません。

### ステップ2: コミットして push する

```bash
git add .github/workflows/specode.yml
git commit -m "ci: add specode workflow"
git push
```

### ステップ3: PR を出して確かめる

PR を作ると「specode」というチェックが動き、終わると PR に Decision Card がコメントされます。

> ワークフローファイルの追加は specode の約束事（ガバナンス）の変更です。この PR 自体は
> 違反として報告されるので、内容を確認したうえで `spec-change-approved` ラベルを付けてください。

## 自分でワークフローを書く場合

生成されたファイルを使わずに書く場合は、次の3点を守ってください。

| 項目 | 設定 | 理由 |
| --- | --- | --- |
| 履歴の取得 | `actions/checkout` に `fetch-depth: 0` | 比較の基準になるコミットが必要なため |
| 権限 | `contents: read`、`issues: write`、`pull-requests: write` | ラベルを読み、カードをコメントするため |
| 起動のきっかけ | `pull_request` の `opened`、`synchronize`、`reopened`、`labeled`、`unlabeled` | ラベルを付け外ししたときにも判定し直すため |

最小の例です。

```yaml
name: specode
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]
permissions:
  contents: read
  issues: write
  pull-requests: write
jobs:
  specode:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: specode ci
        id: specode
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: npx -y specode@latest ci
```

## カードを日本語にする

GitHub Actions の実行環境は英語に設定されているため、そのままでは Decision Card が英語でコメントされます。
`specode.yaml` に次の1行を足すと、PR のコメントも日本語になります。

```yaml
language: ja
```

`specode.yaml` の変更はガバナンスの変更なので、この PR には `spec-change-approved` ラベルが必要です。

## AI による説明を加える（任意）

API キーを設定すると、Decision Card に AI がコードの変更内容を説明した文章が加わります。
設定しなくても、カードは問題なく作られます。

1. GitHub のリポジトリで **Settings → Secrets and variables → Actions** を開く。
2. **Secrets** に `SPECODE_LLM_API_KEY` を登録する。
3. 必要なら **Variables** に `SPECODE_LLM_MODEL`（モデル名）と `SPECODE_LLM_BASE_URL`（API の URL）を登録する。

OpenAI 互換の API と Anthropic の API に対応しています。エラーやタイムアウト（15秒）が起きても、
AI なしのカードに自動で切り替わるので、CI が止まることはありません。使う量の上限は
[設定リファレンスの llm](./configuration.md#llmai-の使用量の上限) で決められます。

AI が挙げた仕様の変更ごとに、specode は対応するテストが本当にあるかを機械的に確かめます。
AI が示したテスト（`tests/specs/x.spec.ts:18` や `tests/test_x.py::test_name` の形）が、
仕様ファイルかテストファイルとして実在し、行番号もファイルの範囲内なら `[✅ テストあり]` が付きます。
見つからなければ `[⚠️ テストが見つかりません]`、テストが示されていなければ `[🧪 テストなし]` が付き、
「人の確認が必要な点」に「テストで確かめられていない仕様の変更: N 件」と表示されます。

## Decision Card が通知されるタイミング

カードは PR にいつも1件だけです。GitHub はコメントを **編集したときには通知せず**、**新しく投稿したときだけ通知** します。
specode はこれを利用して、本当に見てほしいときだけ通知します。

| 状態 | どんなとき | コメントの扱い |
| --- | --- | --- |
| `ready`（準備完了） | 検査に合格した | 状態が変わったときは、古いカードを消して新しく投稿（通知あり） |
| `needs_human`（要対応） | 不合格で、自動ではもう直せない | 同上 |
| `in_progress`（修復中） | 不合格だが、自動修復がまだ作業中 | 既存のカードを編集するだけ（通知なし） |

同じ状態が続くときは、カードを編集するだけなので通知は届きません。

```mermaid
stateDiagram-v2
  [*] --> in_progress: 不合格・自動修復が作業中
  [*] --> needs_human: 不合格・自動では直せない
  [*] --> ready: 合格
  in_progress --> in_progress: 編集のみ（通知なし）
  in_progress --> ready: 投稿し直す（通知）
  in_progress --> needs_human: 投稿し直す（通知）
  needs_human --> ready: 投稿し直す（通知）
  ready --> needs_human: 投稿し直す（通知）
  ready --> ready: 編集のみ（通知なし）
  needs_human --> needs_human: 編集のみ（通知なし）
  ready --> in_progress: 編集のみ（通知なし）
  needs_human --> in_progress: 編集のみ（通知なし）
```

自動修復（[5. Deep Path](./deep-path.md#remediate違反を-ai-に直させる)）を使っていなければ、不合格はすべて `needs_human` として通知されます。

### コメントできないとき

フォークした別リポジトリからの PR では、権限の都合でコメントできないことがあります。
このときもチェックの合否は変わらず、カードは Actions の実行結果ページ（ジョブサマリー）に表示されます。

## 結果を後のステップで使う

`specode ci` は結果を次の名前で出力します。後のステップから `steps.specode.outputs.<名前>` で参照できます。

| 名前 | 内容 |
| --- | --- |
| `ok` | 合格なら `true` |
| `tier` | 重要度（`tier0` / `tier1` / `tier2`） |
| `verdict` | 判定（`pass` / `observe` / `stale` / `fail` / `stuck`） |
| `violations` | 違反の数（承認済みを含む） |
| `automerge` | tier0 の自動マージ条件を満たせば `true` |

例: `tier2` の変更があったら、別のレビューを依頼するステップを動かす。

```yaml
      - name: request extra review
        if: steps.specode.outputs.tier == 'tier2'
        run: echo "重要なファイルが変更されました"
```

## もっと使いこなす（任意）

ここから先は、運用に慣れてから必要に応じて設定してください。

### マージの必須条件にする

`specode.yaml` に次を書くと、コミットに `specode/verify` という検査結果を付けます。

```yaml
ci:
  commitStatus: true
```

ワークフローの `permissions:` に `statuses: write` を追加してください（自動生成のワークフローには入っていません）。
そのうえで、GitHub のブランチ保護ルールで `specode/verify` を必須にすると、検査に合格していないコミットはマージできなくなります。

> **`codespec` からの移行。** チェックアウトに `codespec.yaml`・`.codespec.lock.json`・`.codespec/` が残っている間は、`specode ci` が旧 `codespec/verify` も併せて投稿するので、どちらの名前の必須チェックにも結果が届きます。ブランチ保護で `codespec/verify` が必須のままなら、先にその必須設定を外してから旧ファイルを消す PR をマージしてください。旧ファイルがなくなった時点で旧コンテキストの投稿は止まるため、必須のままだと `pending` のままマージが待たされます。

### 自動化をまとめて入れる（factory）

```bash
specode init --greenfield --factory
```

次の3つのワークフローが追加されます。`--with-ci` と同じく初回の `init` に付けるオプションです。
導入済みのリポジトリでは、[src/templates/](../../src/templates) の `.yml` ファイルをコピーしてください。

| ファイル | 役割 |
| --- | --- |
| `specode-merge-queue.yml` | マージキューを使うとき、キューに入ったコミットを検査する |
| `specode-tier0-automerge.yml` | 文書だけの変更など、`tier0` で問題のない PR を自動でマージする |
| `specode-maintenance.yml` | 毎週月曜に設定の掃除（`gc`）と再発防止案の作成（`learn`）を実行する |

`--factory` は `specode.yaml` に `factory.tier0AutoMerge: true` を書き込みます。自動マージは、
変更がすべて `tier0` で違反がゼロのときだけ予約されます。このワークフローが予約したものと、手動で
有効にしたものとを区別できないため、`tier0` 以外の PR は自動マージを予約せず手動でマージしてください。
`factory.tier0AutoMerge: false` は新しい予約を止めるだけで、残っている古い予約の解除は続きます。

```mermaid
sequenceDiagram
  actor Dev as PR の作成者
  participant CI as specode ci
  participant AM as specode-tier0-automerge
  participant GH as GitHub
  Dev->>GH: コミット A を push
  CI->>GH: 古い予約を解除
  CI->>GH: A を検査 → tier0・違反ゼロ
  AM->>GH: A の SHA に限定して自動マージを予約
  Dev->>GH: コミット B を push
  CI->>GH: A の予約を解除（古くなったため）
  Note over GH: B は A の検査ではマージされない
```

書き込み権限を持つ人が push しても、GitHub は予約済みの自動マージを解除しません。そこで同じ `specode ci`
の実行が（生成されたステップの `SPECODE_AUTOMERGE_DISARM=on` により）予約を解除します。予約の状態を検証済みの
API 呼び出しで読み取り、PR の先頭がその実行の対象と一致し、かつ予約がイベントより前に行われた「古い予約」に
限って解除します。古い実行を再実行しても、新しい実行が行った予約は消えません。解除は1回だけ、差分の検査より
先に `specode ci` の内部で行われます（チェックアウト前の別ステップではありません。ジョブが終わるまでマージは
待つので、この実行順序を支えるのは必須チェックです）。解除はゲートの結果にかかわらず毎回のイベントで行われ、
結果は `automerge_disarm` ステップ出力（`ci --json` では `autoMergeDisarm`）に出ます。後続ステップがこの出力を
確認し、同一リポジトリの PR が確定した状態（`disarmed`、`unarmed`、`head_moved`、`fresh`）に達しなければ必須
チェックを失敗させるため、クラッシュや API の拒否・失敗があっても古い予約のままマージされることはありません。

> 前提: ブランチ保護で `specode`（`specode` ワークフローのジョブ、または `ci.commitStatus: true` のときの
> `specode/verify`）と `specode-tier0-automerge` の両方を必須にしてください（生成されるジョブの `name:` が
> このチェック名をそのまま報告します）。`specode` のチェックはこのジョブとは独立しており、`tier0` 以外の
> 変更でも成功するため、`specode` だけではこのジョブの完了を待たずに、古い予約のままマージされるおそれが
> あります。フォークからの PR では `GITHUB_TOKEN` が読み取り専用になります。その場合は自動マージ関連の
> API 呼び出しを行わず（`automerge_disarm` は `fork`）、予約ステップと解除の確認も飛ばすため、必須チェックが
> 失敗せず、手動マージも妨げません。判定は `head.repo.full_name` とワークフローのリポジトリの比較なので、
> リポジトリ自体がフォークでも、その中のブランチ同士の PR では解除が実行されます。マージキューを
> 使う場合、どちらのジョブもキューでは実行されません（`merge_group` イベントは `specode-merge-queue`
> ワークフローが処理します）。代わりに `specode/verify` のコミットステータスを必須にしてください。
> `ci.commitStatus: true` を有効にし、両方のワークフローに `statuses: write` を付与してください。
> `specode/verify` も解除ジョブを待たないため、キュー利用時は更新された PR が予約の解除前にキューへ
> 入ったりマージされたりしない構成になっているか確認してください。

> すでにあるワークフローを更新するとき、`init --factory --force` は使わないでください。
> `--force` は `specode.yaml` とロックファイルも作り直してしまいます。

### 古い bot のコメントを片付ける

```bash
specode resolve-threads --repo owner/repo --pr 123
```

コードが変わって古くなった bot のレビューコメントを、自動で「解決済み」にします。CI で使うことを想定しており、
トークンは環境変数 `GITHUB_TOKEN` から読みます。

## 関連する環境変数

| 変数 | 用途 |
| --- | --- |
| `GITHUB_TOKEN` | GitHub API を使うためのトークン（Actions では自動で用意されます） |
| `SPECODE_CI_COMMENT=off` | コメントせず、合否の判定だけをする |
| `SPECODE_CI_STATUS=off` | `specode/verify` の投稿だけを止める |
| `SPECODE_BOT_LOGIN` | 別のトークンで投稿するときの、投稿者のアカウント名（既定は `github-actions[bot]`） |
| `SPECODE_FORGE=none` | フォージへの送信を一切しない。`forge: none` の設定を上書きせず一時的に使うときに（`forge` は[設定リファレンス](./configuration.md#forge結果を送る先のフォージ)を参照） |

さらに細かい挙動（API エラー時の警告コード、マージキューでの承認の扱いなど）は、英語の [README](../../README.en.md#github-action) を参照してください。

## GitHub 以外の CI で使う

`specode ci` のコメントやコミットステータスは GitHub の API だけを使います。
ほかの CI（GitLab、Bitbucket、Jenkins など）では `specode.yaml` に `forge: none` を書くか、環境変数 `SPECODE_FORGE=none` を付けて実行します。

```yaml
# GitLab CI の例
specode:
  script: specode ci --base "origin/$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
  variables:
    SPECODE_FORGE: none
```

同じ検査がそのまま動き、Decision Card は標準出力（ジョブログ）に出ます。合否はいつもどおり終了コードで返るので、ジョブを必須にすればゲートになります。
