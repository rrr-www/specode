/**
 * Deep Path とユーティリティ系コマンドのコマンド別ヘルプ（日本語）。
 * usage-commands-ja.ts でコア側とマージする。
 */

/** テストコマンドを起動するコマンド共通の、シークレット受け渡しの説明。 */
const RUNNER_ENV_JA = `環境変数: SPECODE_PASS_ENV=<名前,名前…> で、起動するコマンドに渡す
シークレットを指定します。指定しなければ GITHUB_TOKEN, GH_TOKEN,
ACTIONS_RUNTIME_TOKEN, ACTIONS_ID_TOKEN_REQUEST_TOKEN, SPECODE_LLM_API_KEY
は渡しません。名前を _ で区切った部分が TOKEN, SECRET, KEY, PASSWORD などと
一致する変数や、TOKEN, SECRET, PASSWORD などで終わる名前の変数
（NPM_TOKEN, AWS_SECRET_ACCESS_KEY など）も渡しません。環境変数で git に
設定を注入する名前（GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS,
GIT_CONFIG_KEY_<n>, GIT_CONFIG_VALUE_<n>）も、設定の名前や値にトークンが
入ることがあるため渡しません。`;

export const USAGE_DEEP_JA: Record<string, string> = {
  mutate: `specode mutate — 変更した範囲だけのミューテーションテスト（重い検証）

使い方: specode mutate [--base <git-ref>] [--dry-run]

  --base <git-ref>   マージベース以降に変わったファイルのミュータントを作る
  --dry-run          実行せずに、実行予定のミュータントを一覧する

変更した tier2 のソースファイルだけを対象にし、仕様・テストファイルは
触りません。生き残ったミュータントは mutation.testCommand
（mutation.judge が "spec" のときは mutation.specCommand）で判定します。

${RUNNER_ENV_JA}

終了コード: 0 スコアが mutation.minScore 以上 · 1 未満 · 2 エラー

例:
  specode mutate                        未コミットの変更でテストの強さを確かめる
  specode mutate --base main --dry-run  PR 全体のミュータントを先に見る`,

  evidence: `specode evidence — コミットに結び付いた実行証跡を記録・一覧する

使い方: specode evidence --kind <名前> [--timeout <秒>] -- <コマンド...>
       specode evidence            （引数なし: 記録済みの証跡を一覧）

  --kind <名前>      この実行が証明するゲートの名前（例: tests, build）
  --timeout <秒>     この秒数でコマンドを止める
  -- <コマンド...>   実行するコマンド。終了コードが記録される

記録は HEAD コミットに結び付きます。作業ツリーがきれいな必要があり、
実行中にツリーが変わると何も記録されません。

${RUNNER_ENV_JA}

終了コード: 0 記録して成功（または一覧した） · 1 記録したコマンドが失敗 · 2 エラー

例:
  specode evidence --kind tests -- npm test     この SHA でテストを記録する
  specode evidence                              記録済みの kind を全部見る`,

  audit: `specode audit — 別の AI モデルに変更を点検させる（参考情報）

使い方: specode audit [--base <git-ref>]

  --base <git-ref>   マージベース以降のコミットを点検する

.specode/audit.json に書き出します。API キーがあれば LLM を使い、
なければ決定的な結果を出します。あくまで参考情報で、検査は落としません。

終了コード: 0 レポートを出せたときは常に · 2 エラー

例:
  specode audit                未コミットの変更へのセカンドオピニオン
  specode audit --base main    レビュー依頼前に PR 全体を点検する`,

  remediate: `specode remediate — 上限つきの自動修復ループ（重い検証）

使い方: specode remediate [--base <git-ref>] [--allow-spec-change]

  --base <git-ref>        作業ツリーだけでなく PR の差分の違反を直す
  --allow-spec-change     意図した仕様変更としてこの実行を通す

remediation.maxAttempts 回まで繰り返し、同じ違反署名が続くと早めに
止まります。仕様ファイル・ガバナンスファイル・.specode/ の状態は
絶対に編集しません。それらは常に人間が対応します。

終了コード: 0 きれいになった · 1 継続中（編集適用済み）または停滞（要人間） · 2 エラー

例:
  specode remediate                報告された違反を自動で直してみる
  specode remediate --base main    PR 全体の差分を対象に修復する`,

  'resolve-threads': `specode resolve-threads — 古くなった bot のレビュースレッドを解決済みにする（CI 用）

使い方: specode resolve-threads --repo <owner/repo> --pr <番号>

  --repo <owner/repo>   リポジトリ（または GITHUB_REPOSITORY）
  --pr <番号>           調べるプルリクエストの番号
  --token <t>           非推奨: argv は他のプロセスから見えます。GITHUB_TOKEN を使ってください

最新の push で書き換わった行に付いた古いカードのスレッドを解決済みにし、
bot のコメントが溜まらないようにします。先頭20件のスレッドまで読みます。

終了コード: 0 完了 · 2 エラー（repo/pr 不足、API 失敗）

例:
  specode resolve-threads --repo octo/repo --pr 42`,

  impact: `specode impact — 変更の影響範囲を決定的に計算（deep path）

使い方: specode impact [--base <git-ref>] [<対象...>]

  <対象...>           追跡するファイル（specode ルートからの相対パス）。
                      省略すると diff の変更ファイルを追跡する
  --base <git-ref>    この ref とのマージベースで diff を取る

check と同じ解決規則（拡張子省略、.js→.ts、index / __init__、Python の
メンバーサブモジュール）でリポジトリの import グラフを組み、変更ファイルを
取り込んでいる側（直接の import 元と推移的な依存先）を報告します。
パッケージや node: 組み込みは枝を作りません。
参考情報のみ: diff を失敗させることはありません。

終了コード: 0 常に（レポートが出た場合）· 2 エラー

例:
  specode impact                 未コミット変更の依存先
  specode impact src/a.ts        src/a.ts を変えると誰が壊れるか
  specode impact --base main     PR 全体の影響範囲`,

  describe: `specode describe — 仕様の文書・リポジトリ概要を作る（参考情報）

使い方: specode describe [--no-llm] [対象...]

  [対象...]   specode のルートからの相対パス・ディレクトリ・glob。
              省略すると概要モード: ディレクトリの木にファイル数、
              specPaths のカバレッジ、最上位 riskTier を付記する
  --no-llm    LLM を使わず、決定的な骨格だけを出力する

対象を指定すると Description 節（エクスポート宣言と判断点）と Spec
ドラフト節（検証済みの file:line 引用つき仕様候補）からなる Markdown
を標準出力に出します。対象なしでは Overview を出します。概要モードは
ファイルの中身を読まず、LLM にもディレクトリとファイル名だけを渡します。
ファイルは何も書き込みません。

終了コード: 0 文書を出力 · 2 エラー（DESCRIBE_NO_TARGET、設定）

例:
  specode describe                         リポジトリの概要（木 + カバレッジ + tier）
  specode describe .                       全ファイルを詳細表示
  specode describe src/price.ts            1ファイルだけ
  specode describe "src/**" --json         src/ 全部を機械可読で`,

  learn: `specode learn — revert・hotfix の履歴から再発防止案を作る

使い方: specode learn [--max <数>] [--open-issues [--repo <owner/repo>]]

  --max <数>            調べるコミット数（既定は 200）
  --open-issues         提案を GitHub の Issue にする（GITHUB_TOKEN が必要）
  --repo <owner/repo>   --open-issues の対象リポジトリ（または GITHUB_REPOSITORY）

git の履歴から revert・hotfix のパターンを読み、足りない仕様や
tier2 への昇格案などを .specode/learn.json に書きます。

終了コード: 0 完了 · 2 エラー

例:
  specode learn                    直近200コミットを調べる
  specode learn --max 50 --open-issues --repo octo/repo`,

  gc: `specode gc — 使われていない glob、古いロック項目、状態のずれを見つける

使い方: specode gc

ハーネスの溜まったゴミを報告します: 何にも合っていない specPaths /
riskTiers の glob、ロックにない仕様ファイル、specPaths から外れた
ロック項目、specPaths に収録されていない spec らしい名前のファイル、
古い SHA に結び付いた .specode/* の状態。
読むだけで、削除はしません。直し方を案内します。

終了コード: 0 きれい、または参考の指摘だけ · 1 ブロックする指摘がある（enforce モード） · 2 エラー

例:
  specode gc          specode.yaml を変えたり仕様ファイルを動かしたあとに`,

  stats: `specode stats — specode の効果をまとめる（読むだけ。オフライン）

使い方: specode stats [--since <git の日付>] [--max <数>]

  --since <git の日付>   この日付以降のロックコミットだけ読む（例: "2026-01-01"）
  --max <数>            読み込むロックのコミット数（既定 200、最大 5000）

.specode.lock.json の履歴（再ロック、空の理由、減ったテスト数）と
.specode/ の状態ファイルの件数をまとめます。

終了コード: 0 常に · 2 エラー

例:
  specode stats                    記録されている全部の履歴
  specode stats --since 2026-01-01 --max 50`,

  hook: `specode hook — エージェント用のフック（Claude Code の Stop フック）

使い方: specode hook stop [--base <git-ref>]        （フックの JSON を標準入力から読みます）

  stop                 エージェントが作業を終えようとしたときに検査する
  --base <git-ref>     未コミットの変更ではなく PR の差分を検査する

終了コード: 0 終了を許す · 2 作業を続けさせる（違反あり）—
設定のエラーでは止めず、常に終了を許します。

例:
  specode init --with-hooks        Stop フックの配線を入れる
  specode hook stop                フックが毎回実行する内容`,

  help: `specode help — コマンド1つ分のヘルプを表示する

使い方: specode help [コマンド]

  [コマンド]   \`specode --help\` に出るコマンド名。なければ全体の
               ヘルプを表示します

終了コード: 0 常に · 2 コマンド名が違う

例:
  specode help check     \`specode check\` のオプションと終了コードの全部
  specode help           \`specode --help\` と同じ`,

  completion: `specode completion — シェルの補完スクリプトを出力する

使い方: specode completion <bash|zsh|fish>

  <シェル>   スクリプトはコマンド一覧から生成するので、この specode の
             バージョンと常に一致します

終了コード: 0 スクリプトを出力 · 2 シェル未指定または未対応

例:
  specode completion bash >> ~/.bashrc
  specode completion zsh > "\${fpath[1]}/_specode" && compinit
  specode completion fish > ~/.config/fish/completions/specode.fish`,

  schema: `specode schema — specode の文書の JSON Schema を出力する

使い方: specode schema <config|lock|json>

  config    specode.yaml — エディタの検証・補完に使えます
  lock      .specode.lock.json — spec マニフェストの形式
  json      各コマンド共通の --json エンベロープ

スキーマは specode 自身の zod 契約から生成するので、このバージョンと
常に一致します。出力はどのモードでも JSON 文書そのものです。

終了コード: 0 スキーマを出力 · 2 文書名がない・未対応

例:
  specode schema config > specode.schema.json
  specode schema json | jq .properties`,
};

