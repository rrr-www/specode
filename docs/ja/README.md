# specode 日本語ドキュメント

[README（日本語）](../../README.md) | [README (English)](../../README.en.md)

specode の日本語ドキュメントの入り口です。目的に合わせて、次の順に読むのがおすすめです。

```mermaid
flowchart LR
  start["はじめて使う"] --> c1["1. 考え方と用語"]
  c1 --> c2["2. チュートリアル"]
  c2 --> daily["毎日の作業"]
  daily --> c3["3. 使い方ガイド"]
  daily --> c4["4. GitHub Actions"]
  daily --> c5["5. Deep Path"]
  lookup["調べたいとき"] --> c6["6. 設定リファレンス"]
  lookup --> c7["7. 困ったとき"]
  lookup --> c8["8. 他のツールとの併用"]
```

## はじめて使う人

| ドキュメント | 内容 | 目安 |
| --- | --- | --- |
| [1. specode の考え方と用語](./concepts.md) | 何を守る道具なのか、「仕様」「ロック」「抜け道」などの言葉の意味 | 5分 |
| [2. はじめての specode（チュートリアル）](./getting-started.md) | 小さなサンプルを作り、違反を見つけて直すまでを体験する | 10分 |

## 毎日の作業で使う人

| ドキュメント | 内容 |
| --- | --- |
| [3. 使い方ガイド](./guide.md) | 既存プロジェクトへの導入、`check` の使い分け、仕様を変えるときの手順、AI エージェントとの連携 |
| [4. GitHub Actions で使う](./github-actions.md) | PR ごとに自動で検査し、結果を Decision Card としてコメントする設定 |
| [5. 重い検証（Deep Path）](./deep-path.md) | 実行証跡、ミューテーションテスト、別モデル監査、自動修復、影響範囲と概要の分析 |

## 調べたいことがある人

| ドキュメント | 内容 |
| --- | --- |
| [6. 設定リファレンス](./configuration.md) | `specode.yaml` の全項目と既定値 |
| [7. 困ったとき](./troubleshooting.md) | エラーコードごとの原因と直し方、よくある質問 |
| [8. 他のツールとの併用](./integrations.md) | エージェント、リンター、SDD ツール、GitHub 以外の CI との連携 |

英語の [README](../../README.en.md) には、さらに細かい挙動（GitHub API のエラー時の動きやマージキューの詳細など）を載せています。
