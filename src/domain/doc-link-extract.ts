/**
 * docLinks extraction: pull machine-checkable references out of markdown —
 * internal links & anchors, `` `specode <cmd>` `` names, top-level keys of
 * specode-looking yaml fences, and `<!-- specode:ref path[:line] -->`
 * markers. Pure module — verification lives in doc-link.ts.
 */

import { parse as parseYaml } from 'yaml';
import { parseTestRef } from './spec-test-link.js';
import { CONFIG_TOP_KEYS } from './config-schema.js';
import type { PosixPath } from './types.js';

export type DocRefKind = 'link' | 'marker' | 'command' | 'configKey';

export interface ExtractedDocRef {
  readonly kind: DocRefKind;
  readonly file: PosixPath;
  /** 1-based line of the reference inside the doc. */
  readonly line: number;
  readonly raw: string;
  /** link / marker: resolved repo-relative POSIX target. */
  readonly target?: string;
  readonly targetLine?: number;
  readonly anchor?: string;
  readonly command?: string;
  readonly key?: string;
  /** Marker payload a doc ref cannot express (test names, escapes). */
  readonly unsupported?: boolean;
}

export interface DocFile {
  readonly path: PosixPath;
  readonly text: string;
}

/** GitHub-style heading slug: lowercase, punctuation stripped, spaces → '-'. */
export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '')
    .replace(/ /g, '-');
}

const ATX = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/;
const SETEXT = /^ {0,3}(=+|-+)\s*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const CODE_SPAN = /`([^`\n]+)`/g;
const MD_LINK = /!?\[[^\]]*\]\((?:<([^>]+)>|([^)\s]+))(?:\s[^)]*)?\)/g;
const MARKER = /<!--\s*specode:ref(?=[\s-])\s*([^>]*?)\s*-->/g;
const SPEC_CMD = /\bspecode\s+([a-z][a-z0-9-]*)(?![\w-])/g;
/** `specode <cmd>` at the start of a shell-fence line (optional `$` / `npx [-y]`). */
const FENCE_CMD = /^\s*(?:\$\s*)?(?:npx\s+(?:-y\s+)?)?specode\s+([a-z][a-z0-9-]*)(?![\w-])/;
/** Fence info strings whose bodies may contain runnable specode commands. */
const SHELL_INFO = new Set(['', 'bash', 'sh', 'shell', 'zsh', 'console', 'terminal', 'shell-session']);
const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** First word of a fence info string, normalised (`{bash}` / `bash,x` → 'bash'). */
function fenceInfo(fence: RegExpExecArray): string {
  return (fence[2] ?? '').trim().toLowerCase().replace(/^[{.]*/, '').split(/[\s,}]/)[0] ?? '';
}

function isFenceClose(line: string, fence: RegExpExecArray): boolean {
  const close = FENCE_CLOSE.exec(line);
  return close?.[1] !== undefined && close[1][0] === fence[1]?.[0] && close[1].length >= (fence[1]?.length ?? 0);
}

/** Slugs of all headings outside fenced code, `-1`-suffixed on repeats. */
export function headingSlugs(markdown: string): ReadonlySet<string> {
  const slugs = new Set<string>();
  const seen = new Map<string, number>();
  const add = (base: string): void => {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    slugs.add(n === 0 ? base : `${base}-${n}`);
  };
  let fence: RegExpExecArray | null = null;
  /** Last non-blank line outside a fence — the setext heading text candidate. */
  let prevText: string | null = null;
  for (const line of markdown.split('\n')) {
    if (fence !== null) {
      if (isFenceClose(line, fence)) fence = null;
      continue;
    }
    fence = FENCE_OPEN.exec(line);
    if (fence !== null) continue;
    if (line.trim() === '') {
      prevText = null;
      continue;
    }
    // `=`/`-` run right under a paragraph line is a setext h1/h2 — but not
    // under a list item, quote, table row, or another block element.
    if (SETEXT.test(line) && prevText !== null && !/^\s*(?:>|[-*+] |\d+[.)] |\||#)/.test(prevText)) {
      add(slugifyHeading(prevText));
      prevText = null;
      continue;
    }
    const h = ATX.exec(line);
    if (h?.[1] !== undefined) {
      add(slugifyHeading(h[1]));
      prevText = null;
      continue;
    }
    prevText = line;
  }
  return slugs;
}

/** Normalise a relative join; null when `..` climbs above the repo root. */
function normalizePath(p: string): string | null {
  const out: string[] = [];
  for (const s of p.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(s);
  }
  return out.join('/');
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

type LinkTarget = { readonly path: string; readonly anchor?: string } | 'external' | 'escape';

/** Resolve a markdown link target relative to the containing doc. */
function resolveLink(doc: PosixPath, target: string): LinkTarget {
  if (SCHEME.test(target)) return 'external';
  let t = target;
  let anchor: string | undefined;
  const h = t.indexOf('#');
  if (h >= 0) {
    anchor = safeDecode(t.slice(h + 1));
    t = t.slice(0, h);
  }
  const q = t.indexOf('?');
  if (q >= 0) t = t.slice(0, q);
  t = safeDecode(t);
  const dir = doc.includes('/') ? (doc as string).slice(0, (doc as string).lastIndexOf('/')) : '';
  const joined = t === '' ? (doc as string) : t.startsWith('/') ? t.slice(1) : `${dir === '' ? '' : `${dir}/`}${t}`;
  const norm = normalizePath(joined);
  if (norm === null) return 'escape';
  return anchor === undefined ? { path: norm } : { path: norm, anchor };
}

/** Top-level keys of a yaml block → refs, only when a known key is present. */
function collectYamlKeys(
  refs: ExtractedDocRef[],
  file: PosixPath,
  firstLine: number,
  lines: readonly string[],
  configKeys: ReadonlySet<string>,
): void {
  let body: unknown;
  try {
    body = parseYaml(lines.join('\n'));
  } catch {
    return;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return;
  const keys = Object.keys(body);
  if (!keys.some((k) => configKeys.has(k))) return;
  for (const key of keys) {
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const at = lines.findIndex((l) => new RegExp(`^["']?${esc}["']?\\s*:`).test(l));
    refs.push({ kind: 'configKey', file, line: firstLine + Math.max(at, 0), raw: key, key });
  }
}

/**
 * Extract every verifiable reference a doc makes. Fenced code is scanned
 * for yaml top-level keys and — in shell-ish fences — line-start `specode`
 * commands; prose is scanned for `` `specode` `` commands, markers, and
 * links — in that order, each match blanked so a link inside a code span
 * cannot masquerade as prose.
 */
export function extractDocRefs(
  file: PosixPath,
  markdown: string,
  configKeys: ReadonlySet<string> = CONFIG_TOP_KEYS,
): ExtractedDocRef[] {
  const refs: ExtractedDocRef[] = [];
  let fence: RegExpExecArray | null = null;
  let yamlStart = 0;
  const yamlLines: string[] = [];
  for (const [i, raw] of markdown.split('\n').entries()) {
    const n = i + 1;
    if (fence === null) {
      fence = FENCE_OPEN.exec(raw);
      if (fence !== null) {
        yamlStart = n + 1;
        yamlLines.length = 0;
        continue;
      }
    } else {
      if (isFenceClose(raw, fence)) {
        if (/^ya?ml(?:\s|$)/.test((fence[2] ?? '').trim())) collectYamlKeys(refs, file, yamlStart, yamlLines, configKeys);
        fence = null;
        continue;
      }
      yamlLines.push(raw);
      // Command claims live at line start in shell-ish fences (`specode …`
      // mid-line stays prose — e.g. `echo 'specode is not installed'`).
      if (SHELL_INFO.has(fenceInfo(fence))) {
        const c = FENCE_CMD.exec(raw);
        if (c?.[1] !== undefined) refs.push({ kind: 'command', file, line: n, raw, command: c[1] });
      }
      continue;
    }
    const line = raw
      .replace(CODE_SPAN, (m, span: string) => {
        for (const c of span.matchAll(SPEC_CMD))
          refs.push({ kind: 'command', file, line: n, raw: m, command: c[1] ?? '' });
        return ' '.repeat(m.length);
      })
      .replace(MARKER, (m, payload: string) => {
        const base = { kind: 'marker' as const, file, line: n, raw: m };
        const ref = payload.trim() === '' ? null : parseTestRef(payload.trim());
        if (ref?.kind === 'path' && ref.name === undefined) {
          refs.push({ ...base, target: ref.path, ...(ref.line === undefined ? {} : { targetLine: ref.line }) });
        } else {
          refs.push({ ...base, unsupported: true });
        }
        return ' '.repeat(m.length);
      });
    for (const m of line.matchAll(MD_LINK)) {
      const t = resolveLink(file, m[1] ?? m[2] ?? '');
      if (t === 'external') continue;
      const base = { kind: 'link' as const, file, line: n, raw: m[0] };
      refs.push(t === 'escape' ? { ...base, target: '' } : { ...base, target: t.path, ...(t.anchor === undefined ? {} : { anchor: t.anchor }) });
    }
  }
  return refs;
}
