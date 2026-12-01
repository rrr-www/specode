/**
 * docLinks: deterministic verification of machine-checkable references in
 * documentation (extraction lives in doc-link-extract.ts). Broken claims
 * are DOC_LINK violations; resolved references feed an advisory card
 * section listing the docs that point at files the PR changed.
 * Pure module — existence and file texts arrive via DocLinkContext.
 */

import { extractDocRefs, headingSlugs } from './doc-link-extract.js';
import type { DocFile, ExtractedDocRef } from './doc-link-extract.js';
import { capped } from './decision-card-insights.js';
import { mdCode } from './markdown-safe.js';
import { cardText } from './decision-card-text.js';
import type { CardText } from './decision-card-text.js';
import { comparePaths, toPosixPath } from './types.js';
import type { PosixPath, Violation } from './types.js';

export { extractDocRefs, headingSlugs, slugifyHeading } from './doc-link-extract.js';
export type { DocFile, DocRefKind, ExtractedDocRef } from './doc-link-extract.js';

export interface DocLinkContext {
  readonly exists: (p: string) => boolean;
  /** True when `p` is a directory containing at least one repo file. */
  readonly isDir: (p: string) => boolean;
  /** Text of a repo file; null when unreadable. */
  readonly textOf: (p: string) => string | null;
  readonly commands: ReadonlySet<string>;
  readonly configKeys: ReadonlySet<string>;
}

/** A verified doc→code reference (for the advisory card section). */
export interface DocRef {
  readonly doc: PosixPath;
  readonly target: PosixPath;
}

export type DocLinkViolationKind =
  | 'broken_link'
  | 'missing_anchor'
  | 'unknown_command'
  | 'unknown_config_key'
  | 'broken_marker'
  | 'unsupported_ref';

export interface DocLinkViolation extends Violation {
  readonly code: 'DOC_LINK';
  readonly kind: DocLinkViolationKind;
  readonly file: PosixPath;
  readonly line: number;
}

export interface DocLinkResult {
  readonly violations: readonly DocLinkViolation[];
  readonly links: readonly DocRef[];
}

const MD_EXT = /\.(md|markdown)$/i;
const L_ANCHOR = /^L(\d+)$/;

function countLines(text: string): number {
  return text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

const WHY =
  'Docs are part of the contract surface: a link to nothing, a phantom command, or a misspelled config key teaches a workflow that does not exist.';

function violation(
  kind: DocLinkViolationKind,
  file: PosixPath,
  line: number,
  message: string,
  fix: string,
): DocLinkViolation {
  return { code: 'DOC_LINK', kind, file, line, message, why: WHY, fix };
}

function checkRef(r: ExtractedDocRef, ctx: DocLinkContext): DocLinkViolation | 'linked' | null {
  const fix = `Update ${r.file}:${r.line} to point at an existing path — or remove the reference.`;
  if (r.kind === 'command')
    return r.command !== undefined && !ctx.commands.has(r.command)
      ? violation('unknown_command', r.file, r.line, `Docs reference an unknown command: \`specode ${r.command}\``, `Fix the command name at ${r.file}:${r.line} — \`specode --help\` lists the real ones.`)
      : null;
  if (r.kind === 'configKey')
    return r.key !== undefined && !ctx.configKeys.has(r.key)
      ? violation('unknown_config_key', r.file, r.line, `Docs show an unknown specode.yaml key: ${r.key}`, `Rename "${r.key}" to a documented key or drop it at ${r.file}:${r.line}.`)
      : null;
  if (r.kind === 'marker' && r.unsupported === true)
    return violation('unsupported_ref', r.file, r.line, `specode:ref payload cannot be verified: ${r.raw}`, `Rewrite the marker at ${r.file}:${r.line} as \`<!-- specode:ref path[:line] -->\`.`);
  const target = r.target ?? '';
  const kind = r.kind === 'marker' ? 'broken_marker' : 'broken_link';
  if (!ctx.exists(target)) {
    // A link may point at a directory (GitHub renders its listing); markers
    // pin a file, so they stay file-only.
    if (r.kind === 'link' && ctx.isDir(target)) {
      // Anchors on a directory page only resolve through its rendered README.
      if (r.anchor !== undefined && r.anchor !== '') {
        const readme = L_ANCHOR.test(r.anchor) ? null : ctx.textOf(`${target}/README.md`);
        if (readme === null || !headingSlugs(readme).has(r.anchor))
          return violation('missing_anchor', r.file, r.line, `Anchor #${r.anchor} on directory ${target} resolves only through ${target}/README.md`, fix);
      }
      return null;
    }
    return violation(kind, r.file, r.line, `Docs reference a ${r.kind === 'marker' ? 'specode:ref' : 'link'} target that does not exist: ${r.raw}`, fix);
  }
  if (r.kind === 'marker' && r.targetLine !== undefined) {
    const text = ctx.textOf(target);
    if (text === null || r.targetLine < 1 || r.targetLine > countLines(text))
      return violation('broken_marker', r.file, r.line, `specode:ref line ${r.targetLine} is past the end of ${target}`, fix);
  }
  if (r.anchor !== undefined && r.anchor !== '') {
    const lm = L_ANCHOR.exec(r.anchor);
    if (lm !== null) {
      const text = ctx.textOf(target);
      const n = Number(lm[1]);
      if (text === null || n < 1 || n > countLines(text))
        return violation('missing_anchor', r.file, r.line, `Anchor ${r.anchor} is past the end of ${target}`, fix);
      return 'linked';
    }
    if (!MD_EXT.test(target))
      return violation('missing_anchor', r.file, r.line, `Anchor #${r.anchor} on ${target} — only #L<n> anchors resolve on non-markdown files`, fix);
    const text = ctx.textOf(target);
    if (text === null || !headingSlugs(text).has(r.anchor))
      return violation('missing_anchor', r.file, r.line, `Anchor #${r.anchor} matches no heading in ${target}`, fix);
  }
  return 'linked';
}

/** Verify already-extracted references against the repository. Deterministic. */
export function checkDocRefs(refs: readonly ExtractedDocRef[], ctx: DocLinkContext): DocLinkResult {
  const violations: DocLinkViolation[] = [];
  const links: DocRef[] = [];
  for (const r of refs) {
    const res = checkRef(r, ctx);
    if (res === 'linked') links.push({ doc: r.file, target: toPosixPath(r.target ?? '') });
    else if (res !== null) violations.push(res);
  }
  const seen = new Set<string>();
  const uniq = violations
    .filter((v) => !seen.has(`${v.file}:${v.line}:${v.kind}:${v.message}`) && seen.add(`${v.file}:${v.line}:${v.kind}:${v.message}`) !== undefined)
    .sort((a, b) => comparePaths(a.file, b.file) || a.line - b.line || comparePaths(a.kind, b.kind) || comparePaths(a.message, b.message));
  const seenLinks = new Set<string>();
  const uniqLinks = links
    .filter((l) => !seenLinks.has(`${l.doc}→${l.target}`) && seenLinks.add(`${l.doc}→${l.target}`) !== undefined)
    .sort((a, b) => comparePaths(a.doc, b.doc) || comparePaths(a.target, b.target));
  return { violations: uniq, links: uniqLinks };
}

/** Extract every doc's references, then verify them all. Deterministic. */
export function checkDocLinks(docs: readonly DocFile[], ctx: DocLinkContext): DocLinkResult {
  return checkDocRefs(
    docs.flatMap((d) => extractDocRefs(d.path, d.text, ctx.configKeys)),
    ctx,
  );
}

/** Doc→target pairs whose target is among `changedPaths`, sorted + deduped. */
export function docsReferencing(links: readonly DocRef[], changedPaths: readonly string[]): DocRef[] {
  const changed = new Set(changedPaths);
  const seen = new Set<string>();
  return links
    .filter((l) => {
      const k = `${l.doc}→${l.target}`;
      return changed.has(l.target as string) && !seen.has(k) && seen.add(k) !== undefined;
    })
    .sort((a, b) => comparePaths(a.doc, b.doc) || comparePaths(a.target, b.target));
}

const MAX_CARD_DOCREFS = 10;

/** Advisory card section; empty when no changed file is referenced. */
export function renderDocLinks(
  links: readonly DocRef[],
  changedPaths: readonly string[],
  items: number,
  t: number,
  T: CardText = cardText('en'),
): string[] {
  const refs = docsReferencing(links, changedPaths);
  if (refs.length === 0) return [];
  const D = T.docLinks;
  return [
    D.heading,
    '',
    D.intro,
    '',
    ...capped(refs, Math.min(MAX_CARD_DOCREFS, items), (r) => `- ${mdCode(r.doc, t)} → ${mdCode(r.target, t)}`, 'files', T),
    '',
  ];
}
