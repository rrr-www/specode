/**
 * Agent-loop hooks (`specode hook <name>`): the Claude Code Stop hook runs
 * `check` on every agent turn. Pure module — the payload text is handed in,
 * the decision is handed back; the CLI layer reads stdin and runs the check.
 *
 * Claude Code's Stop hook contract: exit 0 lets the agent stop, exit 2 blocks
 * the stop and feeds stderr back to the agent. `stop_hook_active` is set when
 * the agent is already continuing because of a Stop hook.
 */

import { z } from 'zod/v3';
import { isGovernanceViolation } from './spec-lock.js';
import type { Violation } from './types.js';

export const HOOK_NAMES = ['stop'] as const;
export type HookName = (typeof HOOK_NAMES)[number];

export function isHookName(name: string): name is HookName {
  return HOOK_NAMES.some((n) => n === name);
}

/**
 * Only the fields the hook reads are typed; everything else passes through.
 * A mistyped field is dropped (`.catch`) instead of failing the payload, and
 * the string "true"/"false" counts as the boolean so the breaker still trips.
 */
const stopHookPayloadSchema = z
  .object({
    stop_hook_active: z
      .preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean().optional())
      .catch(undefined),
    cwd: z.string().min(1).optional().catch(undefined),
  })
  .passthrough();

export type StopHookPayload = z.infer<typeof stopHookPayloadSchema>;

/** Parse the hook's stdin; empty, invalid JSON or a non-object is `{}`. */
export function parseStopHookPayload(raw: string | undefined): StopHookPayload {
  const text = (raw ?? '').trim();
  if (text === '') return {};
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return {};
  const parsed = stopHookPayloadSchema.safeParse(doc);
  return parsed.success ? parsed.data : {};
}

export interface StopHookInput {
  readonly violations: readonly Violation[];
  readonly mode: 'enforce' | 'observe';
  readonly stopHookActive: boolean;
}

/**
 * - `pass`: nothing active — exit 0, silent;
 * - `observe`: violations reported, not blocking (mode=observe) — exit 0;
 * - `block`: the agent must fix the violations before stopping — exit 2;
 * - `escalate`: it would block, but the agent already continued once because
 *   of this hook — exit 0 and hand over to the human (circuit breaker).
 */
export interface StopHookDecision {
  readonly kind: 'pass' | 'observe' | 'block' | 'escalate';
  /** The non-acknowledged violations. */
  readonly violations: readonly Violation[];
}

/** Same blocking rule as `specode check`'s exit code, plus the breaker. */
export function decideStopHook(input: StopHookInput): StopHookDecision {
  const violations = input.violations.filter((v) => v.acknowledged !== true);
  if (violations.length === 0) return { kind: 'pass', violations };
  // A governance violation blocks in any mode: the edit may be the one that set mode=observe.
  const blocks = input.mode === 'enforce' || violations.some(isGovernanceViolation);
  if (!blocks) return { kind: 'observe', violations };
  return { kind: input.stopHookActive ? 'escalate' : 'block', violations };
}

export function stopHookExitCode(d: StopHookDecision): 0 | 2 {
  return d.kind === 'block' ? 2 : 0;
}
