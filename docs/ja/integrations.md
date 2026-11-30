# 8. 他のツールとの併用

[目次へ戻る](./README.md) | 前: [7. 困ったとき](./troubleshooting.md)

specode は「仕様を書く道具」ではなく、「仕様やテストがこっそり弱められないかを監視する層」です。
diff ベース（追加された行だけを検査）で既存コードには触れないため、すでに入っているリンターやテスト基盤を侵さずに重ねられます。
このページでは、よくあるツールとどう棲み分け・併用するかをまとめます。

## AI エージェントとの連携

| エージェント | 連携のしかた |
| --- | --- |
| Claude Code | `specode init --with-hooks` が `.claude/settings.json` に Stop フックを追記します。既存の設定は消えません。違反があるとターンの終了がブロックされ（終了コード 2）、エージェントに修正が返ります |
| Devin、Cursor、Codex、Gemini、Copilot など | `specode init --with-instructions` が `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `copilot-instructions.md` にガードレールのブロックを追記します。フック API がないエージェントにはこれが同等の仕組みです |
| そのほかのツール・スクリプト | `check --json` は安定したスキーマ（`code` / `file` / `line` / `why` / `fix`）を返すので、どのエージェントからでも消費できます |

Stop フックのコマンドは `npx --no-install` を使うので、ローカルかグローバルにインストール済みの specode が必要です。
未インストールや起動失敗のときは、インストール方法を示すエラーで可視的に失敗します（exit 0 とブロックの exit 2 だけはそのまま透過します）。

## 品質ツールとの棲み分け

| ツール | 役割 | specode との関係 |
| --- | --- | --- |
| ESLint / Semgrep | コード品質・セキュリティのスキャン | 棲み分けです。specode が見るのは「追加行に潜む抜け道」（`any` 化やテストの skip など）と「仕様ファイルの改変」だけで、一般のコード品質は任せます |
| husky / lefthook / pre-commit | コミット前のローカルゲート | 衝突しません。specode は git hook ではなくエージェント hook に載ります。`specode check` は 0.2秒以内・完全オフラインなので、pre-commit フックや Danger のルールから呼ぶこともできます |
| Stryker / PITest | 本格的なミューテーションテスト | specode の `mutate` は言語非依存の軽量版です（任意のテストコマンド、追加の依存なし）。言語ごとの高度な変異体や詳細レポートが要るなら専用ツールを併用してください |

## Spec-Driven Development ツールとの補完

仕様を書くツールとは競合しません。書かれた仕様を `specPaths` に足せば、specode がその劣化を監視します。

| ツール | 例 |
| --- | --- |
| GitHub Spec Kit | 生成された spec / plan / tasks の Markdown を `specPaths` に追加すると、実装中のこっそりした改変を検出できます |
| OpenSpec | `openspec/specs/**` を `specPaths` に追加するだけでロック対象になります |
| Kiro | `.kiro/specs/**` の EARS 要件ファイルを同様にロック対象にできます。Kiro は IDE 依存ですが、specode はエディタを選びません |

## CI・Forge との連携

| 環境 | 使い方 |
| --- | --- |
| GitHub Actions | `specode ci` が本体です。Decision Card のコメント、commit status、マージキュー・自動マージの連携に対応します（[4. GitHub Actions で使う](./github-actions.md)） |
| GitLab / Bitbucket / Jenkins など | `specode.yaml` に `forge: none`（または環境変数 `SPECODE_FORGE=none`）を設定すると、同じ検査を GitHub API なしで実行し、Decision Card を標準出力に出します。ジョブは終了コードでゲートしてください |
| 任意の git リポジトリ | `check` / `lock` / `card` / `mutate` などのローカル機能は、forge の種類に関係なく動きます |

`forge: none` のとき GitHub 専用のコマンド（`resolve-threads`、`learn --open-issues`）は `FORGE_UNSUPPORTED` で止まります。

## LLM プロバイダ

`audit` / `remediate` / `learn` の AI 機能は、OpenAI 互換（`/chat/completions`）と Anthropic（`/v1/messages`）のエンドポイントに対応しています。
`SPECODE_LLM_BASE_URL` と `SPECODE_LLM_PROVIDER` で切り替えるので、Ollama・LiteLLM・vLLM などの OpenAI 互換エンドポイントにも接続できます。
API キーがない、タイムアウトした、JSON が壊れている、のいずれの場合も必ず決定的な出力にフォールバックします。

## 対応言語

抜け道の検出（`escapeHatches.languages`）は TypeScript と Python です。
それ以外の言語でも `check` 自体は動き、仕様ファイルのロック違反は言語に関係なく検出できます。
