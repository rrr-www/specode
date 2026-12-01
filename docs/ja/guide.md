# 3. 使い方ガイド

[目次へ戻る](./README.md) | 前: [2. はじめての specode](./getting-started.md) | 次: [4. GitHub Actions で使う](./github-actions.md)

チュートリアルを終えた人向けに、実際のプロジェクトで specode を使うときの手順をまとめます。

```mermaid
flowchart LR
  dev["開発者 / AI エージェント"] -->|コード変更| local["specode check<br/>手元・0.2秒以内"]
  local -->|合格| pr["PR を作成"]
  local -->|違反| dev
  pr --> ci["specode ci<br/>GitHub Actions"]
  ci --> card["Decision Card<br/>PR に1件だけ"]
  card -->|準備完了| merge["レビューしてマージ"]
  card -->|要対応| dev
```

## 目次

- [導入のしかたを選ぶ](#導入のしかたを選ぶ)
- [既存プロジェクトに入れる](#既存プロジェクトに入れる)
- [check を使い分ける](#check-を使い分ける)
- [仕様を変えるとき](#仕様を変えるとき)
- [Decision Card を手元で見る](#decision-card-を手元で見る)
- [AI エージェントと使う](#ai-エージェントと使う)
- [コマンド一覧](#コマンド一覧)
- [一時停止とアンインストール](#一時停止とアンインストール)

## 導入のしかたを選ぶ

| プロジェクト | コマンド | 始まりのモード | 向いている場面 |
| --- | --- | --- | --- |
| これから作る | `specode init --greenfield` | `enforce`（違反で止める） | 最初からルールを守らせたい |
| すでにある | `specode init --brownfield` | `observe`（報告だけ） | まずは様子を見たい |

どちらも付けずに `specode init` とすると、フォルダの中身から自動で判断します。

導入したら、`specode.yaml` に `language: ja` を足しておくのがおすすめです。
チーム全員の画面と、PR にコメントされる Decision Card が日本語になります（[設定リファレンスの language](./configuration.md#language表示する言語)）。

> `observe` でも、`specode.yaml`、`.specode.lock.json`、`.github/workflows/`、`.github/actions/`、`action.yml`、`CODEOWNERS` の変更だけは常に止めます。
> specode の約束事そのものを、黙って変えられないようにするためです。
> ただし対象は Git の差分に載った変更だけなので、新しく作ったファイルは `git add` でステージするかコミットするまで、違反としては検出されません。

## 既存プロジェクトに入れる

すでに動いているプロジェクトに入れるときは、いきなり止めずに段階的に進めると安全です。

```bash
specode init --brownfield
specode check
```

`init --brownfield` は `src/` や `tests/` などの構成を自動で見つけて、設定ファイルを作ります。
作られた `specode.yaml` の `specPaths`（守るファイル）が意図どおりかを確認してください。

### おすすめの進め方

```mermaid
flowchart LR
  s1["1. observe で導入"] --> s2["2. 指摘の傾向を見る"]
  s2 --> s3["3. 守る範囲を絞る"]
  s3 --> s4["4. enforce に切り替え"]
  s4 --> s5["5. 守る範囲を広げる"]
```

1. **observe で導入する**: 違反が出ても止まらないので、既存の CI に影響しません。
2. **指摘の傾向を見る**: しばらく PR を出し、どんな指摘が出るかを確かめます。
3. **守る範囲を絞る**: `specPaths` を、まずは一番大事なモジュールのテストだけにします（例: `tests/billing/**`）。
4. **enforce に切り替える**: `specode.yaml` の `mode` を `enforce` にします。
5. **守る範囲を広げる**: `specPaths` に追加するたびに `specode lock` を実行します。

抜け道の検出は **今回追加した行だけ** が対象です。既存のコードに `any` が100個あっても指摘されず、
101個目を足したときだけ止まります。古いコードを先に直す必要はありません。

## check を使い分ける

| コマンド | 調べる範囲 | 使う場面 |
| --- | --- | --- |
| `specode check` | まだコミットしていない変更（新しいファイルを含む） | 作業の途中で、こまめに |
| `specode check --base main` | `main` から分かれたあとのコミット | PR を出す前 |
| `specode check --all` | 上に加えて、import の禁止ルール（`boundaries`）をリポジトリ全体に適用 | ルールを追加したとき |

どの場合も、仕様ファイルがロックと一致しているかは毎回確かめます。

`check` が調べることは、次の順番です。

```mermaid
flowchart LR
  diff["変更を集める"] --> tier["重要度（Tier）を判定"]
  tier --> hatch["抜け道を探す<br/>追加行だけ"]
  hatch --> lock["ロックと照合"]
  lock --> more["import ルール・<br/>実行証跡（設定時）"]
  more --> sha["コミットの確認"]
  sha --> out{"違反は?"}
  out -->|なし| ok["合格（終了コード 0）"]
  out -->|あり| ng["不合格（終了コード 1）<br/>observe なら 0"]
```

### 終了コード

スクリプトや CI から使うときは、終了コードで結果を判断できます。

| 終了コード | 意味 |
| --- | --- |
| `0` | 合格（または `observe` モード） |
| `1` | 違反あり |
| `2` | コマンドの使い方や設定、git の操作などでエラー |

### 機械向けの出力（`--json`）

`--json` を付けると、結果を JSON で出力します。AI エージェントや自作のスクリプトから使うときに便利です。

```bash
specode check --base main --json
```

エラーのときも同じ形で返ってくるので、`code`（何が起きたか）、`why`（理由）、`fix`（直し方）を読めば次の操作を決められます。
`--json` の出力は、スクリプトや AI が安定して読めるよう、言語の設定にかかわらず英語のままです。

### SARIF 出力（`--format sarif`）

`--format sarif` を付けると、結果を SARIF 2.1.0 で出力します。GitHub code scanning や SARIF ビューアなど、標準規格を読めるツールにそのまま渡せます。

```bash
specode check --base main --format sarif > results.sarif
```

違反 1 件が SARIF の result 1 件に対応し、`ruleId` は specode のエラーコード、承認済みの違反は `warning`、それ以外は `error` のレベルになります。`--format json` は `--json` と同じ出力で、明示した `--format` は `--json` より優先されます。

```json
{
  "version": 1,
  "command": "check",
  "ok": false,
  "violations": [],
  "error": "git diff failed: fatal: ambiguous argument 'main...HEAD': ...",
  "code": "REF_NOT_FOUND",
  "why": "The base ref to diff against does not exist in this clone.",
  "fix": "Pass an existing ref with --base (e.g. `--base origin/main`); in CI fetch full history with `fetch-depth: 0`."
}
```

## 仕様を変えるとき

テストを直したい、仕様を追加したい、というときの手順です。

1. 仕様ファイル（テストや型）を修正する。
2. ロックを作り直す。理由は後から読む人のために、具体的に書きます。

   ```bash
   specode lock --reason "支払い期限を30日から45日に変更"
   ```

3. コミットして PR を出す。
4. レビュアーが変更を確認し、PR に `spec-change-approved` ラベルを付ける。

手元で「承認された場合」の結果を確かめるには、`--allow-spec-change` を付けます。

```bash
specode check --base main --allow-spec-change
```

```mermaid
sequenceDiagram
  actor Dev as 開発者
  participant Repo as リポジトリ
  participant CI as specode ci
  actor Rev as レビュアー
  Dev->>Repo: 仕様ファイルを修正
  Dev->>Repo: specode lock --reason "理由"
  Dev->>CI: PR を push
  CI-->>Rev: 仕様の変更をカードに表示
  Rev->>CI: spec-change-approved ラベルを付ける
  CI-->>Rev: 「承認済み」として再判定し、合格
```

承認された違反は、消えずに「acknowledged（承認済み）」として表示されます。何が変わったのかを、あとからでも確認できます。

> 新しいテストファイルを足したときも、`specode lock` でロックに加えてください。
> ロックに入れるまで、そのファイルの書き換えや削除は検出されません。新しいファイルを足しただけでは違反にならないので、忘れやすい点です。

## Decision Card を手元で見る

PR にコメントされるカードと同じものを、手元で作れます。

```bash
specode card --base main --no-llm         # 画面に表示
specode card --base main -o card.md       # ファイルに保存
```

カードには次の内容が入ります。

- 仕様の変更があったファイル
- 追加・変更された関数
- 人がよく見るべき箇所（重要度の高いファイル、違反）
- テストが追加されていない分岐や、公開している関数の削除など「気をつけたい変更」（参考情報で、違反にはなりません）
- 機械で確かめた項目の一覧

`--no-llm` は AI を使わずに作るオプションです。API キーを設定していなければ、付けなくても同じ結果になります。

## AI エージェントと使う

`specode init --with-skills`（`--greenfield` なら自動。`--no-skills` で入れない選択もできます）で、`.agents/skills/` に AI エージェント向けの手順書が4つ入ります。
Claude Code、Devin、Codex など、`SKILL.md` 形式に対応したエージェントがこれを読んで作業します。

| スキル | 役割 |
| --- | --- |
| `specode-frame` | 変更の範囲を決め、重要度（Tier）を見積もる |
| `specode-spec` | 先に仕様のテストを書き、`specode lock` を実行する |
| `specode-impl` | `specode check --json` が通るまで実装する |
| `specode-audit` | 変更を別の立場から厳しく点検する |

エージェントには `--json` の出力を読ませるのがおすすめです。`fix` の指示が具体的なので、1回で直しやすくなります。

### 作業を終えるたびに検査する（Claude Code の Stop フック）

`check` はオフラインで速いので、PR を出す前でも、エージェントが作業を終えようとするたびに実行できます。
`specode init --with-hooks` を付けると、`.claude/settings.json` に次の Stop フックを追加します。

```json
{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "npx --no-install specode hook stop || { code=$?; [ \"$code\" -eq 2 ] && exit 2; echo 'specode hook: specode is not installed or failed to run — install it (npm i -D specode or npm i -g specode)' >&2; exit \"$code\"; }" } ] } ] } }
```

- 今ある設定やほかのフックはそのまま残します。もう一度実行しても、同じフックは追加しません。
- specode が入っていない環境では、フックは黙って失敗せず「インストール方法を書いたエラー」を出します（エージェントの作業は止まりません）。
- すでに specode を入れたプロジェクトでは、`--force` を付けずに `init --with-hooks` を実行すると `.claude/settings.json` だけを更新します。`specode.yaml` とロックファイルは変わりません。以前のバージョンが書いた `npx --no-install specode hook stop` だけのコマンドも、同じコマンドで上の形に置き換わります。
- `.claude/settings.json` が JSON として読めないときは、`--force` を付けても上書きしません（警告 `CLAUDE_SETTINGS_INVALID` を出します）。
- `npx --no-install` は、プロジェクトに入れた `specode` を使います。エージェントが作業を終えるたびにダウンロードすることはありません。
- `.claude` がシンボリックリンクや、ディレクトリ以外のファイルのときは、リンク先をたどらず警告を出して設定を書きません。

`specode hook stop` の動き:

| 状況 | 終了コード | 標準エラー出力 |
| --- | --- | --- |
| 違反がない | 0 | 何も出さない |
| `check` が失敗にする違反がある（enforce のとき、またはガバナンスの違反） | 2（エージェントは作業を続ける） | 違反ごとのコード、`パス:行`、理由、直し方と、「通すために仕様ファイル・`.specode.lock.json`・`specode.yaml` を編集してはいけない」という指示 |
| `mode: observe` で、ガバナンスの違反がない | 0 | 同じ報告（止めない） |
| `stop_hook_active` が true で、止めるはずだった | 0 | 人へ引き継ぐという1行（暴走停止。自動のやり直しは1回だけ） |
| 設定のエラー（`specode.yaml` がない、git リポジトリではない など） | 0 | コードを含む1行（設定の不備でエージェントを止めない） |
| フックの名前が違う・ない | 2 | `UNEXPECTED_ARGUMENT`・`HOOK_NAME_MISSING` と理由、直し方 |

フックは Claude Code から渡される JSON を標準入力から読みます（空や不正な JSON は `{}` として扱います）。
`--cwd` がなければ、JSON の `cwd` を検査します。
`--base` がなければ `check` と同じく、まだコミットしていない変更を検査します。
`--base <ref>` を付けると、分かれたあとの変更をコミット済みかどうかにかかわらず検査します。
`specode hook stop` は共通オプションの `--json` を受け付けますが、結果は標準出力ではなく終了コードと標準エラー出力で返します（Stop フックの通知経路は標準エラー出力を経由します）。標準出力は常に空です。
終了コード 0 と標準エラー出力だけを返す通知（監視報告・人への引き継ぎ）が利用者の画面にどう届くかは呼び出し側の環境に依存し、E2E テストの範囲外です。

### フックのないエージェントにも守らせる（指示ファイルへの追記）

Devin、Cursor、Codex、Gemini、Copilot など、hook の仕組みを持たないエージェントは、リポジトリの指示ファイルを読みます。
`specode init --with-instructions` を付けると、それらのファイルにガードレールのブロックを追記します。

- あるものだけに追記します: `AGENTS.md`、`CLAUDE.md`、`GEMINI.md`、`.github/copilot-instructions.md`。
- どれもないときは `AGENTS.md` を新しく作ります（エージェント間で共有される規約のファイルです）。
- ブロックは `<!-- specode:agent-instructions:v1 -->` のマーカーで囲まれているので、再実行しても2重になりません。ブロックの中身が古いときはその場所で更新します。
- シンボリックリンクや読めないファイル、マーカーが対になっていないファイルは変更せず、警告（`AGENT_INSTRUCTIONS_REFUSED` / `AGENT_INSTRUCTIONS_INVALID`）を出します。

## コマンド一覧

| コマンド | ひとことで | 詳しく |
| --- | --- | --- |
| `specode init` | 設定ファイルを作る | このページ |
| `specode lock` | 仕様ファイルのロックを作り直す | このページ |
| `specode check` | 変更を検査する | このページ |
| `specode card` | Decision Card を作る | このページ |
| `specode ci` | CI でまとめて実行し、PR にコメントする（コメントしないときはジョブサマリーに出す） | [4. GitHub Actions](./github-actions.md) |
| `specode resolve-threads` | 古くなった bot のレビューコメントを解決済みにする | [4. GitHub Actions](./github-actions.md) |
| `specode evidence` | テストを実行した証跡を記録する | [5. Deep Path](./deep-path.md) |
| `specode mutate` | 変更した tier2 のソースファイルで、テストの強さを確かめる（仕様・テストファイルは対象外） | [5. Deep Path](./deep-path.md) |
| `specode audit` | 別の AI モデルに点検させる | [5. Deep Path](./deep-path.md) |
| `specode remediate` | 違反を AI に自動で直させる | [5. Deep Path](./deep-path.md) |
| `specode learn` | 過去の revert や hotfix から再発防止案を作る | [5. Deep Path](./deep-path.md) |
| `specode describe` | コードから仕様の文書やリポジトリの概要を作る | [5. Deep Path](./deep-path.md) |
| `specode impact` | 変更したファイルを import している側を洗い出す | [5. Deep Path](./deep-path.md) |
| `specode gc` | 使われていない設定や古いロック項目を見つける | [5. Deep Path](./deep-path.md) |
| `specode stats` | specode の効果をまとめる（ロック更新の回数、テスト数が減ったロック更新、状態ファイルの件数） | [specode stats](#specode-stats) |
| `specode hook stop` | Claude Code の Stop フックとして検査する | このページ |
| `specode help <コマンド>` | コマンド1つ分のオプションと使用例を見る（綴りの間違いには最も近い名前を提案） | `specode --help` |
| `specode completion` | シェルの補完スクリプトを出力する（bash / zsh / fish） | [specode completion](#specode-completion) |

どのコマンドでも使えるオプション（コマンドの前後どちらに書いても動きます）:

| オプション | 意味 |
| --- | --- |
| `--json` | 結果を JSON で出力する（例外: `specode hook stop` は標準出力を使わない設計なので、このフラグを付けても標準出力は空です） |
| `--config <パス>` | `specode.yaml` の場所を指定する。そのファイルのあるフォルダが基準になります |
| `--cwd <パス>` | 作業フォルダを指定する |
| `--help` / `--version` | ヘルプとバージョンを表示する |

### specode stats

git の履歴と `.specode/` の状態ファイルから、specode がこのリポジトリで何をしたかをまとめます。
読むだけのコマンドで、ネットワークにも AI にもつなぎません。

```bash
specode stats                      # 直近 200 件のロック変更をまとめる
specode stats --since "4 weeks ago" # 4週間以内に絞る
specode stats --max 50 --json      # JSON で出力する
```

- `.specode.lock.json` を変更したコミットを、HEAD から最初の親だけをたどって読みます。
- `--since` の絞り込みは Git のコミッター日時に対して行い、一覧に表示する日付は著者日時です。古いコミットをリベースしたあとでは、絞り込みの基準日より前の日付が結果に並ぶことがあります。
- コミットごとに、ロックの理由、ファイル数、テスト数（`testCount` の合計）、1つ前の版との差を表示します。
- 読み取りはすべてローカルのオブジェクトだけを使います（`GIT_NO_LAZY_FETCH=1`）。blob を省略した部分クローンでは、ローカルにない版を「未取得」として数え、リモートへ接続しません。
- テスト数が減ったロック更新は別にまとめて表示します。レビューで確認してください。
- 理由が空のロック更新、読み取れない版、削除された版も数えます。
- 自動修復、再発防止（learn）、実行証跡、ミューテーションテスト、監査の状態ファイルは件数だけを表示します。ファイルがなければ「なし」と表示します。

### specode completion

シェルの補完スクリプトを出力します。コマンド表から生成するので、そのバージョンの specode に常に対応します。

```bash
specode completion bash >> ~/.bashrc
specode completion zsh > "${fpath[1]}/_specode" && compinit
specode completion fish > ~/.config/fish/completions/specode.fish
```

## 一時停止とアンインストール

- **一時的に止める**: `specode.yaml` の `mode` を `observe` にします。報告はされますが、止まらなくなります。
- **完全に取り除く**: 次のファイルを削除します。specode はこれら以外に何も残しません。
  - `specode.yaml`
  - `.specode.lock.json`
  - `.specode/`
  - `.github/workflows/specode*.yml`
  - `.agents/skills/specode-*`
