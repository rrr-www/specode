# 2. はじめての specode（チュートリアル）

[目次へ戻る](./README.md) | 前: [1. 考え方と用語](./concepts.md) | 次: [3. 使い方ガイド](./guide.md)

小さなサンプルプロジェクトを作り、specode が問題を見つけてから直すまでを試します。
かかる時間は10分ほどです。

> **5分で終わらせたい場合**: 空の git リポジトリで `specode init --example` を実行すると、
> このチュートリアルと同じ考え方を体験できるデモ（`specode-demo/`）が注釈つきで作られます。
> 作られた `specode-demo/README.md` の案内に沿って進めてください。
> 以下は、自分でファイルを作りながら1つずつ確かめる丁寧な手順です。

## このチュートリアルでやること

1. specode をインストールする
2. サンプルプロジェクトを作り、specode を入れる
3. わざと `any` を書いて、見つけてもらう
4. テストをこっそり書き換えて、見つけてもらう
5. 正しい手順で仕様を変える

```mermaid
flowchart LR
  s1["ステップ1<br/>インストール"] --> s2["ステップ2<br/>サンプル作成"]
  s2 --> s3["ステップ3<br/>specode init"]
  s3 --> s4["ステップ4<br/>`any` を検出 → 直す"]
  s4 --> s5["ステップ5<br/>テスト改変を検出"]
  s5 --> s6["ステップ6<br/>lock --reason<br/>+ 人の承認"]
```

## 用意するもの

- **Node.js 22 以降**: ターミナルで `node --version` を実行し、`v22` 以上と表示されれば大丈夫です。
- **git**: `git --version` で確かめられます。

## ステップ1: インストールする

```bash
npm i -g specode
specode --version
```

バージョン番号が表示されればインストールできています。npm のパッケージ名は `specode`、コマンド名は `specode` なので注意してください。

> グローバルにインストールしたくない場合は、このあとのコマンドの `specode` を `npx -y specode` に置き換えても動きます。

### 表示を日本語にする

OS の言語設定が日本語なら、specode のメッセージは自動で日本語になります。
英語で表示される場合は、次のコマンドでこのターミナルだけ日本語にしてください。

```bash
export SPECODE_LANG=ja
```

このチュートリアルの出力例は、日本語で表示した場合のものです。

## ステップ2: サンプルプロジェクトを作る

作業用のフォルダを作り、git リポジトリにします。

```bash
mkdir specode-tutorial && cd specode-tutorial
git init -b main
mkdir src tests
```

税込み価格を計算する関数と、そのテストを作ります。

`src/price.ts`:

```ts
export function withTax(price: number): number {
  return Math.round(price * 1.1);
}
```

`tests/price.spec.ts`:

```ts
import { test, expect } from 'vitest';
import { withTax } from '../src/price';

test('100円は税込み110円', () => {
  expect(withTax(100)).toBe(110);
});
```

> このチュートリアルではテストを実際には動かさないので、vitest をインストールする必要はありません。

最初のコミットをします。

```bash
git add -A
git commit -m "first commit"
```

## ステップ3: specode を入れる

```bash
specode init --greenfield
```

次のように表示されます。

```text
✓ specode を導入しました（新規プロジェクト向け）
  + specode.yaml
  + .agents/skills/specode-frame/SKILL.md
  + .agents/skills/specode-spec/SKILL.md
  + .agents/skills/specode-impl/SKILL.md
  + .agents/skills/specode-audit/SKILL.md
  + .specode.lock.json

次の手順: specode check を実行してください（仕様ファイルはロック済みです。仕様ファイルを追加したら specode lock を実行し直してください）
```

作られたファイルは次のとおりです。

| ファイル | 役割 |
| --- | --- |
| `specode.yaml` | 設定ファイル。どのファイルを守るか、などを書きます |
| `.specode.lock.json` | テストファイル（`tests/price.spec.ts`）の中身を記録した「ロック」 |
| `.agents/skills/` | AI エージェント向けの手順書。今は気にしなくて大丈夫です（`--no-skills` で入れない選択もできます） |

`specode.yaml` を開くと、`specPaths` に `tests/**` が入っています。
これは「`tests` フォルダの中身を仕様として守る」という意味です。

チームのみんなにも日本語で表示したい場合は、ここで `specode.yaml` の末尾に `language: ja` を足しておきます（なくてもチュートリアルは進められます）。

できたファイルもコミットしておきます。

```bash
git add -A
git commit -m "chore: add specode"
```

## ステップ4: 抜け道を見つけてもらう

新しいブランチを作り、割引の関数を追加します。ここでは、わざと型を `any` にします。

```bash
git switch -c feature/discount
```

`src/price.ts` の末尾に、空行を1行あけて次を追加します。

```ts
export function discount(price: any) {
  return price * 0.9;
}
```

保存したら検査します。

```bash
specode check
```

```text
✖ specode check — 1 件の違反（tier1、15ms）

✖ ESCAPE_HATCH  src/price.ts:5
  コード: export function discount(price: any) {
  検出: 抜け道 `: any` が src/price.ts に追加されました
  理由: 型チェックが弱まり、仕様では見つけられないバグが隠れます。
  直し方: チェックを回避せず、値に正確な型を付けてください（または `unknown` にしてから型を絞り込んでください）。
```

（かかった時間の表示は、環境によって少し変わります。）

表示の読み方は次のとおりです。

| 部分 | 意味 | この例では |
| --- | --- | --- |
| `ESCAPE_HATCH` | 違反の種類を表すコード（英語のまま） | 抜け道が使われた |
| `src/price.ts:5` | 場所（ファイル名:行番号） | `src/price.ts` の5行目 |
| `コード` | 問題の行 | 追加した関数の1行目 |
| `検出` | 見つかったもの | `: any` が追加された |
| `理由` | なぜ問題か | 型チェックが弱まり、バグが隠れる |
| `直し方` | どう直せばよいか | 正確な型を付ける |

「直し方」に従って直しましょう。`price: any` を `price: number` に書き換えて、もう一度実行します。

```bash
specode check
```

```text
✓ specode check 合格（tier1、1 ファイル、11ms）
```

合格しました。コミットしておきます。

```bash
git commit -am "feat: add discount"
```

### コミットの前と後で使い分ける

ここで大事な点があります。`specode check` を何も付けずに実行すると、
**まだコミットしていない変更** だけを調べます。コミットしたあとは調べる変更が残っていないので、何も見つかりません。

コミットした変更をまとめて調べるには、比べる基準（base）を指定します。

```bash
specode check --base main
```

これで「`main` ブランチから分かれたあと、このブランチでした変更すべて」を調べます。
PR を出す前には、こちらを実行するのがおすすめです。

| コマンド | 調べる範囲 | 使う場面 |
| --- | --- | --- |
| `specode check` | まだコミットしていない変更（新しく作ったファイルを含む） | 作業の途中で、こまめに |
| `specode check --base main` | `main` から分かれたあとのコミット | PR を出す前、CI |

どちらの場合も、仕様ファイルがロックと一致しているかは毎回確かめます。

## ステップ5: テストの書き換えを見つけてもらう

次は、テストのほうをこっそり変えてみます。`tests/price.spec.ts` の `toBe(110)` を `toBe(111)` に変えて、コミットします。

```bash
git commit -am "test: change expected value"
specode check --base main
```

```text
✖ specode check — 1 件の違反（tier2、11ms）

✖ SPEC_LOCK_VIOLATION  tests/price.spec.ts
  検出: ロックした仕様ファイルが変更されました: tests/price.spec.ts（内容のハッシュが一致しません）
  理由: 仕様ファイルはコードとの約束です。黙って書き換えると、コードと仕様のつながりが失われます。意図した仕様の変更なら、ロックを作り直し（`specode lock --reason "<理由>"`）、`--allow-spec-change` で承認してください（CI では `spec-change-approved` ラベルからフラグが導かれます）。
  直し方: tests/price.spec.ts をロックした時点の内容に戻してください。
```

ロックした内容と違う、と指摘されました。うっかり変えてしまったのなら、「直し方」のとおり元に戻せば終わりです。

「理由」には、意図した変更ならロックを作り直して承認を受ける、とも書かれています。次のステップでは、本当に仕様を変えたいときの手順を試します。

## ステップ6: 正しい手順で仕様を変える

仕様を変えるときは、**ロックを作り直し**、**人の承認を受けます**。ロックを作り直すときは、必ず理由を書きます。

```bash
specode lock --reason "税込み価格の端数処理を変更"
git commit -am "chore: relock specs"
```

```text
✓ .specode.lock.json を書き込みました（仕様ファイル 1 件、テスト 1 件。追加 0・削除 0・変更 1）
```

「変更 1」は、1つのファイルの中身が変わったという意味です。もう一度検査してみます。

```bash
specode check --base main
```

```text
✖ specode check — 1 件の違反（tier2、16ms）

✖ SPEC_LOCK_VIOLATION  .specode.lock.json
  検出: ガバナンスファイル（specode の約束事）が変更されました: .specode.lock.json
  理由: specode.yaml とそのプリセット、.specode.lock.json、.gitattributes、CI のワークフローは、specode の約束事そのものです。これらを編集・名前変更・削除する PR は、ほかのすべての検査を黙って弱めたり偽ったりできます。
  直し方: 意図したガバナンスの変更なら、`--allow-spec-change` を付けて再実行してください（CI では、人がレビューしたあと `spec-change-approved` ラベルからフラグが導かれます）。
```

今度は、ロックファイルの変更が指摘されました。ロックファイルは specode の約束事そのものなので、
**作り直したことも人が確かめる** 必要があるからです。これにより、AI が勝手にロックを作り直してすり抜けることはできません。

GitHub では、レビューしたうえで PR に `spec-change-approved` ラベルを付ければ承認になります。
手元で「承認された場合」の結果を確かめるには、`--allow-spec-change` を付けます。

```bash
specode check --base main --allow-spec-change
```

```text
✓ specode check 合格（tier2、3 ファイル、15ms）
```

```mermaid
flowchart LR
  a["仕様ファイルを修正"] --> b["specode lock --reason"]
  b --> c["PR を作成"]
  c --> d["レビュアーが確認"]
  d --> e["spec-change-approved<br/>ラベルを付ける"]
  e --> f["合格"]
```

## おつかれさまでした

このチュートリアルでは、次のことを試しました。

- `specode init` で導入し、仕様ファイルをロックする
- `specode check` で抜け道（`any`）を見つけ、「直し方」に従って直す
- コミット前は `check`、コミット後は `check --base main` を使う
- テストの書き換えは、ロックによって見つかる
- 仕様を変えるときは `specode lock --reason` を実行し、人の承認を受ける

## 次に読むもの

- 既存のプロジェクトに入れたい → [3. 使い方ガイド](./guide.md)
- PR で自動的に検査したい → [4. GitHub Actions で使う](./github-actions.md)
- 設定を変えたい → [6. 設定リファレンス](./configuration.md)
