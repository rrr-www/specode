# specode デモ — 5分でわかる基本のループ

このディレクトリは `specode init --example` が書き出す、手を動かして学ぶツアーです。
全部消しても問題ありません（消し方はステップ5）。ツアーの操作は
`specode-demo/` の外に影響しません。

最初から入っているもの:

- `calculator.ts` — 小さな実装。仕様の穴を1つわざと残してあります
- `calculator.spec.ts` — 振る舞いを固定する仕様（普通のテストで、特別な記法はありません）
- `specode.yaml` — `specPaths` が デモの spec をカバー済み
- `.specode.lock.json` — 仕様ファイルをすでにロック済み

## 1. まずグリーンな状態を見る

```bash
specode check
```

全部パスします。仕様ファイルはロックと一致していて、抜け道もありません。
この状態を守るのが specode の仕事です。

## 2. 仕様をこっそり弱めてみる — 捕まります

`calculator.spec.ts` を開いて、どれか1つ期待値を変えてみてください（たとえば
`add(2, 3)` の期待を `6` にする）。コメントを1行足すだけでも構いません。そして:

```bash
specode check
```

`SPEC_LOCK_VIOLATION` — 出力を読んでみてください。違反には必ず「検出したこと」・
「理由（Why）」・「直し方（Fix）」が書いてあります。仕様は契約なので、コメントの
変更でさえ黙って変えられません。

結末は2通りあります:

- 間違いだった → ファイルを元に戻す（`git checkout -- specode-demo/`）と
  `specode check` は再びグリーン
- *意図した*仕様変更だった → 理由つきで再ロック:
  `specode lock --reason "加算の期待値を直す"`。ロックは仕様といっしょにコミットします

2つ目の流れがガバナンスの全体像です。仕様変更は禁止ではなく、必ず明示的で、
理由が残り、PR でレビューできる形になります。

## 3. 抜け道を入れてみる — これも捕まります

`src/demo-hatch.ts` を作るか、`calculator.ts` に1行足します:

```ts
export const answer = "42" as any;
```

Python のプロジェクトなら、どれか `.py` ファイルに `# type: ignore` コメントを
書くのが同じ抜け道です。

```bash
specode check
```

`ESCAPE_HATCH` — `: any` などは型システムを迂回するので、仕様が見えない欠陥を
隠します。行を消せば、検査はまたグリーンになります。

## 4. 仕様の穴を自分で埋める

`divide()` はゼロ除算のときどうなるかを決めていません。決められていない仕様 — 
レビューで「どうあるべきか」が空転する原因です。

1. 決めてください: `divide(1, 0)` は例外？ `Infinity`？ それとも別の何か？
2. 決めたことを `calculator.spec.ts` にテストとして書き、実装を合わせます。
3. `specode lock --reason "ゼロ除算の振る舞いを固定"` — その決定は契約の一部に
   なり、あとで弱めるには同じ明示的な再ロックが必要になります。

## 5. 片付け

```bash
rm -rf specode-demo
```

`specode.yaml` の `specPaths` から `specode-demo/` の glob を消して、
`specode lock --reason "デモを削除"` を実行してください。
（glob を消し忘れても `specode gc` が指摘します — もうひとつの安全網です。）

## 次に読むもの

- `specode help check` — 速い経路のオプション一覧
- ドキュメントの getting-started — CI に組み込んで PR ごとにゲートを回す方法
