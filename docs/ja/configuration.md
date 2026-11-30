# 6. 設定リファレンス（`specode.yaml`）

[目次へ戻る](./README.md) | 前: [5. 重い検証（Deep Path）](./deep-path.md) | 次: [7. 困ったとき](./troubleshooting.md)

`specode.yaml` に書ける項目をすべてまとめます。

**`version: 1` 以外はすべて省略できます。** 省略した項目には既定値が入るので、必要なものだけ書けば十分です。
古い設定ファイルも、書き換えずにそのまま使えます。

## まずはこれだけ

`specode init` が作る設定は、次のような形です。最初は `mode` と `specPaths` だけ理解しておけば大丈夫です。

```yaml
version: 1
mode: enforce            # observe（報告だけ）か enforce（違反で止める）
specPaths:               # 仕様として守るファイル
  - tests/**
  - "**/*.spec.ts"
riskTiers:               # ファイルの重要度
  tier2: [tests/**, "**/*.spec.ts", specode.yaml]
  tier1: [src/**]
  tier0: []
escapeHatches:
  languages: [typescript]
  rules: [type_bypass, lint_bypass, test_skip]
decisionCard:
  llm: true
  maxFilesForLlm: 20
```

設定の項目がどのコマンドに効くかは、おおまかに次の分担です。

```mermaid
flowchart LR
  cfg["specode.yaml"]
  cfg -->|"mode / specPaths / riskTiers<br/>specSeparation / escapeHatches<br/>boundaries"| check["check / ci の検査"]
  cfg -->|"decisionCard / forge / ci / factory"| card["ci / card の出力と投稿先"]
  cfg -->|"llm / mutation / evidence / remediation"| deep["Deep Path<br/>audit・mutate・evidence・remediate"]
  cfg -->|"language / presets"| all["すべてのコマンド"]
```

### glob の書き方

ファイルの指定には **glob**（ワイルドカードを使ったパターン）を使います。パスはリポジトリのルートからの相対パスです。

| パターン | 一致するもの |
| --- | --- |
| `tests/**` | `tests` フォルダの中のすべて（サブフォルダも含む） |
| `src/*.ts` | `src` 直下の `.ts` ファイル（サブフォルダは含まない） |
| `"**/*.spec.ts"` | どこにあっても、名前が `.spec.ts` で終わるファイル |

`*` で始まるパターンは、YAML の決まりで `"` で囲む必要があります。

## 基本の項目

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `version` | （必須） | 常に `1` |
| `mode` | `observe` | `observe`: 違反を報告するだけで止めない。`enforce`: 違反があれば終了コード 1 |
| `language` | なし | 表示する言語。`ja`（日本語）か `en`（英語）。下を参照 |
| `specPaths` | `[]` | 仕様としてロックで守るファイルの glob |
| `specSeparation` | なし | `tier2` にすると、仕様と tier2 のコードを同じ変更で書き換えたときに `SPEC_IMPL_COUPLED` を出す。`off` か未指定なら出さない |
| `presets` | `[]` | 用意された設定のひな形を読み込む（下を参照） |

### language（表示する言語）

ターミナルの表示と、PR にコメントされる Decision Card の言語を決めます。

```yaml
language: ja
```

言語は、次の順に決まります。上にあるものほど優先されます。

| 順番 | 決め方 | 向いている場面 |
| --- | --- | --- |
| 1 | 環境変数 `SPECODE_LANG=ja`（または `en`） | 自分のターミナルだけ切り替えたい |
| 2 | `specode.yaml` の `language` | チーム全員と CI の PR コメントをそろえたい |
| 3 | OS の言語設定（`LC_ALL`、`LC_MESSAGES`、`LANG` の順） | 何も設定しない場合。`ja_JP.UTF-8` なら日本語 |
| 4 | 英語 | 上のどれでも決まらない場合 |

GitHub Actions の実行環境は英語（`C.UTF-8`）なので、PR のコメントを日本語にするには `language: ja` を書いてください。
`language` は表示する言語の設定です。検査するプログラミング言語は [escapeHatches](#escapehatches抜け道の検出) の `languages` に書きます。
違反のコード（`ESCAPE_HATCH` など）、ファイルのパス、`--json` の出力は、どの言語でも変わりません。

### presets（設定のひな形）

よくある構成向けのひな形を読み込めます。自分の設定と組み合わせて使えます。

```yaml
presets: [node-service]
```

| 名前 | 向いているプロジェクト | 主な中身 |
| --- | --- | --- |
| `node-service` | Node.js / TypeScript のサービス | `tests/**`、`*.spec.ts`、`*.test.ts` を守る。`src/domain/**`、`**/auth/**`、`.github/**` を tier2 に |
| `python-lib` | Python のライブラリ | `tests/**`、`test_*.py`、`*_test.py` を守る。`src/**` を tier2 に |
| `github-action` | GitHub Action | `tests/**` を守る。`.github/workflows/**` や `action.yml` を tier2 に |

`./my-preset.yaml` のように、自分で書いたファイルも指定できます。組み合わせるときの規則は次のとおりです。

- リスト（`specPaths` など）は、ひな形と自分の設定の両方を合わせたものになります。
- 1つの値（`mode` など）は、自分の設定が優先されます。

## riskTiers（ファイルの重要度）

変更されたファイルを3段階に分けます。Decision Card で「人がよく見るべきファイル」を示すのに使います。

| 項目 | 既定値 | 意味 | 例 |
| --- | --- | --- | --- |
| `tier2` | `[]` | 最も重要。壊れると影響が大きい | 業務ロジック、認証、DB の移行、仕様ファイル |
| `tier1` | `[]` | 通常のコード | `src/**` |
| `tier0` | `[]` | 影響が小さい | 文書、`*.md` |

`tier2` → `tier1` → `tier0` の順に調べ、最初に一致した段階になります。PR 全体の重要度は、
変更したファイルの中で一番高いものです。

## escapeHatches（抜け道の検出）

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `languages` | `auto` | 調べる言語。`auto`（拡張子から判断）か、`[typescript, python]` のような指定 |
| `rules` | 3種類すべて | 検出する種類（下の表） |

| ルール | 検出するもの（例） |
| --- | --- |
| `type_bypass` | 型チェックを外す書き方（`: any`、`as unknown as`、`@ts-ignore`、`# type: ignore`） |
| `lint_bypass` | lint を止める書き方（`eslint-disable`、`# noqa`） |
| `test_skip` | テストを飛ばす・意味をなくす書き方（`.skip(`、`pytest.skip(`、`assert True`） |

## boundaries（import の禁止ルール）

「このフォルダからは、あのフォルダを import してはいけない」というルールを決められます。
たとえば「業務ロジックからデータベースを直接触らない」といった設計の約束を守らせるのに使います。

```yaml
boundaries:
  - name: domain-is-pure               # ルールの名前（違反の表示に使う）
    from: [src/domain/**]              # このファイルからは
    forbidImports:                     # これらを import してはいけない
      - src/adapters/**                #   パスの glob
      - node:fs                        #   パッケージ名
      - prisma
    adr: docs/adr/0001-pure-domain.md  # 任意。ルールの理由を書いた文書
```

違反すると `BOUNDARY_VIOLATION` になります。ふだんの `check` は変更したファイルだけを調べ、`check --all` ならすべてのファイルを調べます。

**注意**: `@/components` のような別名（エイリアス）や、tsconfig の `paths` の設定は解決しません。
パスの glob は `src/internal/**` のように、一番上のフォルダから書いてください。

## decisionCard（判断カード）

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `llm` | `true` | API キーがあれば、AI による変更内容の説明をカードに加える |
| `maxFilesForLlm` | `20` | AI に渡すファイル数の上限（1〜200） |

## llm（AI の使用量の上限）

AI を使うコマンド（`card`、`audit`、`remediate`）の、1回の実行あたりの上限です。
上限を超えそうな呼び出しは送らず、AI を使わない出力に切り替えます。思わぬ料金がかかるのを防げます。

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `maxCostUsdPerRun` | `1` | 1回の実行の料金の上限（米ドル、見積もり）。`0` にすると AI を一切使わない |
| `maxCallsPerRun` | `5` | AI を呼ぶ回数の上限 |
| `maxTokensPerRun` | `200000` | 1回の実行で使うトークン数の上限 |
| `maxInputTokensPerCall` | `50000` | 1回の呼び出しで送るトークン数の上限 |
| `maxOutputTokensPerCall` | `2048` | 1回の呼び出しで受け取るトークン数の上限 |
| `maxFilesPerCall` | `20` | 1回の呼び出しで送るファイル数の上限 |
| `inputCostPerMTokUsd` | `5` | 料金の見積もりに使う単価（入力100万トークンあたりの米ドル） |
| `outputCostPerMTokUsd` | `25` | 同上（出力） |

トークンは、AI が文章を扱うときの単位です。英語ならおよそ1単語、日本語ならおよそ1〜2文字が1トークンにあたります。
使っているモデルの料金に合わせて、単価を変えておくと見積もりが正確になります。

## mutation（ミューテーションテスト）

`specode mutate` の設定です（[5. Deep Path](./deep-path.md#mutateテストの強さを確かめる)）。

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `testCommand` | `[]` | テストを実行するコマンド（例: `[npx, vitest, run]`）。空だと実行されない |
| `minScore` | `0.8` | 合格ライン（0〜1）。0.8 なら、入れたバグの80%以上にテストが気づけば合格 |
| `maxMutantsPerPr` | `20` | 1つの PR で試すバグの数の上限（1〜200） |
| `timeoutSec` | `15` | バグ1つあたりの制限時間（秒） |
| `budgetSec` | `90` | 全体の制限時間（秒） |
| `judge` | なし | `spec` にすると、`testCommand` ではなく `specCommand`（ロック済みの仕様テストだけ）で判定する。未指定か `suite` なら `testCommand` |
| `specCommand` | なし | `judge: spec` のときに使う、仕様テストだけを実行するコマンド（例: `[npx, vitest, run, tests/specs]`）。vitest・jest・pytest なら実行対象はロック済みの仕様ファイルだけに書き換えられる。ただし、ロック済みの中にランナーが標準設定で収集できないコード（テスト名に合わない `.ts` など）があるときや、vitest のフィルターが同じ末尾パスのロック外テストにも一致するとき、対象を確定できないフラグ（設定ファイルの指定など）を含むときは書き換えない。それ以外のコマンドはそのまま実行するが、「ロック済みの仕様だけで判定」の記録にはならない |

## evidence（実行証跡）

`specode evidence` の設定です（[5. Deep Path](./deep-path.md#evidenceテストを実行した証拠を残す)）。

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `required` | `[]` | `check` で必須にする記録の名前（例: `[tests]`） |
| `commands` | なし | 記録の名前ごとに、使うべきコマンドを固定する（例: `tests: [npm, test]`） |

## remediation（自動修復）

`specode remediate` の設定です（[5. Deep Path](./deep-path.md#remediate違反を-ai-に直させる)）。

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `maxAttempts` | `3` | 試す回数の上限（1〜3） |
| `maxEditsPerRun` | `20` | 1回の試行で変更するファイル数の上限（1〜100） |
| `auto` | `false` | `true` にすると、自動修復の作業中は Decision Card で通知しない |

## factory と ci（GitHub での自動化）

[4. GitHub Actions で使う](./github-actions.md) で使う設定です。

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `factory.tier0AutoMerge` | `false` | 問題のない `tier0` の PR を自動マージしてよいか |
| `factory.botLogins` | `[github-actions[bot], specode[bot]]` | bot として扱うアカウント |
| `ci.commitStatus` | `false` | コミットに `specode/verify` の検査結果を付ける |

## forge（結果を送る先のフォージ）

`specode ci` がどのコードホスティングに結果を送るかを決めます。

| 値 | 説明 |
| --- | --- |
| `github`（既定） | Decision Card を PR のコメントに出し、必要ならコミットステータスも付けます |
| `none` | リモートへの送信を一切しません。同じ検査を実行し、Decision Card を標準出力に出します。GitLab や Jenkins など GitHub 以外の CI でも、終了コードでゲートにしてジョブログにカードを残せます |

環境変数 `SPECODE_FORGE` が設定より優先されます（`CODESPEC_FORGE` も読みます）。知らない値が来たときは警告 `FORGE_ENV_INVALID` を出して設定値を使います。

`forge: none` のとき GitHub にしかないコマンド（`resolve-threads`、`learn --open-issues`）は `FORGE_UNSUPPORTED` で止まります。`check`・`lock`・`card` などのローカル機能は影響を受けません。

## 設定を間違えたとき

値の型や範囲が間違っていると、`CONFIG_INVALID` というエラーで、どの項目が悪いかと直し方を表示します。
知らない項目名を書いた場合もエラーになるので、書き間違いにすぐ気づけます。

たとえば `mode` を `modee` と書き間違えると、次のように表示されます。

```text
✖ CONFIG_INVALID  specode.yaml
  検出: specode.yaml の内容が設定の形式に合っていません
  理由: specode.yaml（または読み込んでいるプリセット）の内容が設定の形式に合っていないため、検査を実行できません。
  直し方: 知らない項目 "modee" を削除してください。specode はドキュメントに載っている項目だけを受け付けます。
```
