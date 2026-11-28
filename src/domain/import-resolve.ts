/**
 * Import specifier resolution and forbid-entry matching for boundary rules.
 * String-based only (no filesystem): TS-style specifiers expand to candidate
 * files (`.js` → `.ts`, extensionless, `/index`), bare ones are also tried as
 * root-relative paths, Python modules map to `.py` files and packages, and
 * Node builtins match with or without `node:`.
 * Pure module.
 */

import picomatch from 'picomatch';
import { at, toPosixPath } from './types.js';
import type { Language, PosixPath } from './types.js';

export interface ResolvedImport {
  readonly specifier: string;
  /** Repo-relative POSIX path (as written, no extension added) for relative imports, else null. */
  readonly repoPath: PosixPath | null;
  /** Root package name (`prisma`, `@scope/pkg`, `node:fs`, …), else null. */
  readonly packageName: string | null;
}

function dirnameOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

/** Resolve `./`,`../` segments against a base dir; `..` never escapes above root. */
function resolveRel(dir: string, spec: string): string {
  const parts = dir === '' ? [] : dir.split('/');
  for (const seg of spec.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length > 0) parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

/** Root package name: `@scope/pkg` (2 segments), `node:fs`, or first segment. */
function packageRoot(specifier: string): string {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  if (specifier.startsWith('node:')) {
    const rest = specifier.slice(5);
    const i = rest.search(/[/:]/);
    return i < 0 ? specifier : `node:${rest.slice(0, i)}`;
  }
  const i = specifier.indexOf('/');
  return i < 0 ? specifier : specifier.slice(0, i);
}

/**
 * Map a raw specifier to a repo-relative path or a package name. `base` is
 * the directory relative specifiers resolve against, relative to the
 * importing file's directory, when the loader names one (see ImportRef.base).
 */
export function resolveImport(fromFile: PosixPath, specifier: string, lang: Language, base = '.'): ResolvedImport {
  const dir = base === '.' ? dirnameOf(fromFile) : resolveRel(dirnameOf(fromFile), base);
  if (lang === 'python') {
    const rest = specifier.replace(/^\.+/, '');
    const dots = specifier.length - rest.length;
    if (dots > 0) {
      let base = dir;
      for (let i = 1; i < dots; i++) base = dirnameOf(base);
      const joined = rest === '' ? base : [base, ...rest.split('.')].filter((s) => s.length > 0).join('/');
      return { specifier, repoPath: toPosixPath(joined), packageName: null };
    }
    const segs = specifier.split('.');
    return { specifier, repoPath: toPosixPath(segs.join('/')), packageName: segs[0] ?? specifier };
  }
  if (specifier.startsWith('.')) {
    return { specifier, repoPath: toPosixPath(resolveRel(dir, specifier)), packageName: null };
  }
  return { specifier, repoPath: null, packageName: packageRoot(specifier) };
}

// ---------- Node builtins ----------

/** Builtins importable WITHOUT the `node:` prefix (prefix-only ones like `node:test` excluded). */
const NODE_BUILTINS = new Set([
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console', 'constants',
  'crypto', 'dgram', 'diagnostics_channel', 'dns', 'domain', 'events', 'fs', 'http', 'http2',
  'https', 'inspector', 'module', 'net', 'os', 'path', 'perf_hooks', 'process', 'punycode',
  'querystring', 'readline', 'repl', 'stream', 'string_decoder', 'sys', 'timers', 'tls',
  'trace_events', 'tty', 'url', 'util', 'v8', 'vm', 'wasi', 'worker_threads', 'zlib',
]);

/** `node:fs/promises` → `fs/promises`; non-builtins are returned unchanged. */
export function normalizeBuiltin(spec: string): string {
  const bare = spec.startsWith('node:') ? spec.slice(5) : spec;
  return NODE_BUILTINS.has(at(bare.split('/'), 0)) ? bare : spec;
}

/** `node:*` (any), or an unprefixed builtin such as `fs` / `fs/promises`. */
export function isNodeBuiltin(spec: string): boolean {
  return spec.startsWith('node:') || NODE_BUILTINS.has(at(spec.split('/'), 0));
}

// ---------- forbid-entry matching ----------

const GLOB_CHARS = /[*?[\]{}!()|]/;
const JS_TO_TS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['.js', ['.ts', '.tsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
];
const HAS_EXTENSION = /\.(?:[cm]?[jt]sx?|json|css|scss|sass|less|svg|png|jpe?g|gif|webp|html|md|txt|wasm|node|ya?ml)$/i;
const TS_GUESSES = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs'];
const TS_INDEX = ['/index.ts', '/index.tsx', '/index.js', '/index.jsx'];

/** Files a resolved repo path may denote, given TS/Node or Python resolution rules. */
function pathCandidates(path: string, lang: Language): string[] {
  if (lang === 'python') return [path, `${path}.py`, `${path}.pyi`, `${path}/__init__.py`];
  const out = [path];
  for (const [js, tsExts] of JS_TO_TS) {
    if (path.endsWith(js)) out.push(...tsExts.map((t) => path.slice(0, -js.length) + t));
  }
  if (HAS_EXTENSION.test(path)) return out;
  return [...out, ...TS_GUESSES.map((e) => path + e), ...TS_INDEX.map((e) => path + e)];
}

/** `forbidImports` entries are package names unless they look like globs/paths. */
function isPackageSelector(forbid: string): boolean {
  if (forbid.startsWith('@') || forbid.startsWith('node:')) return true;
  if (GLOB_CHARS.test(forbid)) return false;
  return !forbid.includes('/') && !forbid.includes('\\');
}

/** `a/**` also matches `a` itself so users needn't write two patterns. */
function pathMatch(glob: string, path: string): boolean {
  if (picomatch.isMatch(path, glob, { dot: true })) return true;
  return glob.endsWith('/**') && path === glob.slice(0, -3);
}

function packageMatch(forbid: string, r: ResolvedImport, lang: Language): boolean {
  if (r.packageName === forbid) return true;
  if (forbid.endsWith(':') && r.specifier.startsWith(forbid)) return true;
  const js = lang !== 'python';
  if (js && forbid === 'node:' && isNodeBuiltin(r.specifier)) return true;
  const f = js ? normalizeBuiltin(forbid) : forbid;
  const s = js ? normalizeBuiltin(r.specifier) : r.specifier;
  return s === f || s.startsWith(`${f}/`);
}

/** Specifiers that cannot be a root-relative path: scoped/alias (`@/x`, `~/x`, `#x`), absolute, or with a scheme. */
const NOT_ROOT_RELATIVE = /^[@~#/\\]|:/;

/**
 * Repo path a bare TS/JS specifier would denote under a root `baseUrl`
 * (`src/adapters/git` → `src/adapters/git`), so path globs also cover imports
 * written without `./`. Aliases need configuration to map, so none is guessed.
 */
function rootRelativePath(r: ResolvedImport): string | null {
  if (NOT_ROOT_RELATIVE.test(r.specifier)) return null;
  const path = resolveRel('', r.specifier);
  return path === '' ? null : path;
}

/** True when the resolved import is covered by one `forbidImports` entry. */
export function forbidMatches(forbid: string, r: ResolvedImport, lang: Language): boolean {
  const asPackage = isPackageSelector(forbid) || (lang !== 'python' && !GLOB_CHARS.test(forbid) && isNodeBuiltin(forbid));
  if (asPackage && packageMatch(forbid, r, lang)) return true;
  if (isPackageSelector(forbid)) return false;
  const path = r.repoPath ?? (lang === 'python' ? null : rootRelativePath(r));
  return path !== null && pathCandidates(path, lang).some((p) => pathMatch(forbid, p));
}
