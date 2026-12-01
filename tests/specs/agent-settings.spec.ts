/**
 * Spec: `specode init --with-hooks` adds the Stop hook to
 * `.claude/settings.json` without ever destroying user settings.
 * - an absent file is created with only the hook;
 * - existing settings and unrelated hooks are kept, the entry is appended;
 * - a re-run is a no-op (idempotent), also when the hook was written with
 *   another `specode hook stop` invocation;
 * - invalid JSON or an unexpected `hooks` shape is never overwritten,
 *   not even with --force.
 */

import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { mergeStopHook, STOP_HOOK_COMMAND, LEGACY_STOP_HOOK_COMMAND } from '../../src/domain/agent-settings.js';
import { scanHookCalls } from '../../src/domain/hook-command-scan.js';
import { cmdInit } from '../../src/cli/commands/init.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { hookText } from '../../src/cli/hook-text.js';

const HOOK = { type: 'command', command: STOP_HOOK_COMMAND };

function content(r: ReturnType<typeof mergeStopHook>): unknown {
  if (r.kind !== 'created' && r.kind !== 'merged') throw new Error(`expected a write, got ${r.kind}`);
  return JSON.parse(r.content);
}

describe('mergeStopHook', () => {
  it('uses the locally installed binary, offline, guarded against a missing CLI', () => {
    // The guard wraps the bare `npx --no-install` call: an installed specode
    // runs exactly as before; a missing one fails the command visibly
    // (non-blocking hook error) instead of pretending the guardrail ran.
    expect(STOP_HOOK_COMMAND).toContain('npx --no-install specode hook stop');
    expect(scanHookCalls(STOP_HOOK_COMMAND, 'specode').some((m) => m.kind !== 'literal')).toBe(true);
  });

  it('absent file → a settings file with only the Stop hook', () => {
    const r = mergeStopHook(null);
    expect(r.kind).toBe('created');
    expect(content(r)).toEqual({ hooks: { Stop: [{ hooks: [HOOK] }] } });
    if (r.kind === 'created') expect(r.content.endsWith('}\n')).toBe(true);
  });

  it('an empty or whitespace-only file holds no settings and is treated as {}', () => {
    expect(content(mergeStopHook('  \n'))).toEqual({ hooks: { Stop: [{ hooks: [HOOK] }] } });
  });

  it('keeps unrelated settings and hooks, appending a new Stop entry', () => {
    const existing = {
      permissions: { allow: ['Bash(npm test)'] },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre' }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }],
      },
      env: { A: '1' },
    };
    const r = mergeStopHook(JSON.stringify(existing, null, 2));
    expect(r.kind).toBe('merged');
    expect(content(r)).toEqual({
      ...existing,
      hooks: { ...existing.hooks, Stop: [...existing.hooks.Stop, { hooks: [HOOK] }] },
    });
  });

  it('keeps the file indentation', () => {
    const r = mergeStopHook('{\n    "env": {}\n}\n');
    if (r.kind !== 'merged') throw new Error(r.kind);
    expect(r.content).toContain('\n    "env": {}');
  });

  it('is idempotent: a file that already has the hook is reported present', () => {
    const first = mergeStopHook(null);
    if (first.kind !== 'created') throw new Error(first.kind);
    expect(mergeStopHook(first.content)).toEqual({ kind: 'present' });
  });

  it('another invocation of `specode hook stop` counts as present', () => {
    for (const cmd of [
      'specode hook stop',
      'npx specode hook stop --base origin/main',
      'node_modules/.bin/specode  hook  stop',
    ]) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      expect(mergeStopHook(JSON.stringify(doc)), cmd).toEqual({ kind: 'present' });
    }
    const other = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'specode hook stopper' }] }] } };
    expect(mergeStopHook(JSON.stringify(other)).kind).toBe('merged');
  });

  it('rewrites a codespec-era command in place: wrapper, flags and other settings survive', () => {
    for (const [before, after] of [
      // A bare migrated call IS the legacy command: it is then upgraded to
      // the guarded one in the same merge.
      ['npx --no-install codespec hook stop', STOP_HOOK_COMMAND],
      ['codespec hook stop --base origin/main', 'specode hook stop --base origin/main'],
      ['node_modules/.bin/codespec  hook  stop', 'node_modules/.bin/specode  hook  stop'],
    ] as const) {
      const doc = {
        env: { X: '1' },
        hooks: { Stop: [{ hooks: [{ type: 'command', command: before, timeout: 5 }] }] },
      };
      const r = mergeStopHook(JSON.stringify(doc));
      expect(r.kind, before).toBe('merged');
      const written = JSON.stringify(content(r));
      expect(written).toContain(`"command":${JSON.stringify(after)}`);
      expect(written).not.toContain('codespec');
      expect(written).toContain('"timeout":5');
      expect(written).toContain('"env":{"X":"1"}');
    }
    // and a second run is a no-op
    const once = mergeStopHook(JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'codespec hook stop' }] }] } }));
    if (once.kind !== 'merged') throw new Error(once.kind);
    expect(mergeStopHook(once.content)).toEqual({ kind: 'present' });
  });

  it('does not duplicate: a dead codespec-era command is dropped when specode is already installed', () => {
    const doc = {
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: 'npx codespec hook stop' }] },
          { hooks: [{ type: 'command', command: 'npx --no-install specode hook stop' }] },
        ],
      },
    };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    const written = JSON.stringify(content(r));
    expect(written).not.toContain('codespec');
    expect(written.match(/specode\\?\s*hook\\?\s*stop/g)).toHaveLength(1);
    // the entry that held only the dead command goes away too
    expect((content(r) as { hooks: { Stop: unknown[] } }).hooks.Stop).toHaveLength(1);
  });

  it('drops a codespec-era command at the END of a group that also has specode', () => {
    const doc = {
      hooks: {
        Stop: [{ hooks: [
          { type: 'command', command: 'specode hook stop' },
          { type: 'command', command: 'codespec hook stop' },
        ] }],
      },
    };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    const stop = (content(r) as { hooks: { Stop: { hooks: { command: string }[] }[] } }).hooks.Stop;
    expect(stop[0]?.hooks.map((h) => h.command)).toEqual(['specode hook stop']);
  });

  it('rewrites only the codespec call inside a compound command — custom work survives', () => {
    const doc = {
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: './scripts/cleanup-turn.sh; npx --no-install codespec hook stop' }] },
          { hooks: [{ type: 'command', command: 'npx --no-install specode hook stop' }] },
        ],
      },
    };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    const written = JSON.stringify(content(r));
    expect(written).toContain('./scripts/cleanup-turn.sh; npx --no-install specode hook stop');
    expect(written).not.toContain('codespec');
  });

  it('keeps a call through a custom install path and advises manual migration', () => {
    for (const cmd of [
      '/opt/tools/codespec hook stop',
      './tools/codespec hook stop && ./scripts/after.sh',
    ]) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      const r = mergeStopHook(JSON.stringify(doc));
      expect(r.kind, cmd).toBe('present');
      if (r.kind === 'present') expect(r.advice).toEqual([cmd]);
    }
  });

  it('never rewrites a `codespec hook stop` mention inside quoted arguments', () => {
    const doc = {
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: 'command',
                command: "npx --no-install codespec hook stop && cp 'reports/last codespec hook stop.json' reports/current.json",
              },
            ],
          },
        ],
      },
    };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    const written = JSON.stringify(content(r));
    // the call is migrated; the filename argument is byte-for-byte identical
    expect(written).toContain("npx --no-install specode hook stop && cp 'reports/last codespec hook stop.json' reports/current.json");
    expect(r.kind === 'merged' ? (r.advice ?? []) : []).toEqual([]);
  });

  it('advises instead of guessing when the call is quoted or not in command position', () => {
    for (const cmd of [
      "sh -c 'codespec hook stop'", // an invocation hidden inside a string
      './run codespec hook stop', // passed as arguments to another command
    ]) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      const r = mergeStopHook(JSON.stringify(doc));
      expect(r.kind, cmd).toBe('present');
      if (r.kind === 'present') expect(r.advice, cmd).toEqual([cmd]);
    }
  });

  it('a specode call quoted for `sh -c` still counts as an installed hook', () => {
    for (const cmd of ["sh -c 'specode hook stop'", 'bash -lc "specode hook stop"', "eval 'specode hook stop'"]) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      expect(mergeStopHook(JSON.stringify(doc)), cmd).toEqual({ kind: 'present' });
    }
  });

  it('a printed mention is not an installed hook and does not block migration', () => {
    const doc = {
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: "echo 'specode hook stop'" }] },
          { hooks: [{ type: 'command', command: 'npx --no-install codespec hook stop' }] },
        ],
      },
    };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    const written = JSON.stringify(content(r));
    expect(written).toContain("echo 'specode hook stop'"); // the echo is kept verbatim
    expect(written).toContain('npx --no-install specode hook stop'); // the dead call is migrated, not dropped
    expect(written).not.toContain('codespec');
  });

  it('a printed mention alone does not block installing the hook', () => {
    const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: "echo 'specode hook stop'" }] }] } };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    const stop = (content(r) as { hooks: { Stop: unknown[] } }).hooks.Stop;
    expect(stop).toHaveLength(2); // the echo plus the appended real hook
    expect(r.kind === 'merged' ? (r.advice ?? []) : []).toEqual([]);
  });

  it('migrates the call and leaves a log argument in the same command untouched', () => {
    for (const [before, after] of [
      ['codespec hook stop && echo codespec hook stop', 'specode hook stop && echo codespec hook stop'],
      ["codespec hook stop; printf 'codespec hook stop done'", "specode hook stop; printf 'codespec hook stop done'"],
    ] as const) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: before }] }] } };
      const r = mergeStopHook(JSON.stringify(doc));
      expect(r.kind, before).toBe('merged');
      expect(JSON.stringify(content(r))).toContain(`"command":"${after}"`);
    }
  });

  it('launchers with one leading argument are migrated too', () => {
    for (const [before, after] of [
      ['timeout 30s npx --no-install codespec hook stop', 'timeout 30s npx --no-install specode hook stop'],
      ['nice -n 5 codespec hook stop', 'nice -n 5 specode hook stop'],
      ['nice -n5 codespec hook stop', 'nice -n5 specode hook stop'],
      ['nice --adjustment 5 codespec hook stop', 'nice --adjustment 5 specode hook stop'],
      ['nice --adjustment=5 codespec hook stop', 'nice --adjustment=5 specode hook stop'],
      ['nice codespec hook stop', 'nice specode hook stop'],
    ] as const) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: before }] }] } };
      const r = mergeStopHook(JSON.stringify(doc));
      expect(r.kind, before).toBe('merged');
      expect(JSON.stringify(content(r))).toContain(`"command":"${after}"`);
    }
  });

  it('launcher shapes beyond a flags + one-argument prefix stay manual', () => {
    const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'timeout -s KILL 30s codespec hook stop' }] }] } };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('present');
    if (r.kind === 'present') expect(r.advice).toEqual(['timeout -s KILL 30s codespec hook stop']);
  });

  it('a mention that is a launchers own argument stays manual', () => {
    // `codespec` is the value of `nice -n` and the duration of `timeout` —
    // not a command to rewrite; both are kept and advised.
    for (const cmd of ['nice -n codespec hook stop', 'timeout codespec hook stop']) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      const r = mergeStopHook(JSON.stringify(doc));
      expect(r.kind, cmd).toBe('present');
      if (r.kind === 'present') expect(r.advice, cmd).toEqual([cmd]);
    }
  });

  it('a mention that is a redirect target is an argument, not a call', () => {
    // `x > codespec` writes to a file named codespec — kept and advised.
    for (const cmd of ['x > codespec hook stop', 'x < codespec hook stop']) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      const r = mergeStopHook(JSON.stringify(doc));
      expect(r.kind, cmd).toBe('present');
      if (r.kind === 'present') expect(r.advice, cmd).toEqual([cmd]);
    }
  });

  it('a quote consumed as a shell option value or left after bare launchers is a literal', () => {
    // `bash -o '…'` — the string is the -o option name (bash errors, nothing
    // runs); `env '…'` — env treats it as a program name, not a script;
    // `nice -n '…'` — the string is the adjustment value. All literal: the
    // hook is still installed.
    for (const cmd of ["bash -o 'specode hook stop'", "env 'specode hook stop'", "nice -n 'specode hook stop'"]) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      expect(mergeStopHook(JSON.stringify(doc)).kind, cmd).toBe('merged');
    }
  });

  it('an unterminated quote makes the rest a literal mention', () => {
    const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: "echo 'codespec hook stop" }] }] } };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    expect(JSON.stringify(content(r))).toContain(JSON.stringify(STOP_HOOK_COMMAND).slice(1, -1));
  });

  it('`nice` without an adjustment does not swallow the real command', () => {
    // `nice CMD ARG`: ./cleanup is the command; `codespec hook stop` is only
    // its argument — kept and advised, never rewritten or dropped.
    const doc = {
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: 'nice ./cleanup codespec hook stop' }] },
          { hooks: [{ type: 'command', command: 'npx --no-install specode hook stop' }] },
        ],
      },
    };
    const r = mergeStopHook(JSON.stringify(doc));
    // the kept command is advised, never rewritten or dropped — and the
    // sibling's shipped pre-guard command is upgraded in the same merge
    expect(r.kind).toBe('merged');
    if (r.kind === 'merged') {
      expect(r.advice).toEqual(['nice ./cleanup codespec hook stop']);
      const stop = (content(r) as { hooks: { Stop: { hooks: { command: string }[] }[] } }).hooks.Stop;
      expect(stop[0]?.hooks[0]?.command).toBe('nice ./cleanup codespec hook stop');
      expect(stop[1]?.hooks[0]?.command).toBe(STOP_HOOK_COMMAND);
    }
  });

  it('`sh -c --` and bundled `-cx` run the string: specode counts, codespec is advised', () => {
    for (const cmd of [
      "sh -c -- 'specode hook stop'",
      "bash -cx 'specode hook stop'",
      "env bash -lc 'specode hook stop'",
      "bash -o pipefail -c 'specode hook stop'",
      "bash -O extglob -c 'specode hook stop'",
      "bash --rcfile rc -c 'specode hook stop'",
      "bash --init-file rc -c 'specode hook stop'",
      // bash runs these: each o/O in a cluster consumes one following word,
      // wherever the letters sit — verified against bash itself
      "bash -oc pipefail 'specode hook stop'",
      "bash -co pipefail 'specode hook stop'",
      "bash -c -o pipefail 'specode hook stop'",
    ]) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      expect(mergeStopHook(JSON.stringify(doc)), cmd).toEqual({ kind: 'present' });
    }
    for (const cmd of [
      "sh -c -- 'codespec hook stop && ./cleanup'",
      "bash -cx 'codespec hook stop'",
      "bash -o pipefail -c 'codespec hook stop'",
    ]) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      const r = mergeStopHook(JSON.stringify(doc));
      expect(r.kind, cmd).toBe('present');
      if (r.kind === 'present') expect(r.advice, cmd).toEqual([cmd]);
    }
    // an option string without -c is just a filename argument
    const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: "sh -x 'codespec hook stop'" }] }] } };
    expect(mergeStopHook(JSON.stringify(doc)).kind).toBe('merged');
    // an operand between the shell and the quote is not a script either
    const doc2 = { hooks: { Stop: [{ hooks: [{ type: 'command', command: "sh file.sh 'specode hook stop'" }] }] } };
    expect(mergeStopHook(JSON.stringify(doc2)).kind).toBe('merged');
  });

  it('an escaped quote inside a double-quoted string does not end the string', () => {
    // `codespec hook stop` here sits inside the outer "…" after an escaped
    // quote — a literal mention, never a call: the hook is still installed.
    const cmd = String.raw`printf "value \" codespec hook stop"`;
    const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    expect(JSON.stringify(content(r))).toContain(JSON.stringify(STOP_HOOK_COMMAND).slice(1, -1));
  });

  it('`+o`/`+O` shell options consume a value too', () => {
    const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: "bash +o pipefail -c 'specode hook stop'" }] }] } };
    expect(mergeStopHook(JSON.stringify(doc))).toEqual({ kind: 'present' });
  });

  it('a mixed migration advises the kept call inside the rewritten command', () => {
    const doc = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'codespec hook stop && /opt/tools/codespec hook stop' }] }],
      },
    };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    const written = JSON.stringify(content(r));
    expect(written).toContain('specode hook stop && /opt/tools/codespec hook stop');
    // the advice names the command as saved, so the remaining old call is visible
    if (r.kind === 'merged') expect(r.advice).toEqual(['specode hook stop && /opt/tools/codespec hook stop']);
  });

  it('upgrades the exact shipped pre-guard command to the guarded command', () => {
    const doc = {
      env: { X: '1' },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo pre' }] }],
        Stop: [{ hooks: [{ type: 'command', command: LEGACY_STOP_HOOK_COMMAND, timeout: 9 }] }],
      },
    };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    const stop = (content(r) as { hooks: { Stop: { hooks: { command: string; timeout?: number }[] }[] } }).hooks.Stop;
    expect(stop[0]?.hooks[0]?.command).toBe(STOP_HOOK_COMMAND);
    expect(stop[0]?.hooks[0]?.timeout).toBe(9); // sibling fields survive
    expect(JSON.stringify(content(r))).toContain('"env":{"X":"1"}');
    // and a second run is a no-op
    expect(mergeStopHook(r.kind === 'merged' ? r.content : '')).toEqual({ kind: 'present' });
  });

  it('drops the shipped pre-guard command when a sibling already runs the guarded one', () => {
    // Ordering inside the entry must not matter: the duplicate is removed
    // wherever it sits, and unrelated hooks are kept.
    for (const hooks of [
      [
        { type: 'command', command: STOP_HOOK_COMMAND },
        { type: 'command', command: LEGACY_STOP_HOOK_COMMAND },
      ],
      [
        { type: 'command', command: LEGACY_STOP_HOOK_COMMAND },
        { type: 'command', command: STOP_HOOK_COMMAND },
      ],
      [
        { type: 'command', command: 'echo keep' },
        { type: 'command', command: STOP_HOOK_COMMAND },
        { type: 'command', command: LEGACY_STOP_HOOK_COMMAND },
      ],
    ]) {
      const doc = { hooks: { Stop: [{ hooks }] } };
      const r = mergeStopHook(JSON.stringify(doc));
      expect(r.kind, JSON.stringify(hooks.map((h) => h.command))).toBe('merged');
      const stop = (content(r) as { hooks: { Stop: { hooks: { command: string }[] }[] } }).hooks.Stop;
      const cmds = stop.flatMap((e) => e.hooks.map((h) => h.command));
      expect(cmds.filter((c) => c === LEGACY_STOP_HOOK_COMMAND)).toEqual([]);
      expect(cmds.filter((c) => c === STOP_HOOK_COMMAND)).toHaveLength(1);
      if (hooks.length === 3) expect(cmds).toContain('echo keep');
    }
  });

  it('a pre-guard command wrapped in a larger command stays untouched', () => {
    // Only the exact shipped string is verifiably replaceable — a compound
    // is the user's own work: the call still counts as installed (present).
    for (const cmd of [`${LEGACY_STOP_HOOK_COMMAND} && echo done`, `timeout 30s ${LEGACY_STOP_HOOK_COMMAND}`]) {
      const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd }] }] } };
      expect(mergeStopHook(JSON.stringify(doc)), cmd).toEqual({ kind: 'present' });
    }
  });

  it('a dead codespec call migrated to the bare legacy command lands on the guarded command', () => {
    const doc = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'npx --no-install codespec hook stop' }] }] } };
    const r = mergeStopHook(JSON.stringify(doc));
    expect(r.kind).toBe('merged');
    const stop = (content(r) as { hooks: { Stop: { hooks: { command: string }[] }[] } }).hooks.Stop;
    expect(stop[0]?.hooks[0]?.command).toBe(STOP_HOOK_COMMAND);
  });

  it('invalid JSON is refused, never overwritten', () => {
    const r = mergeStopHook('{ "hooks": ');
    expect(r.kind).toBe('invalid');
    if (r.kind === 'invalid') expect(r.reason).toMatch(/JSON/);
  });

  it('a non-object document or an unexpected hooks shape is refused', () => {
    for (const raw of ['[]', '"x"', 'null', '{"hooks": []}', '{"hooks": {"Stop": {}}}', '{"hooks": {"Stop": [1]}}', '{"hooks": {"Stop": [{"hooks": "x"}]}}']) {
      expect(mergeStopHook(raw).kind, raw).toBe('invalid');
    }
  });

  it('own keys named like prototype members survive the merge', () => {
    const r = mergeStopHook('{"__proto__": {"x": 1}, "constructor": 2}');
    const doc = content(r);
    expect(Object.hasOwn(Object(doc), '__proto__')).toBe(true);
    expect(JSON.stringify(doc)).toContain('"__proto__":{"x":1}');
    expect(JSON.stringify(doc)).toContain('"constructor":2');
  });

  const settingsArb = fc.record(
    {
      other: fc.dictionary(fc.string({ maxLength: 8 }).filter((k) => k !== 'hooks'), fc.jsonValue(), { maxKeys: 4 }),
      hookEvents: fc.dictionary(
        fc.constantFrom('PreToolUse', 'PostToolUse', 'Stop', 'Notification'),
        fc.array(fc.record({ matcher: fc.string({ maxLength: 5 }), hooks: fc.array(fc.record({ type: fc.constant('command'), command: fc.string({ maxLength: 12 }) }), { maxLength: 2 }) }), { maxLength: 2 }),
      ),
    },
    { requiredKeys: ['other'] },
  ).map(({ other, hookEvents }) => (hookEvents === undefined ? { ...other } : { ...other, hooks: hookEvents }));

  /** Every JSON path of `a` (objects by key, arrays by index) exists in `b` with the same leaf value. */
  function keptIn(a: unknown, b: unknown): boolean {
    if (Array.isArray(a)) return Array.isArray(b) && a.every((x, i) => keptIn(x, b[i]));
    if (typeof a === 'object' && a !== null) {
      if (typeof b !== 'object' || b === null || Array.isArray(b)) return false;
      return Object.entries(a).every(([k, x]) => Object.hasOwn(b, k) && keptIn(x, Object.getOwnPropertyDescriptor(b, k)?.value));
    }
    return Object.is(a, b) || (a === 0 && b === 0);
  }

  it('PBT: the merge never drops or changes an existing key', () => {
    fc.assert(
      fc.property(settingsArb, (settings) => {
        const r = mergeStopHook(JSON.stringify(settings));
        if (r.kind === 'present') return;
        expect(keptIn(settings, content(r))).toBe(true);
      }),
    );
  });

  it('PBT: merging twice equals merging once', () => {
    fc.assert(
      fc.property(settingsArb, (settings) => {
        const once = mergeStopHook(JSON.stringify(settings));
        const text = once.kind === 'merged' || once.kind === 'created' ? once.content : JSON.stringify(settings);
        expect(mergeStopHook(text)).toEqual({ kind: 'present' });
      }),
    );
  });

  it('PBT: arbitrary text never throws and a write always holds the hook', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json()), (raw) => {
        const r = mergeStopHook(raw);
        if (r.kind === 'created' || r.kind === 'merged') expect(mergeStopHook(r.content)).toEqual({ kind: 'present' });
      }),
    );
  });
});

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** A POSIX shell executable, resolved before the test narrows PATH. */
function posixShell(): string | null {
  if (process.platform !== 'win32') return '/bin/sh';
  const dirs = (process.env['PATH'] ?? '').split(delimiter);
  for (const name of ['sh.exe', 'bash.exe']) {
    for (const dir of dirs) {
      const candidate = join(dir, name);
      if (isExecutable(candidate)) return candidate;
    }
  }
  for (const name of ['git.exe', 'git']) {
    for (const dir of dirs) {
      const git = join(dir, name);
      if (!isExecutable(git)) continue;
      for (const candidate of [join(dirname(git), 'sh.exe'), join(dirname(git), '..', 'bin', 'sh.exe'), join(dirname(git), '..', 'usr', 'bin', 'sh.exe')]) {
        if (isExecutable(candidate)) return candidate;
      }
    }
  }
  return null;
}

describe('STOP_HOOK_COMMAND at the shell', () => {
  // The hook must never wedge the agent, but a missing specode must not fail
  // silently either: exit 0 and the blocking 2 pass through untouched, any
  // other failure exits non-zero with an install hint on stderr — Claude
  // Code surfaces that as a (non-blocking) hook error to the human.
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  function fakeNpx(exitCode: number): string {
    const d = mkdtempSync(join(tmpdir(), 'specode-hook-bin-'));
    dirs.push(d);
    writeFileSync(join(d, 'npx'), `#!/bin/sh\nexit ${exitCode}\n`, { mode: 0o755 });
    return d;
  }
  const missingPath = process.platform === 'win32' ? 'C:\\specode-definitely-missing' : '/nonexistent';
  const pathWith = (dir: string) => `${dir}${delimiter}${missingPath}`;
  const shell = posixShell();
  const run = (path: string) => {
    // Windows env keys are case-insensitive: drop every variant of PATH so the
    // narrowed test PATH is the only one the shell can see.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
    env['PATH'] = path;
    return spawnSync(shell ?? 'sh', ['-c', STOP_HOOK_COMMAND], { env, encoding: 'utf8' });
  };

  it('passes exit 0 and the blocking exit 2 through untouched', () => {
    if (shell === null) return; // no POSIX shell on this host; Git for Windows normally provides one
    expect(run(pathWith(fakeNpx(0))).status).toBe(0);
    const blocked = run(pathWith(fakeNpx(2)));
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).not.toContain('specode is not installed');
  });

  it('a failing or missing CLI exits non-zero with an install hint on stderr', () => {
    if (shell === null) return; // no POSIX shell on this host; Git for Windows normally provides one
    for (const [path, status] of [
      [pathWith(fakeNpx(1)), 1],
      [pathWith(fakeNpx(127)), 127],
      [missingPath, 127],
    ] as const) {
      const r = run(path);
      expect(r.status).toBe(status);
      expect(r.stderr).toMatch(/specode.*(npm i|not installed)/s);
    }
  });
});

describe('cmdInit --with-hooks', () => {
  const dirs: string[] = [];
  const tmp = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'specode-init-hooks-'));
    dirs.push(d);
    writeFileSync(join(d, 'package.json'), '{}');
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const settingsPath = (d: string): string => join(d, '.claude', 'settings.json');

  it('writes .claude/settings.json with the Stop hook', async () => {
    const dir = tmp();
    const { result, error } = await cmdInit({ cwd: dir, greenfield: true, 'with-hooks': true });
    expect(error).toBeUndefined();
    expect(result?.written).toContain('.claude/settings.json');
    expect(JSON.parse(readFileSync(settingsPath(dir), 'utf8'))).toEqual({ hooks: { Stop: [{ hooks: [HOOK] }] } });
  });

  it('without the flag no settings file is written', async () => {
    const dir = tmp();
    const { result } = await cmdInit({ cwd: dir, greenfield: true });
    expect(result?.written).not.toContain('.claude/settings.json');
  });

  it('merges into existing settings, and a re-run skips it', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(dir), JSON.stringify({ model: 'x', hooks: { PreToolUse: [] } }));
    const first = await cmdInit({ cwd: dir, greenfield: true, 'with-hooks': true });
    expect(first.result?.written).toContain('.claude/settings.json');
    const doc = JSON.parse(readFileSync(settingsPath(dir), 'utf8'));
    expect(doc).toEqual({ model: 'x', hooks: { PreToolUse: [], Stop: [{ hooks: [HOOK] }] } });
    const second = await cmdInit({ cwd: dir, greenfield: true, 'with-hooks': true, force: true });
    expect(second.result?.skipped).toContain('.claude/settings.json');
    expect(JSON.parse(readFileSync(settingsPath(dir), 'utf8'))).toEqual(doc);
  });

  it('a settings file with the shipped pre-guard command is upgraded, not skipped', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(dir), JSON.stringify({ model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_STOP_HOOK_COMMAND }] }] } }));
    const { result, error } = await cmdInit({ cwd: dir, greenfield: true, 'with-hooks': true, force: true });
    expect(error).toBeUndefined();
    expect(result?.written).toContain('.claude/settings.json');
    const stop = JSON.parse(readFileSync(settingsPath(dir), 'utf8')) as { hooks: { Stop: { hooks: { command: string }[] }[] }; model: string };
    expect(stop.hooks.Stop[0]?.hooks[0]?.command).toBe(STOP_HOOK_COMMAND);
    expect(stop.model).toBe('x');
  });

  it('on an existing specode project, --with-hooks without --force upgrades only the hook', async () => {
    const dir = tmp();
    const config = 'version: 1\nmode: enforce\nspecPaths: ["custom/**"]\n';
    const lock = '{"version":1,"files":{}}\n';
    writeFileSync(join(dir, 'specode.yaml'), config);
    writeFileSync(join(dir, '.specode.lock.json'), lock);
    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(dir), JSON.stringify({ model: 'x', hooks: { Stop: [{ hooks: [{ type: 'command', command: LEGACY_STOP_HOOK_COMMAND }] }] } }));
    const { result, error } = await cmdInit({ cwd: dir, 'with-hooks': true });
    expect(error).toBeUndefined();
    expect(result?.written).toContain('.claude/settings.json');
    expect(result?.written).not.toContain('specode.yaml');
    expect(result?.written).not.toContain('.specode.lock.json');
    expect(readFileSync(join(dir, 'specode.yaml'), 'utf8')).toBe(config);
    expect(readFileSync(join(dir, '.specode.lock.json'), 'utf8')).toBe(lock);
    const stop = JSON.parse(readFileSync(settingsPath(dir), 'utf8')) as { hooks: { Stop: { hooks: { command: string }[] }[] } };
    expect(stop.hooks.Stop[0]?.hooks[0]?.command).toBe(STOP_HOOK_COMMAND);
  });

  it('invalid settings are left untouched, even with --force, and reported skipped', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(dir), '{ broken');
    const { result, error } = await cmdInit({ cwd: dir, greenfield: true, 'with-hooks': true, force: true });
    expect(error).toBeUndefined();
    expect(result?.skipped).toContain('.claude/settings.json');
    expect(result?.warnings.map((w) => w.code)).toEqual(['CLAUDE_SETTINGS_INVALID', 'NOT_A_GIT_REPO']);
    expect(result?.warnings[0]?.message).toContain('.claude/settings.json');
    expect(result?.warnings[0]?.fix).toContain(STOP_HOOK_COMMAND);
    expect(readFileSync(settingsPath(dir), 'utf8')).toBe('{ broken');
  });

  it('a settings path that is not a regular file is not written through', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.claude', 'settings.json'), { recursive: true });
    const { result } = await cmdInit({ cwd: dir, greenfield: true, 'with-hooks': true });
    expect(result?.skipped).toContain('.claude/settings.json');
    expect(result?.warnings.map((w) => w.code)).toEqual(['CLAUDE_SETTINGS_INVALID', 'NOT_A_GIT_REPO']);
  });

  it('an unmigratable codespec-era command is kept and warned, in English and Japanese', async () => {
    const dir = tmp();
    mkdirSync(join(dir, '.claude'));
    writeFileSync(settingsPath(dir), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: '/opt/tools/codespec hook stop' }] }] } }));
    const { result } = await cmdInit({ cwd: dir, greenfield: true, 'with-hooks': true });
    const w = result?.warnings[0];
    expect(w?.code).toBe('HOOK_COMMAND_LEGACY');
    // the kept command is named in every output, and the fix never asks for
    // an init re-run (it would stop at CONFIG_EXISTS) or a file deletion
    expect(w?.message).toContain('/opt/tools/codespec hook stop');
    expect(w?.fix).not.toMatch(/re-run|init|delete|remove/i);
    const ja = hookText('ja').settingsWarning(w!);
    expect(ja.message).toContain('/opt/tools/codespec hook stop');
    expect(ja.why).toContain('codespec');
    expect(ja.fix).toContain('specode hook stop');
    expect(readFileSync(settingsPath(dir), 'utf8')).toContain('/opt/tools/codespec hook stop');
  });
});

describe('cmdInit --force with a spec-changing relock', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('completes the relock with an init-derived reason instead of failing half-way', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-init-relock-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'package.json'), '{}');
    mkdirSync(join(dir, 'tests'));
    writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths:\n  - "tests/**"\n');
    writeFileSync(join(dir, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
    execFileSync('git', ['init'], { cwd: dir, shell: false, stdio: 'ignore' });
    // first lock pins the spec, then the spec moves
    expect((await cmdLock({ cwd: dir })).error).toBeUndefined();
    writeFileSync(join(dir, 'tests', 'a.spec.ts'), 'it("a", () => {});\nit("b", () => {});\n');
    const { result, error } = await cmdInit({ cwd: dir, force: true });
    expect(error).toBeUndefined();
    expect(result?.written).toContain('.specode.lock.json');
    // the relock is attributed to the init run, not left unexplained
    const lock = JSON.parse(readFileSync(join(dir, '.specode.lock.json'), 'utf8')) as { reason?: string };
    expect(lock.reason).toContain('init');
  });
});

describe('cmdInit outside a git work tree warns instead of silently half-working', () => {
  const dirs: string[] = [];
  const tmp = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'specode-init-git-'));
    dirs.push(d);
    writeFileSync(join(d, 'package.json'), '{}');
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('init succeeds but warns with a coded, actionable warning outside git', async () => {
    const dir = tmp();
    const { result, error } = await cmdInit({ cwd: dir, greenfield: true });
    expect(error).toBeUndefined();
    const w = result?.warnings.find((x) => x.code === 'NOT_A_GIT_REPO');
    expect(w).toBeDefined();
    expect(w?.why.length).toBeGreaterThan(0);
    expect(w?.fix).toContain('git init');
    // Files are still written: the warning must not masquerade as a failure.
    expect(result?.written).toContain('specode.yaml');
  });

  it('no git warning inside a git work tree', async () => {
    const dir = tmp();
    execFileSync('git', ['init'], { cwd: dir, shell: false, stdio: 'ignore' });
    const { result } = await cmdInit({ cwd: dir, greenfield: true });
    expect(result?.warnings.filter((x) => x.code === 'NOT_A_GIT_REPO')).toEqual([]);
  });

  it('the warning is fully translated for Japanese output', () => {
    const w: import('../../src/cli/hook-text.js').InitWarning = {
      code: 'NOT_A_GIT_REPO',
      file: '.',
      reason: 'test',
      message: 'm',
      why: 'w',
      fix: 'f',
    };
    const ja = hookText('ja').settingsWarning(w);
    expect(ja.message).not.toBe('m');
    expect(ja.why).not.toBe('w');
    expect(ja.fix).toContain('git init');
  });
});
