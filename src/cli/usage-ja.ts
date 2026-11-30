/**
 * `specode --help` in the output language. The Japanese text keeps
 * command and option names as typed.
 */

import { USAGE } from './args.js';
import type { Locale } from '../domain/locale.js';

export function usageText(locale: Locale): string {
  return locale === 'ja' ? USAGE_JA : USAGE;
}

export const USAGE_JA = `specode — Code as Spec ハーネス（テストや型などの仕様が弱められていないかを見張ります）

使い方: specode <コマンド> [オプション]      （共通オプションはコマンドの前に書いても動きます）

コマンド:
  init      specode.yaml を作る（新規か既存のプロジェクトかを自動で判断）
  lock      仕様ファイルのロック .specode.lock.json を作り直す
  check     変更を検査する（終了コード 0: 合格 / 1: 違反あり / 2: エラー）
  mutate    変更した tier2 のソースファイルだけにミューテーションテストを実行する（仕様・テストファイルは対象外。重い検証）
  evidence  コミットに結び付いた実行証跡を記録・一覧表示する（.specode/evidence.json）
  audit     別の AI モデルに変更を点検させる → .specode/audit.json（参考情報）
  remediate 回数に上限がある自動修復を行う（仕様ファイルは変更しない）
  resolve-threads  古くなった bot のレビュースレッドを解決済みにする（CI 用）
  card      Decision Card（PR に投稿する結果のまとめ）を Markdown で出力する
  ci        GitHub Actions 用: 検査 → カード作成 → PR にコメント（コメントしないときはジョブサマリー）
  learn     revert や hotfix のコミットから再発防止案を作る → .specode/learn.json
  gc        使われていない glob、古いロック項目、状態ファイルのずれを見つける
  stats     specode の効果をまとめる: 仕様ロックの履歴（ロック更新、テスト数の減少）と状態ファイルの件数（読むだけ。オフライン）
  hook      エージェント用のフック: \`hook stop\` で Claude Code の Stop フックとして検査する（終了コード 2 なら作業を続けさせる）
  help      コマンド1つ分の使い方を表示する（\`specode help <コマンド>\`）
  completion  シェルの補完スクリプトを出力する（bash / zsh / fish）

共通オプション（コマンドの前後どちらにも書けます）:
  --json          機械向けの JSON で出力する（エラーも {"ok":false,"code":…} の形。日本語にはなりません）
  --config <p>    specode.yaml の場所
  --cwd <p>       作業フォルダ（既定: 今いるフォルダ）
  -h, --help      ヘルプを表示する
  -v, --version   バージョンを表示する

コマンドごとのオプション（値をとるオプションは1回だけ指定できます）:
  init   --greenfield | --brownfield | --with-ci | --with-skills | --factory | --with-remediation | --with-hooks | --force
  lock   --reason "<理由>"
  check  --base <git-ref> --all --allow-spec-change
  mutate   --base <git-ref> --dry-run
  evidence  --kind <名前> [--timeout <秒>] -- <コマンド...>   （引数なしなら一覧を表示）
  audit     --base <git-ref>
  remediate --base <git-ref> --allow-spec-change
  resolve-threads --repo <owner/repo> --pr <番号>   （トークンは GITHUB_TOKEN から読みます。--token <t> は他のプロセスから見えるのでおすすめしません）
  card      --base <git-ref> --no-llm --allow-spec-change -o <ファイル>
  ci        --base <git-ref> --all --no-llm --allow-spec-change   （--base を指定するとイベントの基準 SHA より優先します）
  learn     --max <数> [--open-issues [--repo <owner/repo>]]   （トークンは GITHUB_TOKEN から読みます）
  gc        （オプションなし）
  stats     [--since <git の日付>] [--max <数>]   （読み込むロックのコミット数。既定は 200）
  hook      stop [--base <git-ref>]   （フックの JSON を標準入力から読みます。設定のエラーでは止めません）
  help      [コマンド]
  completion  <bash|zsh|fish>

表示する言語:
  SPECODE_LANG=ja|en が最優先です。なければ specode.yaml の language: ja|en、
  それもなければ OS の言語設定（LC_ALL / LC_MESSAGES / LANG）で決まり、それ以外は英語です。

環境変数（ci）: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH, GITHUB_STEP_SUMMARY,
  SPECODE_BOT_LOGIN（カードを投稿するアカウント。既定は github-actions[bot]）,
  GITHUB_OUTPUT（ステップ出力 ok, tier, verdict, violations, automerge を追記します。
  SPECODE_AUTOMERGE_DISARM=on のときは automerge_disarm も追記します）,
  SPECODE_CI_COMMENT=off（カードのコメントと PR ラベルの読み取りを止めます。
  SPECODE_AUTOMERGE_DISARM=on の予約確認だけは GitHub API を呼びます）,
  SPECODE_AUTOMERGE_DISARM=on（差分の検査より先に、この PR の先頭へ残った古い tier0
  自動マージの予約を解除します。結果は autoMergeDisarm に出ます）
環境変数（mutate, evidence）: SPECODE_PASS_ENV=<名前,名前…> で、テストのコマンドに渡すシークレットを指定します。
  指定しなければ GITHUB_TOKEN, GH_TOKEN, ACTIONS_RUNTIME_TOKEN, ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  SPECODE_LLM_API_KEY は渡しません。名前を _ で区切った部分が TOKEN, SECRET, KEY, PASSWORD などと
  一致する変数や、TOKEN, SECRET, PASSWORD などで終わる名前の変数（NPM_TOKEN, AWS_SECRET_ACCESS_KEY など）も
  渡しません。環境変数で git に設定を注入する名前（GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS,
  GIT_CONFIG_KEY_<n>, GIT_CONFIG_VALUE_<n>）も、設定の名前や値にトークンが入ることがあるため渡しません。
`;
