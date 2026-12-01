/**
 * Deep-merge machinery for preset fragments and user config: arrays union
 * (deduped, base order first; same-`name` objects replaced by overlay),
 * objects merge recursively, scalars and undefined-in-overlay fall back
 * correctly. Prototype-polluting keys are dropped on every level.
 * Pure module.
 */

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNamedObject(v: unknown): v is { name: string } {
  return isPlainObject(v) && typeof v['name'] === 'string';
}

function mergeArrays(base: readonly unknown[], overlay: readonly unknown[]): unknown[] {
  const out: unknown[] = [...base];
  for (const item of overlay) {
    if (isNamedObject(item)) {
      const idx = out.findIndex((o) => isNamedObject(o) && o.name === item.name);
      if (idx >= 0) {
        out[idx] = item;
        continue;
      }
    }
    if (!out.some((o) => JSON.stringify(o) === JSON.stringify(item))) out.push(item);
  }
  return out;
}

/** Keys that must never be copied from untrusted config/preset objects. */
const BLOCKED_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function mergeConfigObjects(base: unknown, overlay: unknown): unknown {
  if (isPlainObject(base) && isPlainObject(overlay)) {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(overlay)) {
      if (BLOCKED_MERGE_KEYS.has(k)) continue;
      out[k] = k in out ? mergeConfigObjects(out[k], v) : v;
    }
    return out;
  }
  if (Array.isArray(base) && Array.isArray(overlay)) return mergeArrays(base, overlay);
  return overlay === undefined ? base : overlay;
}

/** Fold preset fragments under the user object (user wins). */
export function mergeWithPresets(userObj: unknown, fragments: readonly unknown[]): unknown {
  let merged: unknown = {};
  for (const f of fragments) merged = mergeConfigObjects(merged, f);
  return mergeConfigObjects(merged, userObj);
}
