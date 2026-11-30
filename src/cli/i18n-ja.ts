/**
 * Japanese catalog for failures raised by the CLI layer (git, usage, config
 * loading). Domain messages fall through to the domain catalog.
 */

import { JA_DOMAIN_CATALOG } from '../domain/i18n-ja.js';
import { translateWith } from '../domain/i18n.js';
import type { Catalog, Template } from '../domain/i18n.js';
import type { Locale } from '../domain/locale.js';

const tpl = (re: RegExp, ja: (m: readonly string[]) => string): Template => ({ re, ja });
const g = (m: readonly string[], i: number): string => m[i] ?? '';

const EXACT: readonly (readonly [string, string])[] = [
  ['specode diffs against git history, so it must run inside a git work tree.', 'specode は git の履歴と比べて検査するので、git リポジトリの中で実行する必要があります。'],
  ['Run the command inside a git repository (or `git init` first), or pass --cwd <repo>.', 'git リポジトリの中で実行するか（新しいプロジェクトなら先に `git init`）、--cwd <リポジトリ> で場所を指定してください。'],
  ['The base ref to diff against does not exist in this clone.', '比較の基準に指定したブランチやコミット（--base）が、このリポジトリに見つかりません。'],
  [
    'Pass an existing ref with --base (e.g. `--base origin/main`); in CI fetch full history with `fetch-depth: 0`.',
    '--base には存在するブランチを指定してください（例: `--base origin/main`）。CI では `fetch-depth: 0` で履歴をすべて取得してください。',
  ],
  ['A git command failed, so the diff could not be computed.', 'git コマンドが失敗したため、変更を取得できませんでした。'],
  ['Run the git command shown above manually to see the full error, then fix the repository state.', '上に表示された git コマンドを手で実行してエラーの詳細を確かめ、リポジトリの状態を直してください。'],
  ['Fetch full history (`git fetch --unshallow`, or `fetch-depth: 0` in CI) and retry.', '履歴をすべて取得してから（`git fetch --unshallow`、CI では `fetch-depth: 0`）、もう一度実行してください。'],
  [
    'The PR base commit is not in this clone (shallow checkout), so the PR diff cannot be computed.',
    'PR の基準となるコミットがこのリポジトリにありません（浅いクローン）。そのため PR の変更を取得できません。',
  ],
  ['Set `fetch-depth: 0` on actions/checkout in the workflow.', 'ワークフローの actions/checkout に `fetch-depth: 0` を指定してください。'],
  ['Every specode command reads its rules from specode.yaml.', 'specode のコマンドはすべて、specode.yaml からルールを読み込みます。'],
  ['Run `specode init` in the repository root (or pass --config <path>).', 'リポジトリの一番上で `specode init` を実行してください（別の場所にあるなら --config <パス> で指定します）。'],
  [
    'specode.yaml (or a preset it references) failed schema validation, so no check can run.',
    'specode.yaml（または読み込んでいるプリセット）の内容が設定の形式に合っていないため、検査を実行できません。',
  ],
  ['The command line could not be parsed.', 'コマンドラインを解釈できませんでした。'],
  ['Run `specode --help` and correct the command or flag.', '`specode --help` で使い方を確かめ、コマンドかオプションを直してください。'],
  ['specode runs exactly one command per invocation; without one nothing was checked.', 'specode は1回の実行で1つのコマンドを実行します。コマンドがないため、何も検査していません。'],
  ['Add a command, e.g. `specode check` (`specode --help` lists them all).', '`specode check` のようにコマンドを付けてください（一覧は `specode --help` で見られます）。'],
  ['no command given', 'コマンドが指定されていません'],
  [
    'Put the command to record after `--`: `specode evidence --kind <name> -- <command...>`.',
    '記録するコマンドは `--` の後ろに書いてください: `specode evidence --kind <名前> -- <コマンド...>`。',
  ],
  [
    'Remove the extra argument (the value of a flag goes right after the flag, e.g. `--base <git-ref>`).',
    '余分な引数を削除してください（オプションの値はオプションの直後に書きます。例: `--base <git-ref>`）。',
  ],
  [
    'Remove `--` and everything after it (only `specode evidence -- <command...>` takes arguments there).',
    '`--` とその後ろをすべて削除してください（`--` の後ろに引数を書けるのは `specode evidence -- <コマンド...>` だけです）。',
  ],
  ['specode hit an error it does not classify yet.', 'specode が想定していないエラーが起きました。'],
  [
    'Re-run the command; if it persists, report it at https://github.com/rrr-www/specode/issues with this message.',
    'もう一度実行してください。それでも起きる場合は、このメッセージを添えて https://github.com/rrr-www/specode/issues に報告してください。',
  ],
  ['The GitHub API call did not succeed.', 'GitHub API の呼び出しに失敗しました。'],
  ['Check GITHUB_TOKEN permissions and the repository/PR arguments, then retry.', 'GITHUB_TOKEN の権限と、リポジトリや PR の指定を確かめてから、もう一度実行してください。'],
  ['Follow the instruction in the message above, then re-run the command.', '上のメッセージの指示に従ってから、もう一度実行してください。'],
  ['Re-locking changed spec files requires `--reason`.', '変更のある仕様ファイルの再ロックには `--reason` が必要です。'],
  [
    'The lock pins the spec contract; a re-lock that moves it without a reason leaves no audit trail, so nobody can tell later whether the change was intended.',
    'ロックは仕様の約束事を固定するものです。理由なしで約束事を動かす再ロックは記録が残らず、あとからその変更が意図されたものか分からなくなります。',
  ],
  [
    'Re-run `specode lock --reason "<why>"` describing the spec change.',
    '仕様の変更内容を表す `--reason "<理由>"` を付けて `specode lock` を再実行してください。',
  ],
  ['Resolve the problem named in the message above, then re-run the command.', '上のメッセージに書かれた問題を解決してから、もう一度実行してください。'],
  ['init never overwrites an existing configuration silently.', 'init は既存の設定ファイルを黙って上書きしません。'],
  ['Pass --force to overwrite it, or edit specode.yaml directly.', '上書きするなら --force を付けてください。または specode.yaml を直接編集してください。'],
  [
    '`hook` takes exactly one hook name, `stop` (the Claude Code Stop hook); any other name would run nothing.',
    '`hook` に指定できるフックの名前は `stop`（Claude Code の Stop フック）の1つだけです。ほかの名前では何も実行されません。',
  ],
  ['Use `specode hook stop` as the hook command.', 'フックのコマンドには `specode hook stop` を指定してください。'],
];

const TEMPLATES: readonly Template[] = [
  // git failures: specode's prefix is translated, git's own output is kept as-is.
  tpl(/^git merge-base failed: no merge base between (.+) and HEAD$/s, (m) => `git merge-base が失敗しました: ${g(m, 1)} と HEAD に共通の祖先がありません`),
  tpl(/^git ([\w-]+) failed: (.+)$/s, (m) => `git ${g(m, 1)} が失敗しました: ${g(m, 2)}`),
  tpl(/^git ([\w-]+) timed out after (\S+)$/, (m) => `git ${g(m, 1)} が時間内に終わりませんでした（${g(m, 2)}）`),
  tpl(/^empty base ref: pass a branch, tag or commit to --base$/, () => '--base が空です。ブランチ、タグ、コミットのどれかを指定してください'),
  tpl(/^specode\.yaml not found at (.+) — run `specode init` first\.$/s, (m) => `specode.yaml が見つかりません（${g(m, 1)}）。先に \`specode init\` を実行してください。`),
  tpl(/^Fix the listed fields in (.+)\.$/s, (m) => `${g(m, 1)} の、一覧に挙げた項目を直してください。`),
  tpl(/^(.+) already exists — pass --force to overwrite it\.$/s, (m) => `${g(m, 1)} はすでにあります。上書きするなら --force を付けてください。`),
  tpl(/^no command given — --(\S+) took "(.+)" as its value$/s, (m) => `コマンドが指定されていません（--${g(m, 1)} が "${g(m, 2)}" を自分の値として受け取りました）`),
  tpl(/^Give --(\S+) its own value after the command: `(.+)`\.$/s, (m) => `--${g(m, 1)} には、コマンドの後ろで値を指定してください: \`${g(m, 2)}\`。`),
  tpl(/^unknown command "(.+)" — expected one of: (.+?)(?: — did you mean "(.+)"\?)?$/s, (m) => `"${g(m, 1)}" というコマンドはありません。${m[3] !== undefined ? `もしかして "${g(m, 3)}" でしょうか。` : ''}使えるコマンド: ${g(m, 2)}`),
  tpl(/^unexpected argument "(.+?)" for `(\S+)`(?: — put the command to record after `--`)?(?: — did you mean "(.+)"\?)?$/s, (m) => `\`${g(m, 2)}\` に余分な引数 "${g(m, 1)}" があります${m[3] !== undefined ? `。もしかして "${g(m, 3)}" でしょうか` : ''}`),
  tpl(/^unexpected argument "(.+?)" after `--` for `(\S+)`$/s, (m) => `\`${g(m, 2)}\` の \`--\` の後ろに余分な引数 "${g(m, 1)}" があります`),
  tpl(/^`(\S+)` takes no positional arguments, so the extra argument would have been ignored silently\.$/, (m) => `\`${g(m, 1)}\` は位置引数を受け付けません。そのままでは余分な引数が黙って無視されてしまいます。`),
  tpl(/^`(\S+)` takes no arguments after `--`, so they would have been ignored silently\.$/, (m) => `\`${g(m, 1)}\` は \`--\` の後ろに引数を受け付けません。そのままでは黙って無視されてしまいます。`),
  tpl(/^--(\S+) given more than once$/, (m) => `--${g(m, 1)} が2回以上指定されています`),
  tpl(/^--(\S+) accepts (.+), but received (.+); nothing was run\.$/s, (m) => `--${g(m, 1)} に指定できるのは ${range(g(m, 2))} ですが、${g(m, 3)} が指定されました。何も実行していません。`),
  tpl(/^Pass --(\S+) (.+) \(or any value in that range\), or omit --\S+ to use the default\.$/s, (m) => `--${g(m, 1)} ${g(m, 2)} のように範囲内の値を指定するか、--${g(m, 1)} を省略して既定値を使ってください。`),
  tpl(/^`specode (\S+)` could not complete\.$/, (m) => `\`specode ${g(m, 1)}\` を最後まで実行できませんでした。`),
  tpl(/^(\S+) stopped the command before it completed\.$/, (m) => `${g(m, 1)} により、コマンドが途中で止まりました。`),
];

/** The value ranges `invalidFlagValue` names, as Japanese noun phrases. */
const RANGE: readonly Template[] = [
  tpl(/^an integer between (\d+) and (\d+)$/, (m) => `${g(m, 1)}〜${g(m, 2)} の整数`),
  tpl(/^a positive number of seconds, at most (\d+)$/, (m) => `${g(m, 1)} 以下の正の秒数`),
  tpl(/^a git date such as "(.+?)" or (\S+) \(1–(\d+) printable characters\)$/, (m) => `"${g(m, 1)}" や ${g(m, 2)} のような git の日付（制御文字を含まない 1〜${g(m, 3)} 文字）`),
];
const range = (s: string): string => translateWith(s, 'ja', [{ exact: new Map(), templates: RANGE }]);

const JA_CLI_CATALOG: Catalog = { exact: new Map(EXACT), templates: TEMPLATES };

/** Translate a CLI or domain message; unchanged in English or without an entry. */
export function translateCli(text: string, locale: Locale): string {
  return translateWith(text, locale, [JA_CLI_CATALOG, JA_DOMAIN_CATALOG]);
}
