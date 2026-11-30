/**
 * Credential shapes that must not be persisted inside a recorded command
 * argv (`.specode/evidence.json` is typically committed). Pure module —
 * same pattern vocabulary as the public-hygiene scanner, tuned for whole
 * argv elements.
 */

const SECRET_ARG_RULES: readonly RegExp[] = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/,
  /\bnpm_[A-Za-z0-9]{30,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i,
  /\b(?:authorization|bearer)\s*[:= ]\s*["']?(?:bearer[ -])?[A-Za-z0-9._~+/=-]{8,}/i,
  /\b(?:password|passwd|api[_-]?key|secret|token)[A-Za-z0-9_-]*\s*[:=]\s*["']?[A-Za-z0-9+/=_-]{8,}/i,
];

const PLACEHOLDER = /^(?:(?:example)+|dummy|placeholder|redacted|your[_-]?[A-Za-z0-9_-]*|x{3,}|\*+|<[^>]+>)$/i;

/** True when a matched credential shape is documentation, not a real value. */
function placeholderValue(arg: string): boolean {
  const value = arg.replace(/^[A-Za-z0-9_-]+\s*[:=]\s*/, '').replace(/^["']|["']$/g, '');
  return PLACEHOLDER.test(value);
}

/** Indices of argv elements that look like credentials (documentation placeholders excluded). */
export function secretLikeArgs(argv: readonly string[]): number[] {
  const out: number[] = [];
  for (const [i, arg] of argv.entries()) {
    if (SECRET_ARG_RULES.some((re) => re.test(arg)) && !placeholderValue(arg)) out.push(i);
  }
  return out;
}
