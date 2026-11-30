# 8. 他のツールとの併用

[目次へ戻る](./README.md) | 前: [7. 困ったとき](./troubleshooting.md)

specode は「仕様を書く道具」ではなく、「仕様やテストがこっそり弱められないかを監視する層」です。
diff ベース（追加された行だけを検査）で既存コードには触れないため、すでに入っているリンターやテスト基盤を侵さずに重ねられます。
このページでは、よくあるツールとどう棲み分け・併用するかをまとめます。

```mermaid
flowchart LR
  subgraph make["仕様を書く側"]
    sk["Spec Kit / OpenSpec / Kiro"]
    human["人間が書くテスト"]
  end
  subgraph guard["監視する側（specode）"]
    lock["check / lock<br/>仕様の改変を検出"]
    hatch["追加行の抜け道を検出"]
  end
  subgraph quality["品質を上げる側（別レイヤで併用）"]
    lint["ESLint / Semgrep"]
    mut["Stryker / PITest"]
  end
  sk -->|spec ファイル| lock
  human -->|tests/**| lock
  lock --> card["Decision Card"]
  hatch --> card
  card --> pr["PR / マージ判定"]
```

## AI エージェントとの連携

```mermaid
flowchart TD
  agent["AI エージェント"]
  agent --> claude["Claude Code"]
  agent --> other["Devin / Cursor / Codex /<br/>Gemini / Copilot など"]
  agent --> anytool["任意のツール・スクリプト"]
  claude --> hook["init --with-hooks<br/>.claude/settings.json の Stop フック"]
  other --> inst["init --with-instructions<br/>AGENTS.md などへブロック追記"]
  anytool --> json["check --json<br/>安定したスキーマ"]
  hook --> check["specode check"]
  inst --> check
  json --> check
```

| エージェント | 連携のしかた |
| --- | --- |
| Claude Code | `specode init --with-hooks` が `.claude/settings.json` に Stop フックを追記します。既存の設定は消えません。違反があるとターンの終了がブロックされ（終了コード 2）、エージェントに修正が返ります |
| Devin、Cursor、Codex、Gemini、Copilot など | `specode init --with-instructions` が `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `copilot-instructions.md` にガードレールのブロックを追記します。フック API がないエージェントにはこれが同等の仕組みです |
| そのほかのツール・スクリプト | `check --json` は安定したスキーマ（`code` / `file` / `line` / `why` / `fix`）を返すので、どのエージェントからでも消費できます |

Stop フックのコマンドは `npx --no-install` を使うので、ローカルかグローバルにインストール済みの specode が必要です。
未インストールや起動失敗のときは、インストール方法を示すエラーで可視的に失敗します（exit 0 とブロックの exit 2 だけはそのまま透過します）。

## エージェントスキル集との併用（pstack など）

[pstack](https://github.com/cursor/plugins/tree/main/pstack) のような、エージェントに読ませるスキル・プレイブック集とは層が違うため競合しません。
スキル集はプロンプトで「エージェントの振る舞い」を引き上げる側で、specode は diff を決定的に検査する側です。
プロンプト上の注意はすり抜けられることがありますが、specode のゲートはすり抜けられません。二層で併用するのが効果的です。

| pstack 側の仕組み | specode との関係 |
| --- | --- |
| プレイブック（`/poteto-mode` がタスクを振り分け、最後に PR を開く） | `specode ci` がその PR に Decision Card を投稿します |
| `/interrogate`（複数モデルによる diff レビュー） | `check --json` の違反コードをレビューの根拠として並べられます |
| `/correct`（繰り返すミスを lint / CI の層で構造的に直す） | specode はその「lint / CI 層」の具体例です。spec の弱体化は注意書きではなくゲートで防ぎます |
| 原則集（実物で検証する、教訓を文書ではなく構造に埋め込む、境界にガードを集める 等） | specode の設計思想と一致します |

### 併用するときの注意

- **全自動プレイブックとの兼ね合い**: 夜間にスタックをマージまで進めるような自動運転は突き進む向き、specode は違反が繰り返されると止まって人間へ返す向きです。自動修復が `specPaths`・ロック・設定を書き換えるパッチは specode が常に拒否するので、「CI を通すために仕様を緩める」失敗は防げます。人間が確認するゲートは残してください。
- **並列エージェントと spec ロック**: 複数エージェントが並行して diff を出す使い方では、`specPaths` 配下への並行変更が `SPEC_LOCK_VIOLATION` に引っかかることがあります。仕様の変更は明示的なタスクに分け、実装タスクと混ぜないでください。
- **依存としては組み込めません**: ランタイム依存3つまで・決定的という不変条件があるため、スキル集やエージェント基盤を specode の依存にはできません。あくまで別ツールとして併用します。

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

```mermaid
flowchart LR
  ci["specode ci"] --> forge{"forge の設定"}
  forge -->|"github（既定）"| gh["GitHub API<br/>Decision Card コメント<br/>+ commit status"]
  forge -->|"none"| out["標準出力にカード<br/>+ 終了コード"]
  out --> gate["GitLab / Bitbucket /<br/>Jenkins が終了コードでゲート"]
```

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
