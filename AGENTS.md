# AGENTS.md

specode — 軽量で決定的な Code as Spec ハーネスの CLI + GitHub Action。
このファイルはエンジニアリング索引として最小限に保つ。作業前に下記の該当ファイルを読むこと。

## 必読（コードを変更するとき）

- [CONTRIBUTING.md](./CONTRIBUTING.md) — 不変条件（ランタイム依存3つ・純粋な `src/domain/`・エスケープハッチ禁止・`git` は `execFile` 経由・外部入力は Zod 検証・新たな依存を足さず Node 22+ の標準機能を使う）、spec ファーストのワークフロー、検証コマンド、リポジトリ構成、PR チェックリスト
- [.agents/skills/](./.agents/skills/) — specode 管理下での変更手順（specode-frame → specode-spec → specode-impl → specode-audit）

## ドキュメント索引（実装前に該当ページを読む）

| 作業 | 読むファイル |
| --- | --- |
| ドキュメント全体の目次・読む順序 | [docs/ja/README.md](./docs/ja/README.md) |
| 概念・用語（Spec Lock / 抜け道 / Decision Card / Tier） | [docs/ja/concepts.md](./docs/ja/concepts.md) |
| チュートリアル・導入手順 | [docs/ja/getting-started.md](./docs/ja/getting-started.md) |
| `check`・`lock`・`card`・`hook`・コマンド一覧 | [docs/ja/guide.md](./docs/ja/guide.md) |
| `ci`・Decision Card・ワークフロー | [docs/ja/github-actions.md](./docs/ja/github-actions.md) |
| `evidence`・`mutate`・`audit`・`remediate`・`learn`・`describe`・`impact`・`gc` | [docs/ja/deep-path.md](./docs/ja/deep-path.md) |
| `specode.yaml` の項目を追加・変更する | [docs/ja/configuration.md](./docs/ja/configuration.md) |
| エラーコード・終了コード | [docs/ja/troubleshooting.md](./docs/ja/troubleshooting.md) |
| エージェント・リンター・SDD・他 CI との併用 | [docs/ja/integrations.md](./docs/ja/integrations.md) |
| 検出性能・レイテンシ | [docs/benchmarks.md](./docs/benchmarks.md) |
| 製品概要・さらに細かい挙動 | [README.md](./README.md)（日本語）・[README.en.md](./README.en.md)（英語） |
| セキュリティ方針・脆弱性の報告 | [SECURITY.md](./SECURITY.md) |

## CONTRIBUTING.md にも載っていない約束事

- **Git**: Conventional Commits、1コミットを1つの論理的な変更に保つ、`main` へは PR のみ（直 push 禁止）。PR 前に CONTRIBUTING.md の検証スイートをすべて実行し、エラーと警告がゼロであることを確認する。ローカルフックを弱めたり `--no-verify` で回避したりしない（フックファイル自体はリポジトリの配布対象外）。
- **日本語文章**: `.md` / `.txt` の新規・修正、コミットメッセージ、`gh` の投稿本文、依頼された日本語の本文は `yomiyasu` スキルで推敲し、`yomiyasu_lint.py` / `yomiyasu_check.py run` で検査してから確定する（lint の指摘が残るとコミット・投稿がブロックされることがある）。
- **秘密情報**: API キー・トークン・秘密鍵・`.env`・証明書をどの Git にも置かない・コミットしない。
- **公開 Git**: 公開用への反映は `scripts/export-public-release.mjs` のフィルタ済みスナップショットのみ（`--mirror` / `--all` push 禁止）。公開前に `npm run check:public-hygiene` を実行。pre-push 検査は `npm run hooks:install` で有効化。内部メモは `private/` へ（公開 Git には出さない）。
- **エラー・CLI 規約**: 機械可読コード + `path:line`（POSIX 区切り）+ Why + 単一アクションの Fix + `--json`（`check` / `lock` / `card`）。
- **Additive-only**: `specode.yaml` の新規フィールドはすべて省略可能（既定値あり）。v0.1.0 の最小設定が無修正・警告ゼロで動くことを回帰テストで保証する。
- **サイズとスコープ**: ソースファイルは250行未満を目標。tree-sitter の AST グラフと Web ダッシュボードは実装しない。

> このファイルは `specPaths` のロック対象（tier2）です。変更したら `specode lock --reason "<理由>"` で再ロックし、PR で `spec-change-approved` の承認を受けてください。`specode.yaml`・`.specode.lock.json`・`.github/**` などのガバナンスファイルの変更にも同じ承認が必要です。
