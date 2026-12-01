# specode

日本語 | [English](./README.en.md)

> テストや型などの「仕様」が、いつの間にか弱められていないかを自動で見張る道具です。

開発を急いでいると、つい次のような「その場しのぎ」をしてしまいがちです。

- テストが通らないので、テストのほうを書き換えて通してしまう
- 型エラーを消すために `any` や `@ts-ignore` を書いてしまう
- 失敗するテストに `.skip` を付けて、実行されないようにしてしまう

AI にコードを書かせると、こうした変更はさらに増えます。しかも、レビューで見落とされがちです。
**specode は、こうした変更を毎回同じ基準で見つけ、「どこが」「なぜ問題で」「どう直せばよいか」を日本語で教えてくれます。**

```text
✖ specode check — 1 件の違反（tier1、15ms）

✖ ESCAPE_HATCH  src/price.ts:5
  コード: export function discount(price: any) {
  検出: 抜け道 `: any` が src/price.ts に追加されました
  理由: 型チェックが弱まり、仕様では見つけられないバグが隠れます。
  直し方: チェックを回避せず、値に正確な型を付けてください（または `unknown` にしてから型を絞り込んでください）。
```

```mermaid
flowchart LR
  dev["開発者 / AI エージェント"] -->|コードを変更| local["specode check<br/>手元で0.2秒以内"]
  local -->|合格| pr["PR を作成"]
  local -->|問題あり| dev
  pr --> ci["GitHub Actions で<br/>自動検査"]
  ci --> card["結果を PR に<br/>コメント"]
  card -->|問題なし| merge["レビューしてマージ"]
  card -->|対応が必要| dev
```

## 主な機能

| 機能 | 何をするか |
| --- | --- |
| **仕様のロック** | テストファイルなどの中身を記録しておき、黙って変更・削除されたり、テストが減ったりしたら知らせます |
| **抜け道の検出** | `any`、`@ts-ignore`、`eslint-disable`、`.skip(` などを見つけます。調べるのは **今回追加した行だけ** なので、すでに動いているプロジェクトにもすぐ入れられます |
| **Decision Card** | 検査の結果を、PR に1件のコメントとしてまとめます。レビューする人が30秒ほどで要点をつかめます |
| **重要度の判定** | 変更したファイルを、重要度に応じて3段階（tier2 / tier1 / tier0）に分けます |

`specode check` はふつう0.2秒以内に終わり、ネットワークも AI も使いません。
AI を使う機能はおまけで、API キーがなくても specode は問題なく動きます。

## はじめかた

**必要なもの**: Node.js 22 以降と git

```bash
# インストール（パッケージ名は specode、コマンド名は specode）
npm i -g specode

# git リポジトリの中で、specode を導入する
specode init

# 変更を検査する
specode check
```

`specode init` は、プロジェクトの中身を見て、次のどちらかの始め方を選びます。

| プロジェクト | 始め方 |
| --- | --- |
| これから作る | 最初から、違反があれば止める（`enforce`） |
| すでにある | まずは報告だけで、止めない（`observe`） |

はじめての人は、10分で終わる [チュートリアル](./docs/ja/getting-started.md) で一通り試してみるのがおすすめです。

## 表示を日本語にする

OS の言語設定が日本語（`LANG=ja_JP.UTF-8` など）なら、自動で日本語になります。
チーム全員と、PR にコメントされる Decision Card も日本語にしたいときは、`specode.yaml` に1行足します。

```yaml
language: ja
```

一時的に切り替えたいときは、環境変数 `SPECODE_LANG=ja`（英語なら `en`）を使います。これが最も優先されます。
違反の種類を表すコード（`ESCAPE_HATCH` など）と、`--json` の出力は、どの言語でも英語のままです。

> 日本語で表示されるのは、`init`、`lock`、`check`、`card`、`ci`、ヘルプ、`check` が報告する違反、
> 設定・git・コマンドの使い方のエラーです。`mutate` や `audit` などの重い検証のメッセージも日本語です。

## ドキュメント

| ドキュメント | 内容 |
| --- | --- |
| [1. 考え方と用語](./docs/ja/concepts.md) | specode が何を守るのか、用語の意味 |
| [2. はじめての specode](./docs/ja/getting-started.md) | サンプルを使って、違反を見つけて直すまでを試すチュートリアル |
| [3. 使い方ガイド](./docs/ja/guide.md) | 既存プロジェクトへの入れ方、毎日の使い方、仕様を変えるときの手順 |
| [4. GitHub Actions で使う](./docs/ja/github-actions.md) | PR ごとの自動検査と、Decision Card のコメント |
| [5. 重い検証（Deep Path）](./docs/ja/deep-path.md) | テストの強さの確認、別の AI による点検、自動修復 |
| [6. 設定リファレンス](./docs/ja/configuration.md) | `specode.yaml` の全項目 |
| [7. 困ったとき](./docs/ja/troubleshooting.md) | エラーの直し方と、よくある質問 |
| [8. 他のツールとの併用](./docs/ja/integrations.md) | エージェント、リンター、SDD ツール、GitHub 以外の CI との連携 |

## よく使うコマンド

| コマンド | 何をするか |
| --- | --- |
| `specode init` | 設定ファイル `specode.yaml` を作り、仕様ファイルをロックする |
| `specode check` | まだコミットしていない変更を検査する |
| `specode check --base main` | `main` から分かれたあとのコミットを検査する（PR を出す前に） |
| `specode lock --reason "理由"` | 仕様を意図して変えたときに、ロックを作り直す |
| `specode card --base main` | PR にコメントされる Decision Card を手元で作る |
| `specode stats` | specode の効果をまとめる（ロック更新の履歴、テスト数が減ったロック更新、状態ファイルの件数） |
| `specode describe` | コードから仕様の文書や、リポジトリ全体の概要を作る（書き込みはしない） |
| `specode impact` | 変更したファイルを import している側を洗い出し、影響範囲を出す |
| `specode init --with-hooks` | Claude Code の Stop フックを入れ、エージェントが作業を終えるたびに検査する |
| `specode init --with-instructions` | AGENTS.md などの指示ファイルにガードレールを追記し、Devin・Cursor・Codex・Gemini などのエージェントにも守らせる |
| `specode --help` | コマンドとオプションの一覧を表示する |
| `specode help <command>` | コマンド1つ分のオプションと使用例を表示する（綴りを間違えたときは最も近い名前を提案します） |

すべてのコマンドは [使い方ガイドのコマンド一覧](./docs/ja/guide.md#コマンド一覧) にあります。
`--json` を付けると、AI エージェントやスクリプトが読みやすい JSON で出力します。

## 設計の方針

- **軽い**: 実行時に必要なライブラリは `zod`、`yaml`、`picomatch` の3つだけです。
- **毎回同じ結果**: 同じ入力なら、必ず同じ結果になります。AI が使えないときも、自動で通常の出力に切り替わります。
- **安全**: git はシェルを通さずに実行し、外から受け取ったデータはすべて検証してから使います。

開発に参加したい人は、[CONTRIBUTING.md](./CONTRIBUTING.md) と [AGENTS.md](./AGENTS.md) を読んでください。

## やめたいとき

- **一時的に止める**: `specode.yaml` の `mode` を `observe` にします。違反は報告されますが、止まらなくなります。
- **取り除く**: `specode.yaml`、`.specode.lock.json`、`.specode/`、`.github/workflows/specode*.yml`、
  `.agents/skills/specode-*` を削除します。specode がプロジェクトに残すのはこれだけです。

## ライセンス

MIT。詳しくは [LICENSE](./LICENSE) を参照してください。
