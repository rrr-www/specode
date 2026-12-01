/**
 * Deterministic blast radius: which repo files pull a changed file in,
 * transitively. Pure — the import graph is built from file text only, so
 * `check`'s resolution rules (`resolveImport` / `extractImports`) decide
 * what counts as an edge. No fs, no clock.
 */
import { extractImports, extractImportsWithMembers } from './import-extract.js';
import { resolveImport } from './import-resolve.js';
import { comparePaths, dialectForPath, isJsxPath, languageOfDialect, toPosixPath } from './types.js';
import type { Language, PosixPath } from './types.js';

/** A source file's text, for building the graph. */
export interface ImpactSourceFile {
  readonly path: PosixPath;
  readonly text: string;
}

/** One changed file's blast radius. `direct` ⊆ `dependents`; both sorted. */
export interface ImpactFileReport {
  readonly file: PosixPath;
  readonly direct: readonly PosixPath[];
  readonly dependents: readonly PosixPath[];
}

// Extensions a file may be imported under (longest first so `.d.ts` wins).
const TS_EXTS = ['.d.ts', '.mts', '.cts', '.tsx', '.ts', '.mjs', '.cjs', '.jsx', '.js'] as const;
const TS_TO_JS: Readonly<Record<string, string>> = { '.ts': '.js', '.tsx': '.jsx', '.mts': '.mjs', '.cts': '.cjs' };
const INDEX_FILE = /^index\.[cm]?[jt]sx?$/;
const INIT_FILE = /^__init__\.pyi?$/;

/**
 * Names a file can be imported by: itself, extensionless, its `.js` cousin
 * (NodeNext `import './a.js'` → `a.ts`), and the directory for index/init
 * files. Deterministic and language-aware.
 */
export function importableKeys(path: PosixPath, lang: Language): readonly string[] {
  const keys = new Set<string>([path]);
  const ext =
    lang === 'python'
      ? path.endsWith('.pyi')
        ? '.pyi'
        : path.endsWith('.py')
          ? '.py'
          : null
      : (TS_EXTS.find((e) => path.endsWith(e)) ?? null);
  if (ext !== null) {
    keys.add(path.slice(0, -ext.length));
    const js = lang === 'python' ? undefined : TS_TO_JS[ext];
    if (js !== undefined) keys.add(path.slice(0, -ext.length) + js);
  }
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (INDEX_FILE.test(base) || INIT_FILE.test(base)) {
    const dir = path.slice(0, path.length - base.length - 1);
    if (dir !== '') keys.add(dir);
  }
  return [...keys];
}

/** Candidate repo paths a Python `from <spec> import <names>` may denote. */
function pythonCandidates(fromFile: PosixPath, specifier: string, names: readonly string[]): readonly string[] {
  if (specifier.startsWith('.')) {
    const dots = specifier.match(/^\.+/)![0].length;
    const slash = fromFile.lastIndexOf('/');
    let dir = slash === -1 ? '' : fromFile.slice(0, slash);
    for (let i = 1; i < dots; i += 1) dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    const rest = specifier.slice(dots).replaceAll('.', '/');
    const root = rest === '' ? dir : dir === '' ? rest : `${dir}/${rest}`;
    return [root, ...names.map((n) => (root === '' ? n : `${root}/${n}`))];
  }
  const root = specifier.replaceAll('.', '/');
  return [root, ...names.map((n) => `${root}/${n}`)];
}

/**
 * Build the reverse import graph (imported file → its importers) over the
 * given source files. Only `dialectForPath` files take part. Package and
 * `node:` specifiers are external, so they add no edge.
 */
export function buildDependents(files: readonly ImpactSourceFile[]): ReadonlyMap<PosixPath, ReadonlySet<PosixPath>> {
  const keyIndex = new Map<string, PosixPath>();
  const langs = new Map<PosixPath, Language>();
  for (const f of files) {
    const dialect = dialectForPath(f.path);
    if (dialect === null) continue;
    const lang = languageOfDialect(dialect);
    langs.set(f.path, lang);
    for (const key of importableKeys(f.path, lang)) {
      if (!keyIndex.has(key)) keyIndex.set(key, f.path);
    }
  }
  const edges = new Map<PosixPath, Set<PosixPath>>();
  const add = (target: PosixPath, importer: PosixPath): void => {
    if (target === importer) return;
    const set = edges.get(target) ?? new Set<PosixPath>();
    set.add(importer);
    edges.set(target, set);
  };
  for (const f of files) {
    const lang = langs.get(f.path);
    if (lang === undefined) continue;
    const jsx = isJsxPath(f.path);
    const candidates: string[] = [];
    if (lang === 'python') {
      for (const ref of extractImportsWithMembers(f.text, lang, { jsx })) {
        candidates.push(...pythonCandidates(f.path, ref.specifier, ref.members ?? ref.names ?? []));
      }
    } else {
      for (const ref of extractImports(f.text, lang, { jsx })) {
        const resolved = resolveImport(f.path, ref.specifier, lang, ref.base);
        if (resolved.repoPath !== null) candidates.push(resolved.repoPath);
        // TS `require('src/x')` under a baseUrl resolves as a package name;
        // root-relative repo paths are rare enough to skip deterministically.
      }
    }
    for (const candidate of candidates) {
      const target = keyIndex.get(candidate);
      if (target !== undefined) add(target, f.path);
    }
  }
  return edges;
}

/** Transitive dependents of each changed file — the blast radius. */
export function impactOf(
  changed: readonly PosixPath[],
  edges: ReadonlyMap<PosixPath, ReadonlySet<PosixPath>>,
): readonly ImpactFileReport[] {
  return changed.map((file) => {
    const direct = [...(edges.get(file) ?? [])].sort(comparePaths);
    const seen = new Set<PosixPath>(direct);
    const queue = [...direct];
    while (queue.length > 0) {
      const next = queue.shift()!;
      for (const dependent of edges.get(next) ?? []) {
        if (dependent !== file && !seen.has(dependent)) {
          seen.add(dependent);
          queue.push(dependent);
        }
      }
    }
    return { file, direct, dependents: [...seen].sort(comparePaths) };
  });
}

/** Normalize a user-supplied target; null when it escapes the repo root. */
export function normalizeImpactTarget(raw: string): PosixPath | null {
  const normalized = toPosixPath(raw);
  if (normalized === '' || normalized.startsWith('/') || normalized === '..' || normalized.startsWith('../')) return null;
  return normalized;
}
