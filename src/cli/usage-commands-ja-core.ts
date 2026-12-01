/**
 * コアフローのコマンド別ヘルプ（日本語）— Fast Path（init / lock / check）
 * と Decision Card 系（card / ci）。usage-commands-ja.ts で Deep Path 側と
 * マージする。
 */

export const USAGE_CORE_JA: Record<string, string> = {
  init: `specode init — プロジェクトを検出して specode.yaml を作る

使い方: specode init [--greenfield|--brownfield] [--with-ci] [--with-skills]
                    [--factory] [--with-remediation] [--with-hooks]
                    [--with-instructions] [--force]

  --greenfield|--brownfield  自動判定を上書きする
  --with-ci                  .github/workflows/specode.yml も作る
  --with-skills              specode-* エージェントスキルを入れる（新規では既定）
  --no-skills                新規や --with-skills でもスキルを入れない
  --factory                  merge queue・自動マージ・保守用ワークフローを足す
  --with-remediation         上限つき自動修復のワークフローを足す
  --with-hooks               .claude/settings.json に Stop フックを追記する
                             （導入済みならフックだけを更新）
  --with-instructions        エージェント指示ファイルにガードレールのブロックを追記する
                             （導入済みなら指示ファイルだけを更新）
                             （AGENTS.md、CLAUDE.md、GEMINI.md、copilot-instructions.md）
  --example                  specode-demo/ も書き出す — ロック→違反→再ロックの
                             5分ツアー（あとで消せます）
  --force                    既存の specode.yaml とロックを上書きする

終了コード: 0 作成した · 2 エラー（--force なしで既存、書き込めない）

例:
  specode init                         プロジェクトを検出して既定値を書く
  specode init --brownfield --with-ci  既存リポジトリ: 監視モード＋CI ワークフロー`,

  lock: `specode lock — 仕様ファイルのロック .specode.lock.json を作り直す

使い方: specode lock [--reason "<理由>"]

  --reason "<理由>"   仕様を変えた理由。ロック済みファイルのハッシュが変わる
                      再ロックでは必須。マニフェストに記録され
                      \`specode stats\` で見られます

終了コード: 0 書き込んだ · 2 エラー（理由が必要、対象なし、書き込めない）

例:
  specode lock                              \`specode init\` 直後の最初のロック
  specode lock --reason "テストを分割"      意図した仕様変更: 証跡を残して再ロック`,

  check: `specode check — 変更に対するすべての検査を実行する（速いほうの経路）

使い方: specode check [--base <git-ref>] [--all] [--allow-spec-change] [--format <fmt>]

  --base <git-ref>      未コミットの変更ではなく、<git-ref> とのマージベース
                        から HEAD までのコミットを検査する（PR 前の確認）
  --format <fmt>        出力形式: text（既定）・json（--json と同じ）・
                        sarif — SARIF 2.1.0（code scanning / SARIF ビューア用）
  --all                 変更ファイルだけでなく、管理下の全ファイルを境界検査する
  --allow-spec-change   意図した仕様変更としてこの実行を通す
                        （CI では spec-change-approved ラベルから決まる）

終了コード: 0 合格（mode=observe でガバナンス違反がない場合も 0）·
            1 違反あり · 2 エラー（使い方 / 設定 / git）

例:
  specode check                コミット前に未コミットの変更を検査する
  specode check --base main    main から分かれて以降のコミットを全部検査する`,

  card: `specode card — Decision Card の Markdown を出力する

使い方: specode card [--base <git-ref>] [--no-llm] [--allow-spec-change] [-o <ファイル>]

  --base <git-ref>      PR の差分からカードを作る
  --no-llm              決定的なカードだけ（LLM の逆仕様化をしない）
  --allow-spec-change   意図した仕様変更としてこの実行を通す
  -o, --output <ファイル>   標準出力ではなくファイルに書く

終了コード: 0 合格のカード · 1 違反ありのカード · 2 エラー

例:
  specode card --base main              PR にコメントされる内容を手元で確認
  specode card --base main -o card.md   ファイルに保存して文面を見る`,

  ci: `specode ci — GitHub Actions の入口（検査 → カード → PR コメント）

使い方: specode ci [--base <git-ref>] [--all] [--no-llm] [--allow-spec-change]

  --base <git-ref>      イベントの base SHA ではなくこの ref を差分の基準にする
  --all                 管理下の全ファイルを境界検査する
  --no-llm              決定的なカードだけ
  --allow-spec-change   意図した仕様変更としてこの実行を通す
                        （ふつうは spec-change-approved ラベルから決まる）

Decision Card のコメントは最大1件で、コメントしないときはジョブサマリーに
書きます。

環境変数: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH,
GITHUB_STEP_SUMMARY, SPECODE_BOT_LOGIN（カードを投稿するアカウント。
既定は github-actions[bot]）, GITHUB_OUTPUT（ステップ出力 ok, tier,
verdict, violations, automerge を追記します。SPECODE_AUTOMERGE_DISARM=on
のときは automerge_disarm も追記します）, SPECODE_CI_COMMENT=off（カードの
コメントと PR ラベルの読み取りを止めます。SPECODE_AUTOMERGE_DISARM=on の
予約確認だけは GitHub API を呼びます）, SPECODE_AUTOMERGE_DISARM=on（差分の
検査より先に、この PR の先頭へ残った古い tier0 自動マージの予約を解除
します。結果は autoMergeDisarm に出ます）。

終了コード: 0 合格 · 1 違反あり · 2 エラー

例:
  - run: npx -y specode@<version> ci   （pull_request ワークフローの中で）`,
};
