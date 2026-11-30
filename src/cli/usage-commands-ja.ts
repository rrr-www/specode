/**
 * Per-command help topics in the output language
 * (`specode help <command>`, `specode <command> --help`). Command and option
 * names stay as typed. Falls back to the global usage for an unknown name.
 */

import { USAGE } from './args.js';
import { COMMAND_USAGE_EN } from './usage-commands-en.js';
import { USAGE_JA } from './usage-ja.js';
import type { Locale } from '../domain/locale.js';

export function commandUsageText(command: string, locale: Locale): string {
  if (locale === 'ja') return COMMAND_USAGE_JA[command] ?? USAGE_JA;
  return COMMAND_USAGE_EN[command] ?? USAGE;
}

const COMMAND_USAGE_JA: Record<string, string> = {
  init: `specode init — プロジェクトを検出して specode.yaml を作る

使い方: specode init [--greenfield|--brownfield] [--with-ci] [--with-skills]
                    [--factory] [--with-remediation] [--with-hooks] [--force]

  --greenfield|--brownfield  自動判定を上書きする
  --with-ci                  .github/workflows/specode.yml も作る
  --with-skills              specode-* エージェントスキルを入れる（新規では既定）
  --factory                  merge queue・自動マージ・保守用ワークフローを足す
  --with-remediation         上限つき自動修復のワークフローを足す
  --with-hooks               .claude/settings.json に Stop フックを追記する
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

使い方: specode check [--base <git-ref>] [--all] [--allow-spec-change]

  --base <git-ref>      未コミットの変更ではなく、<git-ref> とのマージベース
                        から HEAD までのコミットを検査する（PR 前の確認）
  --all                 変更ファイルだけでなく、管理下の全ファイルを境界検査する
  --allow-spec-change   意図した仕様変更としてこの実行を通す
                        （CI では spec-change-approved ラベルから決まる）

終了コード: 0 合格（mode=observe でガバナンス違反がない場合も 0）·
            1 違反あり · 2 エラー（使い方 / 設定 / git）

例:
  specode check                コミット前に未コミットの変更を検査する
  specode check --base main    main から分かれて以降のコミットを全部検査する`,

  mutate: `specode mutate — 変更した範囲だけのミューテーションテスト（重い検証）

使い方: specode mutate [--base <git-ref>] [--dry-run]

  --base <git-ref>   マージベース以降に変わったファイルのミュータントを作る
  --dry-run          実行せずに、実行予定のミュータントを一覧する

変更した tier2 のソースファイルだけを対象にし、仕様・テストファイルは
触りません。生き残ったミュータントは mutation.testCommand
（mutation.judge が "spec" のときは mutation.specCommand）で判定します。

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
書きます。環境変数: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH,
GITHUB_STEP_SUMMARY, SPECODE_BOT_LOGIN, GITHUB_OUTPUT,
SPECODE_CI_COMMENT=off。

終了コード: 0 合格 · 1 違反あり · 2 エラー

例:
  - run: npx -y specode@<version> ci   （pull_request ワークフローの中で）`,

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
};
