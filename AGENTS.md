# AGENTS.md: specode エンジニアリング憲章

## 1. ミッションと不変条件
`specode` は軽量で決定的な Code as Spec ハーネスの CLI と GitHub Action である。
すべての変更は次の不変条件を守らなければならない。
- ゼロ肥大ランタイム: ランタイム依存は最大3つ（`zod`、`yaml`、`picomatch`）までとする。Octokit、git ラッパーライブラリ、LLM SDK、重い CLI フレームワークは追加しない。Node 22 以降の標準機能（`fetch`、`node:child_process` の `execFile`、`node:util` の `parseArgs`、`node:crypto`）を使う。
- 純粋なドメインコア: `src/domain/**` のファイルは `src/adapters/**`、`src/cli/**`、`node:fs`、`node:child_process` を import してはならず、I/O と `Date.now()` / `Math.random()` の直接呼び出しをしてはならない。
- エスケープハッチ禁止: `: any`、`as any`、`as unknown as`、`@ts-ignore`、`@ts-expect-error`、`eslint-disable`、`.skip(`、`.only(` を導入しない。
- 構造によるセキュリティ: `git` は必ず `execFile('git', args, { shell: false })` で実行する。シェル文字列を組み立てない。外部入力（YAML、GitHub API、LLM JSON）はすべて Zod で検証する。
- 高速かつ決定的: ローカルの `specode check` は 200ms 未満で完了しなければならない。LLM 機能は、API キーがない、タイムアウト（最大15秒）、JSON が不正、のいずれの場合も必ず決定的な出力にフォールバックしなければならない。
- Fast Path / Deep Path の分離: `specode check`（200ms 未満・完全オフライン）は軽い検査だけを行う。ミューテーションテスト、異種モデル監査、実行証跡の記録などの重い検証は `specode mutate`、`specode audit`、`specode evidence` などの Deep Path コマンドへ分離する。
- 暴走停止（Circuit Breaker）: 自動修復ループは最大3回までとする。同一のエラー署名が2回連続した場合は即座に停止して人間へエスカレーションする。LLM 呼び出しにはトークン数とコストの上限を `specode.yaml` で強制する。
- 修復フェーズでも Spec Lock を絶対維持: 自動修復が提案したパッチに `specPaths`、`.specode.lock.json`、`specode.yaml`、`.github/workflows/**` の変更が1つでも含まれる場合は常に拒否する。
- Additive-Only のスキーマ進化: `specode.yaml` に追加するフィールドはすべて省略可能（既定値あり）とし、v0.1.0 の最小設定が無修正・警告ゼロで動作することを回帰テストで保証する。
- Silence Until Ready: 自動修復の途中経過では人間へ通知しない。Decision Card のコメントは最大1件とし、修復中でカードがまだなければ投稿しない。既存のカードは通常は上書き更新する。GitHub はコメントの編集では通知しないため、「準備完了」または「要介入」へ状態が変わるときに限り、古いカードを削除してから新しいカードを1件投稿して通知する。要介入とは、自動修復では先へ進めない状態を指す（試行上限への到達、同じ違反の繰り返し、編集できる対象がない、LLM の予算不足など）。
- ファイルは小さく保つ: ソースファイルは250行未満を目標とする。

## 2. アーキテクチャ境界
- `src/domain/` → 純粋なビジネスロジックと型（spec の信頼できる唯一の情報源）。
- `src/adapters/` → 薄い I/O アダプタ（`git`、`fs`、`github`、`llm`）。
- `src/cli/` → コマンドのつなぎ込み、人間向けの出力、`--json` による機械向け出力。
- `tests/specs/` → 実行可能な仕様とプロパティベーステスト（`fast-check`）。
- `tests/arch/` → アーキテクチャ境界を自動で強制する。

## 3. 必須ワークフロー（spec ファースト）
1. 計画と spec を先に書く: 実装ロジックを書く前に、ドメイン型、Zod スキーマ、`tests/specs/*.spec.ts`（エッジケースと PBT 不変条件を含む）を書く。
2. spec を弱めない: CI を通すために `tests/specs/` や `tests/arch/` の既存のアサーションを削除・スキップ・緩和しない。spec の内容が本当に変わる場合は、理由を PR の説明に明記する。
3. 完了報告の前に検証する: タスクを終える前に次のすべてのコマンドを実行し、エラーと警告がゼロであることを確認する。
   ```bash
   npm run typecheck
   npm run test:arch
   npm run test:coverage
   npm run build
   ```

## 4. エラーと CLI UX の規約
ユーザーに見せるエラーとルール違反には、次をすべて含めなければならない。
1. 機械可読のコード（例: `ESCAPE_HATCH`、`SPEC_LOCK_VIOLATION`、`SHA_MISMATCH`）
2. 正確なファイルパスと行番号（POSIX の `/` で正規化する）
3. 具体的な `Why` と単一アクションの `Fix` 指示（人間と AI エージェントのどちらも1回で直せるようにする）
4. `check`、`lock`、`card` コマンドの `--json` サポート（安定した Zod 型のスキーマ）

## 5. 現在のスコープ外
次は実装しない: tree-sitter の AST グラフ、Web ダッシュボード。

## 6. Git と PR のワークフロー
- Conventional Commits: すべてのコミットメッセージは Conventional Commits 形式に従わなければならない（例: `feat:`、`fix:`、`test:`、`docs:`、`refactor:`、`chore:`）。
- アトミックコミット: 1コミットを1つの論理的な変更に保ち、作業は適切な大きさのコミットに分ける。
- `main` へのマージは PR のみ: `main` に直接 push・マージしない。すべての変更はプルリクエストを通して `main` に入れなければならない。
- PR 前の検証: PR を開く前に、設定されていれば lint とフォーマットを実行し、§3 の検証スイート全体（`typecheck`、`test:arch`、`test:coverage`、`build`）を実行して、エラーがゼロであることを確認する。
- フックによる強制（ローカル開発環境のみ）: コミットメッセージの形式、`main` への push の保護、PR 前検証のスタンプは開発者のローカル環境のフックで自動検査されることがある。フックのファイルはリポジトリの配布対象外とし、環境に存在する場合は弱めたり回避したりしない。

## 7. yomiyasu による日本語文章の推敲
日本語の文章を書く・修正するときは、出力・確定する前に必ず `yomiyasu` スキルで推敲する（常時適用）。
- 対象: 返答に含める依頼された日本語の本文、コミットメッセージ、ドキュメント（`.md`、`.txt` など）の新規作成と修正。
- 手順: 推敲後に `yomiyasu_lint.py` / `yomiyasu_check.py run` で検査し、見直し候補を反映する。
- 対象外: コード、コマンド、ログ出力、作業の報告と変更の説明、日本語以外の文章（英語など）、推敲不要と明示された文章。
- フックによる強制（ローカル開発環境のみ）: 日本語を含む `.md` / `.txt` の書き込みは自動で lint され、指摘が返されることがある。`git commit` メッセージと `gh` の投稿本文の日本語は、lint の指摘が解消されるまでコマンドがブロックされることがある（意図的に残した語は、同一内容での再試行で通る）。

## 8. 開発用 Git と公開用 Git の分離
- 開発用 Git（private）には内部メモや検討中の資料を置いてよいが、APIキー、トークン、秘密鍵、`.env`、証明書は置かない。
- 公開用 Git（public）には `private/`、`.claude/`、`docs/plan.md`、`docs/check.md`、`.devin/config.local.json`、`.yomiyasu/`、`node_modules`、ローカル絶対パス、個人メールアドレスを入れない。
- 公開用 Git への反映は `scripts/export-public-release.mjs` で作ったフィルタ済みスナップショットだけを使う。`git push --mirror`、`git push --all`、開発履歴の直接 push は禁止する。
- 公開用 remote は `release` または `public` と名付ける。別名を使う場合は `PUBLIC_HYGIENE_PUBLIC_REMOTES` に remote 名か URL 断片を設定し、pre-push で厳格モードを有効にする。
- pre-push 検査は `npm run hooks:install` で有効化する。private remote への push でも認証情報は拒否される。`--no-verify` で検査を回避しない。
- 公開前には `npm run check:public-hygiene` と release export を実行し、違反がゼロであることを確認する。
