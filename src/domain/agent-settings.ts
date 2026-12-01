/**
 * Merge specode's Stop hook into Claude Code's `.claude/settings.json`
 * (`specode init --with-hooks`). Pure module: text in, text out.
 *
 * User settings are never destroyed: every existing key is kept, the hook is
 * appended to `hooks.Stop`, and a file that is not a JSON object with the
 * documented `hooks` shape is refused rather than rewritten.
 */

import { z } from 'zod/v3';
import { isInstallablePath, SHELL_OPS, scanHookCalls } from './hook-command-scan.js';

/**
 * The pre-guard command older `init --with-hooks` runs wrote. It is still
 * recognised as an installed hook; an exact match is upgraded in place.
 */
export const LEGACY_STOP_HOOK_COMMAND = 'npx --no-install specode hook stop';

/**
 * The locally installed CLI, offline — never a download on every agent turn.
 * The guard makes a missing or broken CLI fail VISIBLY (non-zero exit +
 * install hint: a non-blocking hook error in Claude Code) instead of
 * silently losing the guardrail, while exit 0 and the blocking exit 2 pass
 * through untouched.
 */
export const STOP_HOOK_COMMAND = `${LEGACY_STOP_HOOK_COMMAND} || { code=$?; [ "$code" -eq 2 ] && exit 2; echo 'specode hook: specode is not installed or failed to run — install it (npm i -D specode or npm i -g specode)' >&2; exit "$code"; }`;

const hookEntrySchema = z.object({ hooks: z.array(z.object({ command: z.unknown() }).passthrough()).optional() }).passthrough();
const settingsSchema = z
  .object({ hooks: z.object({ Stop: z.array(hookEntrySchema).optional() }).passthrough().optional() })
  .passthrough();

export type SettingsMerge =
  | { readonly kind: 'created' | 'merged'; readonly content: string; readonly advice?: readonly string[] }
  | { readonly kind: 'present'; readonly advice?: readonly string[] }
  | { readonly kind: 'invalid'; readonly reason: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function own(r: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

/** The `command` strings of one `hooks.Stop` entry. */
function commandsOf(entry: unknown): string[] {
  const hooks = isRecord(entry) ? own(entry, 'hooks') : undefined;
  if (!Array.isArray(hooks)) return [];
  return hooks.flatMap((h) => {
    const c = isRecord(h) ? own(h, 'command') : undefined;
    return typeof c === 'string' ? [c] : [];
  });
}

/** The file's own indentation (first indented line), two spaces by default. */
function indentOf(text: string): string {
  const m = /^([ \t]+)\S/m.exec(text);
  return m?.[1] !== undefined && m[1].length <= 10 ? m[1] : '  ';
}

/**
 * `existing` is the current file content, or null when there is no file.
 * An empty file holds no settings and is merged like `{}`.
 */
export function mergeStopHook(existing: string | null, command: string = STOP_HOOK_COMMAND): SettingsMerge {
  const entry = { hooks: [{ type: 'command', command }] };
  if (existing === null) return { kind: 'created', content: `${JSON.stringify({ hooks: { Stop: [entry] } }, null, 2)}\n` };
  let doc: unknown = {};
  if (existing.trim() !== '') {
    try {
      doc = JSON.parse(existing);
    } catch (e) {
      return { kind: 'invalid', reason: `not valid JSON (${e instanceof Error ? e.message : String(e)})` };
    }
  }
  const parsed = isRecord(doc) ? settingsSchema.safeParse(doc) : null;
  if (parsed === null || !parsed.success || !isRecord(doc)) {
    const where = parsed?.error?.issues[0]?.path.join('.') || '(root)';
    return { kind: 'invalid', reason: `unexpected shape at ${where}: expected an object whose hooks.Stop is an array of { "hooks": [...] }` };
  }
  // Read and edit the parsed document itself, never Zod's copy: an own
  // `__proto__` key would become the copy's prototype and leak inherited keys.
  const hooks = own(doc, 'hooks');
  const list = isRecord(hooks) ? own(hooks, 'Stop') : undefined;
  const stop: readonly unknown[] = Array.isArray(list) ? list : [];
  const hasCurrent = stop.some((e) => commandsOf(e).some((c) => scanHookCalls(c, 'specode').some((m) => m.kind !== 'literal')));
  // Migrate codespec-era commands in place — keeping wrappers, flags and
  // sibling settings. A standalone call is just the dead hook and is dropped
  // when a specode command is already installed; in a compound command only
  // the verifiable calls are rewritten so user work chained around them —
  // including log output that merely mentions the old name — survives. A
  // call we cannot verify (custom path, shell-quoted script, argument
  // position) is kept and listed for manual migration. An entry left
  // without any command goes away with it.
  const rewritten = new Set<string>();
  const advice: string[] = [];
  const advised = () => (advice.length > 0 ? { advice } : {});
  let touched = false;
  const nextStop = stop.flatMap((entry0) => {
    const entryHooks = isRecord(entry0) ? own(entry0, 'hooks') : undefined;
    if (!Array.isArray(entryHooks)) return [entry0];
    const kept = entryHooks.flatMap((h) => {
      const c = isRecord(h) ? own(h, 'command') : undefined;
      if (typeof c !== 'string') return [h];
      const calls = scanHookCalls(c, 'codespec').filter((m) => m.kind !== 'literal');
      const safe = calls.filter((m) => m.kind === 'call' && isInstallablePath(c, m));
      if (safe.length === 0) {
        if (calls.length > 0 && !advice.includes(c)) advice.push(c);
        return [h];
      }
      if (hasCurrent && safe.length === calls.length && !SHELL_OPS.test(c)) {
        touched = true;
        return [];
      }
      let command = c;
      for (const m of [...safe].reverse()) command = `${command.slice(0, m.at)}specode${command.slice(m.at + 'codespec'.length)}`;
      if (rewritten.has(command)) {
        touched = true;
        return [];
      }
      rewritten.add(command);
      if (safe.length < calls.length && !advice.includes(command)) advice.push(command); // advise the text as saved
      touched = true;
      return [{ ...(isRecord(h) ? h : {}), command }];
    });
    if (kept.length === 0 && entryHooks.length > 0) return [];
    return kept.length === entryHooks.length && kept.every((k, i) => k === entryHooks[i])
      ? [entry0]
      : [{ ...(isRecord(entry0) ? entry0 : {}), hooks: kept }];
  });
  // Upgrade the shipped pre-guard command to the guarded one — the exact
  // string only; the same call inside a compound is the user's own work and
  // stays (it still counts as installed via `hasCurrent`).
  let upgraded = false;
  const finalStop = nextStop.flatMap((entry0) => {
    const entryHooks = isRecord(entry0) ? own(entry0, 'hooks') : undefined;
    if (!Array.isArray(entryHooks)) return entry0;
    const kept = entryHooks.flatMap((h) => {
      const c = isRecord(h) ? own(h, 'command') : undefined;
      if (c !== LEGACY_STOP_HOOK_COMMAND) return [h];
      upgraded = true;
      // A sibling already runs the guarded command: drop the duplicate.
      return entryHooks.some((o) => o !== h && isRecord(o) && own(o, 'command') === command)
        ? []
        : [{ ...(isRecord(h) ? h : {}), command }];
    });
    if (kept.length === 0 && entryHooks.length > 0) return [];
    const unchanged = kept.length === entryHooks.length && kept.every((k, i) => k === entryHooks[i]);
    return unchanged ? [entry0] : [{ ...(isRecord(entry0) ? entry0 : {}), hooks: kept }];
  });
  if (touched || upgraded) {
    if (isRecord(hooks)) hooks['Stop'] = finalStop;
    return { kind: 'merged', content: `${JSON.stringify(doc, null, indentOf(existing))}\n`, ...advised() };
  }
  if (hasCurrent || advice.length > 0) return { kind: 'present', ...advised() };
  if (!isRecord(hooks)) doc['hooks'] = { Stop: [entry] };
  else if (Array.isArray(list)) list.push(entry);
  else hooks['Stop'] = [entry];
  return { kind: 'merged', content: `${JSON.stringify(doc, null, indentOf(existing))}\n` };
}
