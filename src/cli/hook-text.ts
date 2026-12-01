/**
 * Wording of `specode hook` and `init --with-hooks`, per output language.
 * The hook's stderr is read by the coding agent, so every line names what to
 * do next; `--json` documents stay English.
 */

import type { Locale } from '../domain/locale.js';
import { noun, plural } from '../domain/plural.js';
import { STOP_HOOK_COMMAND } from '../domain/agent-settings.js';

export const SETTINGS_FILE = '.claude/settings.json';

/** A file init left alone, with the English contract text (`--json`). */
export interface InitWarning {
  readonly code: 'CLAUDE_SETTINGS_INVALID' | 'HOOK_COMMAND_LEGACY' | 'NOT_A_GIT_REPO' | 'AGENT_INSTRUCTIONS_REFUSED' | 'AGENT_INSTRUCTIONS_INVALID';
  readonly file: string;
  readonly reason: string;
  readonly message: string;
  readonly why: string;
  readonly fix: string;
}

export interface HookText {
  readonly blocked: (n: number, tier: string, ms: number) => string;
  readonly observed: (n: number) => string;
  readonly specRule: string;
  readonly escalated: (n: number) => string;
  readonly skipped: (code: string, message: string) => string;
  /** No hook name, or (called directly, past parseCli) an unknown one. */
  readonly unknownHook: (name: string | undefined) => { code: string; message: string; why: string; fix: string };
  readonly settingsWarning: (w: InitWarning) => { message: string; why: string; fix: string };
}

const FIX_SETTINGS = `Repair or remove ${SETTINGS_FILE}, then add {"type":"command","command":"${STOP_HOOK_COMMAND}"} under hooks.Stop[].hooks.`;

export function settingsInvalid(reason: string): InitWarning {
  return {
    code: 'CLAUDE_SETTINGS_INVALID',
    file: SETTINGS_FILE,
    reason,
    message: `${SETTINGS_FILE} was left unchanged: ${reason}`,
    why: 'init never overwrites agent settings it cannot parse (not even with --force), so the Stop hook was not added.',
    fix: FIX_SETTINGS,
  };
}

/** `codespec hook stop` calls the merge kept because it could not rewrite them safely. */
export function hookMigration(commands: readonly string[]): InitWarning {
  return {
    code: 'HOOK_COMMAND_LEGACY',
    file: SETTINGS_FILE,
    reason: commands.join(' | '),
    message: `${SETTINGS_FILE}: kept codespec-era Stop hook ${noun(commands.length, 'command')} for manual migration: ${commands.join(' | ')}`,
    why: 'the command calls the old `codespec` binary through a path the installer cannot verify, and the renamed package ships no `codespec` bin — it may not run.',
    fix: `replace \`codespec hook stop\` with \`specode hook stop\` in the listed ${noun(commands.length, 'command')}.`,
  };
}

const EN: HookText = {
  blocked: (n, tier, ms) => `specode hook stop — ${plural(n, 'violation')} blocking this stop [tier ${tier}, ${ms}ms]`,
  observed: (n) => `specode hook stop — ${plural(n, 'violation')} (mode=observe: reported, not blocking)`,
  specRule:
    '→ Fix the implementation until `specode check` passes. Never edit spec files (specPaths), .specode.lock.json or specode.yaml to make it pass.',
  escalated: (n) =>
    `specode hook stop: ${plural(n, 'violation')} still open after one automatic retry — not blocking again; escalating to the human (run \`specode check\` to see them).`,
  skipped: (code, message) => `specode hook stop: check skipped — ${code}: ${message} (setup errors never block the agent)`,
  unknownHook: (name) => ({
    code: name === undefined ? 'HOOK_NAME_MISSING' : 'UNKNOWN_HOOK',
    message: name === undefined ? 'no hook name given' : `unknown hook "${name}" — expected: stop`,
    why: 'specode only implements the Claude Code Stop hook; any other name would run nothing.',
    fix: 'Use `specode hook stop` as the hook command.',
  }),
  settingsWarning: (w) => ({ message: w.message, why: w.why, fix: w.fix }),
};

const JA: HookText = {
  blocked: (n, tier, ms) => `specode hook stop — ${n} 件の違反があるため、作業を終えられません（${tier}、${ms}ms）`,
  observed: (n) => `specode hook stop — ${n} 件の違反（mode=observe: 報告だけで、止めません）`,
  specRule:
    '→ `specode check` が通るまで実装を直してください。通すために仕様ファイル（specPaths）、.specode.lock.json、specode.yaml を編集してはいけません。',
  escalated: (n) =>
    `specode hook stop: 自動で1回やり直した後も ${n} 件の違反が残っています。これ以上は止めずに人へ引き継ぎます（内容は \`specode check\` で確認できます）。`,
  skipped: (code, message) => `specode hook stop: 検査を飛ばしました — ${code}: ${message}（設定や git のエラーではエージェントを止めません）`,
  unknownHook: (name) => ({
    code: name === undefined ? 'HOOK_NAME_MISSING' : 'UNKNOWN_HOOK',
    message: name === undefined ? 'フックの名前が指定されていません' : `"${name}" というフックはありません。使えるフック: stop`,
    why: 'specode が対応しているのは Claude Code の Stop フックだけです。ほかの名前では何も実行されません。',
    fix: 'フックのコマンドには `specode hook stop` を指定してください。',
  }),
  settingsWarning: (w) => {
    if (w.code === 'HOOK_COMMAND_LEGACY') {
      return {
        message: `${w.file}: codespec 時代の Stop フックは手動で移行してください — ${w.reason}`,
        why: 'コマンドが旧 `codespec` バイナリを、インストーラーが確認できない経路で呼んでいます。改名後のパッケージには `codespec` コマンドがないため、そのままでは動かない可能性があります。',
        fix: '一覧のコマンドを `specode hook stop` の呼び出しに置き換えてください。',
      };
    }
    if (w.code === 'AGENT_INSTRUCTIONS_REFUSED' || w.code === 'AGENT_INSTRUCTIONS_INVALID') {
      return {
        message: `${w.file} は変更していません: ${w.reason}`,
        why: 'init は、正規ファイルであると確認できない経路や、specode ブロックのマーカーが対になっていない指示ファイルを上書きしません。そのためガードレールのブロックを追加していません。',
        fix: `${w.file} をリポジトリ内の正規ファイルにするか、マーカーを直してから、\`specode init --with-instructions\` を再実行してください。`,
      };
    }
    if (w.code === 'NOT_A_GIT_REPO') {
      return {
        message: 'git リポジトリの外で init を実行しました。変更の比較対象になる git の履歴がありません。',
        why: 'specode の検査は、変更を git の履歴と比べて行います。git の履歴がないため、まだ比較対象がありません。',
        fix: '`git init` のあと、最初のコミットを作る前に `specode check` を実行してください。コミット済みの行は差分から外れるため、初期コードはコミット前にだけ検査できます。コミットは `--base` など履歴を指定する検査にだけ必要です。',
      };
    }
    return {
      message: `${w.file} は変更していません: ${w.reason}`,
      why: 'init は、読み取れないエージェントの設定ファイルを上書きしません（--force を付けても同じです）。そのため Stop フックを追加していません。',
      fix: `${SETTINGS_FILE} を直すか削除してから、hooks.Stop[].hooks に {"type":"command","command":"${STOP_HOOK_COMMAND}"} を追加してください。`,
    };
  },
};

export function hookText(locale: Locale | undefined): HookText {
  return locale === 'ja' ? JA : EN;
}
