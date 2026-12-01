# 5. 重い検証（Deep Path）

[目次へ戻る](./README.md) | 前: [4. GitHub Actions で使う](./github-actions.md) | 次: [6. 設定リファレンス](./configuration.md)

`specode check` がするのは、0.2秒以内に終わる軽い検査だけです（Fast Path）。
時間がかかる検証や AI を使う機能は、別のコマンドに分けてあります（Deep Path）。
どれも **使いたいものだけ選んで使う** 追加機能です。使わなくても specode は問題なく動きます。

```mermaid
flowchart LR
  subgraph fast["Fast Path（毎回・すぐ終わる）"]
    c1["check"]
  end
  subgraph deep["Deep Path（必要なときだけ）"]
    d1["evidence<br/>テスト実行の証跡"]
    d2["mutate<br/>テストの強さ"]
    d3["audit<br/>別の AI の点検"]
    d4["remediate<br/>AI による自動修復"]
  end
  d1 -->|evidence.json| c1
  d2 -->|mutation.json| card["Decision Card"]
  d3 -->|audit.json| card
  d4 -->|remediate.json| card
  c1 --> card
```

Deep Path のコマンドは、結果を `.specode/` フォルダに保存します。Decision Card はそれを読んで表示します。

> このページのコマンドのメッセージも、表示する言語の設定に従って日本語で表示されます。
> 下の出力例は、英語を選んだときの表示です。

| コマンド | 何がわかるか | AI | 向いている場面 |
| --- | --- | --- | --- |
| [evidence](#evidenceテストを実行した証拠を残す) | テストを本当に実行して成功したか | 不要 | 「テストは通しました」を証明したい |
| [mutate](#mutateテストの強さを確かめる) | テストがバグを見つけられるか | 不要 | 重要なロジックのテストを強くしたい |
| [audit](#audit別の-ai-に点検させる) | 別の AI から見た問題点 | 任意 | レビューの見落としを減らしたい |
| [remediate](#remediate違反を-ai-に直させる) | 違反を AI が直す | 必要 | 単純な違反の修正を自動化したい |
| [learn](#learn過去の失敗から学ぶ) | 過去の revert や hotfix の傾向 | 不要 | 同じ失敗を繰り返したくない |
| [describe](#describeコードから仕様の文書と概要を作る) | コードが何をするか、仕様の全体像 | 任意 | 現状を確認してから変更案を考えたい |
| [impact](#impact変更の影響範囲を洗い出す) | 変更が波及する範囲（import グラフ） | 不要 | 大きな変更の影響を先に把握したい |
| [gc](#gc設定の掃除) | 古くなった設定やロック | 不要 | 定期的な手入れ |

## evidence：テストを実行した証拠を残す

「テストを実行して成功した」ことを、どのコミットで実行したかと一緒に記録します。
AI が「テストは通りました」と言っても、実際には実行していなかった、という事態を防げます。

```bash
specode evidence --kind tests -- npm test   # npm test を実行して記録
specode evidence                            # 記録の一覧を表示
```

`--kind` は記録の名前（自由に決めてよい）、`--` のあとが実行するコマンドです。

```text
✓ evidence 'tests' @ 2c10c563 — exit 0, 17ms
```

### 記録を必須にする

`specode.yaml` に次のように書くと、`check` が記録の有無を確かめるようになります。

```yaml
evidence:
  required: [tests]
  commands:
    tests: [npm, test]   # 任意。記録に使うコマンドを固定する
```

| 状況 | 報告される違反 |
| --- | --- |
| 記録がない | `EVIDENCE_MISSING` |
| 記録が古いコミットのもの | `EVIDENCE_STALE` |
| 記録したコマンドが `commands` と違う | `EVIDENCE_COMMAND_MISMATCH` |
| 記録したテストが失敗していた | `EVIDENCE_FAILED` |

### 注意点

- **コミットしてから記録します**。まだコミットしていない変更や、git の管理外のファイルがあると
  `EVIDENCE_DIRTY_WORKTREE` で断られます。どのコードで実行したのかを正確に残すためです。
- テストがカバレッジやレポートのファイルを書き出す場合は、それらを `.gitignore` に入れておいてください。
  そうしないと、次の記録が断られます。
- 安全のため、テストのコマンドには `GITHUB_TOKEN` や `SPECODE_LLM_API_KEY` などの秘密の値が渡りません。
  `NPM_TOKEN` や `AWS_SECRET_ACCESS_KEY` のように、名前を `_` で区切った部分が `TOKEN`、`SECRET`、`KEY`、`PASSWORD`
  などと一致する変数や、`TOKEN`、`SECRET`、`PASSWORD` などの語で終わる名前の変数も渡しません。
  `TOKENIZER_MODE` のように `TOKEN` を語の一部として含むだけの名前は、そのまま渡します。
  環境変数で git に設定を注入する `GIT_CONFIG_COUNT`、`GIT_CONFIG_PARAMETERS`、`GIT_CONFIG_KEY_<n>`、
  `GIT_CONFIG_VALUE_<n>` も渡しません。設定の名前や値にトークンが入ることがあるためです。
  テストで必要なら `SPECODE_PASS_ENV=GITHUB_TOKEN,NPM_TOKEN` のように名前を指定します。
  git の設定注入を渡す必要があるときは、`GIT_CONFIG_COUNT` とその個数分の `GIT_CONFIG_KEY_<n>`・`GIT_CONFIG_VALUE_<n>`
  をまとめて指定します（例: `SPECODE_PASS_ENV=GIT_CONFIG_COUNT,GIT_CONFIG_KEY_0,GIT_CONFIG_VALUE_0`）。
  `GIT_CONFIG_COUNT` に正の数を指定したのに対応するキー・値がなければ、git が `missing config key`（終了コード 128）で失敗します。
  `GIT_CONFIG_PARAMETERS` は単独で指定できます。

## mutate：テストの強さを確かめる

**ミューテーションテスト** は、コードにわざと小さなバグ（例: `>` を `>=` に変える）を入れて、
テストがそれに気づけるかを確かめる方法です。気づけなければ、そのテストは甘いということです。

specode は、今回変更した `tier2`（重要度が最も高い）のソースファイルだけを対象にするので、短い時間で終わります。
テストファイルや仕様ファイルは変更しません。

まず `specode.yaml` にテストのコマンドを書きます。これがないと実行されません。

```yaml
mutation:
  testCommand: [npx, vitest, run]   # テストを実行するコマンド
  minScore: 0.8                     # 80% 以上のバグに気づけば合格
```

```bash
specode mutate --base main --dry-run   # 何件試すかだけ確認する
specode mutate --base main             # 実行する
```

```text
◦ dry-run — 0 mutants would run (configure mutation.testCommand to execute)
```

上は `testCommand` を設定していないときの表示です。結果は `.specode/mutation.json` に保存され、Decision Card の「Mutation score」に表示されます。
試すバグの数や制限時間は [設定リファレンスの mutation](./configuration.md#mutationミューテーションテスト) で変えられます。

### 気づけなかったバグは「仕様の穴」として表示される

テストが気づけなかったバグは、仕様がまだ決めていない動作を示しています。
Decision Card の「❓ 仕様の穴」には、人に答えてほしい質問の形で並びます。

```text
- `src/discount.ts:42` `>=` → `>` — 境界の値そのもの（両辺が等しいとき）を含めるべきですか？
```

答えが決まったら、その動作を仕様テストで固定してください。どちらでもよい場合は、そのままでかまいません。
この節は参考情報なので、カードの判定（合格・不合格）は変わりません。

### ロック済みの仕様テストだけで判定する

ふつうは `testCommand` でバグに気づけるかを判定します。
これだと、同じ変更で AI が書いたばかりのテストでもバグに気づけば合格になります。
`judge: spec` にすると、人が承認してロックした仕様テストだけで判定します。

```yaml
mutation:
  judge: spec
  specCommand: [npx, vitest, run, tests/specs]   # 仕様テストだけを実行するコマンド
```

この判定方法には、次の条件があります。

- `--base` を必ず指定します。ない場合は `MUTATION_BASE_REQUIRED` で止まります。
- コミットしていない変更がない状態で実行します。ある場合は `MUTATION_DIRTY_WORKTREE` で止まります。
- base からの変更に、仕様ファイルの変更・削除・未ロックの仕様、ロックの作り直し、`specode.yaml` の変更が含まれていると、`MUTATION_SPEC_UNLOCKED` で止まります。仕様の変更は別の PR で先にマージしてください。
- `specCommand` が vitest・jest・pytest なら、実行対象はロック済みの仕様ファイルだけに書き換えられます。ロックされていないテスト（例: 同じ PR で追加した `*.test.ts`）は実行されません。次の場合はそのまま実行しますが、レポートの `specScope` は `command` になり、「ロック済みの仕様だけで判定」とは記録しません: それ以外のコマンドのとき、ロック済みの中にランナーが標準設定で収集できないコード（テスト名に合わない `.ts` など）があるとき、vitest のフィルターが同じ末尾パスのロック外テストにも一致するとき、対象を確定できないフラグ（設定ファイルの指定など）を含むとき。

Decision Card では、この行が「ミューテーションスコア（ロック済みの仕様だけで判定）」と表示されます（実行対象を限定できた場合のみ）。

## audit：別の AI に点検させる

コードを書いた AI とは別のモデルに、変更を点検させます。同じ AI は自分の間違いに気づきにくいので、
別の目で見てもらうという考え方です。

```bash
export SPECODE_LLM_API_KEY=...   # 任意
specode audit --base main
```

```text
◦ audit (deterministic) — 2 findings → .specode/audit.json
```

API キーがなければ、AI を使わない機械的な点検だけをします（上の `deterministic` がその意味です）。
結果は参考情報で、チェックの合否は変わりません。

## remediate：違反を AI に直させる

`check` で見つかった違反を、AI に直させます。直したら検査し直し、まだ違反があればもう一度試します。

```bash
export SPECODE_LLM_API_KEY=...   # 必須
specode remediate --base main
```

AI に任せすぎないよう、次の安全装置があります。

- **試すのは最大3回** まで。同じ違反が2回続いたら、そこで止めて人間に任せます。
- **仕様は絶対に変えない**。テストファイル、`specode.yaml`、ロックファイル、ワークフローを変える修正は必ず断ります。
  「テストを書き換えて通す」ことはできません。
- **中途半端に適用しない**。修正は全部のファイルにまとめて適用するか、1つも適用しないかのどちらかです。
- **直せないときは AI を呼ばない**。残った違反がすべて仕様ファイルなど直してはいけない場所にあるときは、
  AI を呼ばずに `STUCK`（行き詰まり）として止まります。

```mermaid
flowchart TD
  start["specode remediate"] --> check{"違反はある?"}
  check -->|ない| done["完了"]
  check -->|ある| edit{"直してよいファイルに<br/>違反がある?"}
  edit -->|ない| stuck["STUCK で停止<br/>（AI は呼ばない）"]
  edit -->|ある| cap{"3回試した /<br/>同じ違反が2回続いた?"}
  cap -->|はい| human["停止して人間に任せる"]
  cap -->|いいえ| llm["AI に修正を依頼"]
  llm --> guard{"仕様や設定を<br/>変えようとした?"}
  guard -->|はい| reject["修正を断る"]
  guard -->|いいえ| apply["全ファイルにまとめて適用"]
  apply --> check
  reject --> check
```

API キーがないときは、何も変更せずに次のように案内します（試行回数も減りません）。

```text
⚠ remediate — open (0 attempts, 0 edits applied)
  LLM: not called (missing_api_key) — no attempt consumed. Fix: set SPECODE_LLM_API_KEY and re-run `specode remediate`.
```

試した記録は `.specode/remediate.json` に残ります。

### CI で自動修復を回す

初めて導入するときに `--with-remediation` を付けると、PR ごとに自動修復を実行するワークフロー
`.github/workflows/specode-remediate.yml` が作られます（導入済みなら
[src/templates/remediate.yml](../../src/templates/remediate.yml) からコピーします）。

```bash
specode init --greenfield --with-remediation
```

リポジトリの **Settings → Secrets and variables → Actions** に、次の2つを登録してください。

| シークレット | 用途 |
| --- | --- |
| `SPECODE_LLM_API_KEY` | AI の API キー |
| `SPECODE_PUSH_TOKEN` | 修正を PR に push するためのトークン（リポジトリへの `contents: write` 権限が必要） |

`GITHUB_TOKEN` で push したコミットでは、ほかのワークフローが動きません。修正後に specode の検査をもう一度動かすため、
別のトークンが必要です。フォークからの PR では動きません。

両方を登録したら、`specode.yaml` で `remediation.auto: true` にします。こうすると、自動修復が作業している間は
Decision Card で通知しなくなり、「直った」か「人間の対応が必要」になったときだけ通知します。

## learn：過去の失敗から学ぶ

git の履歴から revert（取り消し）や hotfix（緊急修正）のコミットを探し、同じ失敗を防ぐための案を作ります。

```bash
specode learn                  # 案を .specode/learn.json に保存
specode learn --open-issues    # 新しい案を GitHub の issue として登録（GITHUB_TOKEN が必要）
```

```text
◦ learn — 4 commits scanned, 0 incidents, 0 proposals → .specode/learn.json
```

## describe：コードから仕様の文書と概要を作る

対象を指定すると、そのコードが何をするかを説明する文書（Description 節）と、
仕様として確定できそうな候補（Spec ドラフト節。file:line の引用つき）を作ります。
対象を省略すると、リポジトリ全体の概要を出します。

```bash
specode describe                  # 概要: ディレクトリの木 + spec カバレッジ + riskTier
specode describe .                # 全ファイルを詳細に出す（概要ではない）
specode describe src/domain       # そのディレクトリの中身を詳しく
specode describe src/price.ts     # 1ファイルだけ
specode describe --no-llm src/**  # LLM なしの決定的な骨格だけ
```

```text
# specode describe

## Overview

- `.` — 210 files · 199 spec · tier2
  - `docs` — 10 files · 0 spec · tier0
  - `src` — 170 files · 0 spec · tier1
    - `src/domain` — 120 files · 0 spec · tier2
```

- 概要モードはファイルの中身を読みません。ディレクトリとファイル名だけで集計するので、大きなリポジトリでも速く終わります。
- LLM は任意です。API キーがあれば各ディレクトリの一行説明を付け足しますが、なくても同じ木構造が出ます。
- 出力はあくまで確認用です。使えそうな Spec ドラフトは、内容を確認してから spec テストとして書き、`specode lock` でロックしてください（出力された文書そのものはロックしません）。

## impact：変更の影響範囲を洗い出す

変更したファイルを、どのファイルが import しているかをたどって「波及する範囲」を出します。
`check` と同じ名前解決の規則（拡張子なし、`.js` → `.ts`、index・`__init__` ファイル、Python の相対 import と `from pkg import mod` のようなサブモジュールの import）でリポジトリ全体の import グラフを作り、
直接 import しているファイルと、そこから芋づる式にたどれるファイルを報告します。npm のパッケージや `node:` の組み込みモジュールはたどりません。

```bash
specode impact                  # コミット前の変更が影響する先
specode impact src/domain/x.ts  # このファイルを変えると誰が困るか
specode impact --base main      # PR 全体の波及範囲
```

```mermaid
flowchart LR
  edit["src/domain/price.ts<br/>（変更したファイル）"]
  edit -->|"import される"| use1["src/adapters/billing.ts"]
  use1 -->|"import される"| use2["src/api/checkout.ts"]
  use2 -->|"import される"| use3["src/cli/bill.ts"]
```

参考情報なので、チェックの合否は変わりません（レポートを正常に出せれば常に終了コード 0）。

## gc：設定の掃除

何にも一致しなくなった glob（ファイルの指定パターン）や、もう存在しないファイルのロックなど、
時間がたつと増える「設定のゴミ」を見つけます。

```bash
specode gc
```

```text
✓ gc — no entropy found
```

`enforce` モードでは、見つかったときに終了コード `1` になります（`observe` では `0`）。そのため、定期的に CI で動かすと気づきやすくなります
（[GitHub Actions の factory](./github-actions.md#自動化をまとめて入れるfactory) で毎週動かせます）。
