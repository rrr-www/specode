/**
 * Spec: `specode hook stop` — the Claude Code Stop hook that runs `check`
 * inside the agent's loop.
 * - the stdin payload is parsed leniently: empty, invalid JSON or a non-object
 *   is `{}`; unknown fields are kept; a mistyped field is dropped;
 * - the decision mirrors `check`'s exit code (enforce blocks, observe only
 *   reports, governance violations block in any mode, acknowledged ones never
 *   block) and maps "block" to Claude Code's exit code 2;
 * - circuit breaker: when `stop_hook_active` is set the hook never blocks
 *   again, it escalates to the human instead.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  decideStopHook,
  HOOK_NAMES,
  isHookName,
  parseStopHookPayload,
  stopHookExitCode,
} from '../../src/domain/agent-hook.js';
import type { StopHookDecision } from '../../src/domain/agent-hook.js';
import { exitCodeFor } from '../../src/cli/commands/check.js';
import { parseCli, UsageError } from '../../src/cli/args.js';
import type { Violation } from '../../src/domain/types.js';
import { toPosixPath } from '../../src/domain/types.js';

const v = (over: Partial<Violation> = {}): Violation => ({
  code: 'ESCAPE_HATCH',
  file: toPosixPath('src/a.ts'),
  line: 3,
  message: 'an escape hatch',
  why: 'it bypasses the type system',
  fix: 'type the value',
  ...over,
});
const governance = (): Violation => {
  const g: Violation & { kind: string } = { ...v({ code: 'SPEC_LOCK_VIOLATION', file: toPosixPath('specode.yaml'), line: 1 }), kind: 'governance' };
  return g;
};

describe('parseStopHookPayload', () => {
  it('empty or absent stdin is {}', () => {
    expect(parseStopHookPayload('')).toEqual({});
    expect(parseStopHookPayload('   \n')).toEqual({});
    expect(parseStopHookPayload(undefined)).toEqual({});
  });

  it('invalid JSON and non-object JSON are {} (never a crash)', () => {
    for (const raw of ['{', 'not json', '[]', '42', 'null', '"x"', 'true']) expect(parseStopHookPayload(raw), raw).toEqual({});
  });

  it('reads stop_hook_active and cwd, keeping unknown fields', () => {
    const p = parseStopHookPayload(
      JSON.stringify({ session_id: 's1', hook_event_name: 'Stop', stop_hook_active: true, cwd: '/repo', transcript_path: '/t' }),
    );
    expect(p.stop_hook_active).toBe(true);
    expect(p.cwd).toBe('/repo');
    expect(p['session_id']).toBe('s1');
  });

  it('a mistyped field is dropped instead of failing the whole payload', () => {
    const p = parseStopHookPayload(JSON.stringify({ stop_hook_active: 1, cwd: 7, session_id: 's' }));
    expect(p.stop_hook_active).toBeUndefined();
    expect(p.cwd).toBeUndefined();
    expect(p['session_id']).toBe('s');
    expect(parseStopHookPayload(JSON.stringify({ cwd: '' })).cwd).toBeUndefined();
  });

  it('stop_hook_active given as the string "true" still trips the breaker', () => {
    expect(parseStopHookPayload('{"stop_hook_active":"true"}').stop_hook_active).toBe(true);
    expect(parseStopHookPayload('{"stop_hook_active":"false"}').stop_hook_active).toBe(false);
  });

  it('PBT: any string parses without throwing to an object', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.json()), (raw) => {
        const p = parseStopHookPayload(raw);
        expect(typeof p).toBe('object');
        expect(p.stop_hook_active === undefined || typeof p.stop_hook_active === 'boolean').toBe(true);
        expect(p.cwd === undefined || (typeof p.cwd === 'string' && p.cwd !== '')).toBe(true);
      }),
    );
  });
});

describe('hook names', () => {
  it('only `stop` is a hook name', () => {
    expect(HOOK_NAMES).toEqual(['stop']);
    expect(isHookName('stop')).toBe(true);
    for (const n of ['Stop', 'start', '', 'toString', '__proto__']) expect(isHookName(n), n).toBe(false);
  });
});

describe('`specode hook <name>` on the command line', () => {
  it('`hook stop` passes the name to the command', () => {
    expect(parseCli(['hook', 'stop', '--base', 'main'])).toMatchObject({ command: 'hook', positionals: ['stop'], options: { base: 'main' } });
  });

  it('no name reaches the command (it reports HOOK_NAME_MISSING)', () => {
    expect(parseCli(['hook']).positionals).toEqual([]);
  });

  it('an unknown name or a second argument is UNEXPECTED_ARGUMENT with the hook Fix', () => {
    for (const argv of [['hook', 'start'], ['hook', 'stop', 'extra'], ['hook', 'stop', '--', 'x']]) {
      let err: unknown;
      try {
        parseCli(argv);
      } catch (e) {
        err = e;
      }
      expect(err, argv.join(' ')).toBeInstanceOf(UsageError);
      if (err instanceof UsageError) {
        expect(err.code).toBe('UNEXPECTED_ARGUMENT');
        expect(err.command).toBe('hook');
      }
    }
    expect(() => parseCli(['hook', 'start'])).toThrow(/unexpected argument "start"/);
  });
});

describe('decideStopHook', () => {
  const decide = (violations: readonly Violation[], mode: 'enforce' | 'observe' = 'enforce', stopHookActive = false): StopHookDecision =>
    decideStopHook({ violations, mode, stopHookActive });

  it('no violations → pass (exit 0)', () => {
    expect(decide([])).toEqual({ kind: 'pass', violations: [] });
    expect(stopHookExitCode(decide([]))).toBe(0);
  });

  it('acknowledged violations are ignored', () => {
    expect(decide([v({ acknowledged: true })]).kind).toBe('pass');
  });

  it('enforce + violations → block (exit 2) with only the active violations', () => {
    const d = decide([v(), v({ acknowledged: true, line: 9 })]);
    expect(d.kind).toBe('block');
    expect(d.violations).toHaveLength(1);
    expect(stopHookExitCode(d)).toBe(2);
  });

  it('observe + ordinary violations → report only (exit 0)', () => {
    const d = decide([v()], 'observe');
    expect(d.kind).toBe('observe');
    expect(stopHookExitCode(d)).toBe(0);
  });

  it('observe + governance violation → block anyway', () => {
    expect(decide([v(), governance()], 'observe').kind).toBe('block');
  });

  it('stop_hook_active → escalate (exit 0) instead of blocking again', () => {
    const d = decide([v()], 'enforce', true);
    expect(d.kind).toBe('escalate');
    expect(stopHookExitCode(d)).toBe(0);
    expect(decide([governance()], 'observe', true).kind).toBe('escalate');
  });

  it('stop_hook_active with nothing to block passes / observes as usual', () => {
    expect(decide([], 'enforce', true).kind).toBe('pass');
    expect(decide([v()], 'observe', true).kind).toBe('observe');
  });

  const violationArb = fc.record({
    governance: fc.boolean(),
    acknowledged: fc.boolean(),
    line: fc.integer({ min: 1, max: 999 }),
  }).map(({ governance: gov, acknowledged, line }) => {
    const base = gov ? governance() : v();
    return { ...base, line, ...(acknowledged ? { acknowledged: true } : {}) };
  });

  it('PBT: without the breaker, block ⇔ `check` exits 1', () => {
    fc.assert(
      fc.property(fc.array(violationArb, { maxLength: 6 }), fc.constantFrom('enforce' as const, 'observe' as const), (vs, mode) => {
        const d = decide(vs, mode);
        expect(d.kind === 'block').toBe(exitCodeFor({ violations: vs, config: { mode } }) === 1);
      }),
    );
  });

  it('PBT: with the breaker set the hook never exits 2', () => {
    fc.assert(
      fc.property(fc.array(violationArb, { maxLength: 6 }), fc.constantFrom('enforce' as const, 'observe' as const), (vs, mode) => {
        expect(stopHookExitCode(decide(vs, mode, true))).toBe(0);
      }),
    );
  });

  it('PBT: reported violations are exactly the non-acknowledged ones', () => {
    fc.assert(
      fc.property(fc.array(violationArb, { maxLength: 6 }), fc.boolean(), (vs, active) => {
        const d = decide(vs, 'enforce', active);
        expect(d.violations).toEqual(vs.filter((x) => x.acknowledged !== true));
      }),
    );
  });
});
