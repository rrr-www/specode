/**
 * Shared domain primitives: Result type, branded types, violation shape.
 * Pure module — no I/O, no Node builtins, no Date.now/Math.random.
 */

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

declare const posixPathBrand: unique symbol;

/** A path guaranteed to use `/` separators (no leading `./`, no `\\`). */
export type PosixPath = string & { readonly [posixPathBrand]: 'PosixPath' };

/** Normalize any filesystem-style path to a PosixPath. */
export function toPosixPath(path: string): PosixPath {
  let p = path.replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p as PosixPath;
}

/**
 * Deterministic code-unit ordering. `localeCompare` collates by locale rules
 * (e.g. 'a-b' vs 'a_b') which varies across environments and can treat distinct
 * strings as equal — both break manifest/violation determinism.
 */
export function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type ViolationCode =
  | 'CONFIG_ERROR'
  | 'GIT_ERROR'
  | 'ESCAPE_HATCH'
  | 'SPEC_LOCK_VIOLATION'
  | 'SPEC_IMPL_COUPLED'
  | 'SHA_MISMATCH'
  | 'BOUNDARY_VIOLATION'
  | 'EVIDENCE_MISSING'
  | 'EVIDENCE_STALE'
  | 'EVIDENCE_FAILED'
  | 'EVIDENCE_COMMAND_MISMATCH'
  | 'EVIDENCE_INVALID'
  | 'MUTATION_BUDGET_EXCEEDED'
  | 'REMEDIATION_SCOPE_VIOLATION'
  | 'REMEDIATION_STUCK'
  | 'SLOP'
  | 'GC_ENTROPY'
  | 'DOC_LINK';

/**
 * A single user-facing rule violation. Follows the CLI UX convention:
 * machine code + file:line + detected/why/fix.
 */
export interface Violation {
  readonly code: ViolationCode;
  readonly file?: PosixPath;
  readonly line?: number;
  readonly snippet?: string;
  /** What was detected, e.g. "an `any`-cast bypasses the type system". */
  readonly message: string;
  /** Why this matters. */
  readonly why: string;
  /** Single-action fix instruction. */
  readonly fix: string;
  /** Set when the violation is acknowledged (e.g. spec-change-approved). */
  readonly acknowledged?: boolean;
}

/** File extensions mapped to a scan language. */
export type Language = 'typescript' | 'python';

const TS_EXTENSIONS = new Set(['ts', 'tsx', 'mts', 'cts']);
const PY_EXTENSIONS = new Set(['py', 'pyi']);

/** Detect scan language from a file path's extension. */
export function languageForPath(path: string): Language | null {
  const idx = path.lastIndexOf('.');
  if (idx < 0) return null;
  const ext = path.slice(idx + 1).toLowerCase();
  if (TS_EXTENSIONS.has(ext)) return 'typescript';
  if (PY_EXTENSIONS.has(ext)) return 'python';
  return null;
}

/**
 * Lexical dialect for source scanners. `js` shares the TS lexer and the
 * `typescript` config language but skips type-assertion rules. Kept separate
 * from `languageForPath` so spec-lock test counting and mutate are unaffected.
 */
export type SourceDialect = 'ts' | 'js' | 'python';

const JS_EXTENSIONS = new Set(['js', 'jsx', 'mjs', 'cjs']);

export function dialectForPath(path: string): SourceDialect | null {
  const lang = languageForPath(path);
  if (lang === 'typescript') return 'ts';
  if (lang === 'python') return 'python';
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return path.includes('.') && JS_EXTENSIONS.has(ext) ? 'js' : null;
}

const JSX_PATH = /\.[cm]?[jt]sx$/i;

/**
 * True for files the TS/JS lexer must read with JSX on (`.tsx`, `.jsx`).
 * Never for `.ts`: there `<T>x` is a type assertion, not a tag. The one
 * decision shared by escape-hatch detection and test counting.
 */
export function isJsxPath(path: string): boolean {
  return JSX_PATH.test(path);
}

/** Config/scanner language a dialect belongs to. */
export function languageOfDialect(d: SourceDialect): Language {
  return d === 'python' ? 'python' : 'typescript';
}

/**
 * Guaranteed element access — for indexes and regex groups that are
 * non-empty by construction (bounds-checked loops, mandatory groups).
 * Throws on absence instead of silently degrading, like `!` but honest.
 */
export function at<T>(arr: readonly T[], i: number): T {
  const v = arr[i];
  if (v === undefined) throw new Error(`index out of bounds: ${i}`);
  return v;
}
