/**
 * docLinks check: read the configured markdown files, extract their
 * references, preload every referenced target's text, then verify
 * deterministically. Off unless `docLinks` is configured.
 */

import picomatch from 'picomatch';
import { checkDocRefs, extractDocRefs } from '../domain/doc-link.js';
import type { DocFile, DocLinkResult } from '../domain/doc-link.js';
import { CONFIG_TOP_KEYS } from '../domain/config-schema.js';
import { toPosixPath } from '../domain/types.js';
import type { PosixPath } from '../domain/types.js';
import { COMMANDS } from './args.js';
import { readRepoFile } from './pipeline-io.js';

export async function checkDocLinkFiles(
  root: string,
  globs: readonly string[],
  allFiles: readonly PosixPath[],
): Promise<DocLinkResult> {
  const docs: DocFile[] = [];
  for (const p of allFiles) {
    if (!globs.some((g) => picomatch.isMatch(p as string, g, { dot: true }))) continue;
    const text = await readRepoFile(root, p);
    if (text !== null) docs.push({ path: p, text });
  }
  const texts = new Map<string, string>(docs.map((d) => [d.path as string, d.text]));
  // Extract once: refs drive both the target preload and the verification.
  const refs = docs.flatMap((d) => extractDocRefs(d.path, d.text, CONFIG_TOP_KEYS));
  const targets = new Set<string>();
  for (const r of refs)
    if (r.target !== undefined && !texts.has(r.target)) targets.add(r.target);
  await Promise.all(
    [...targets].map(async (p) => {
      const t = await readRepoFile(root, toPosixPath(p));
      if (t !== null) texts.set(p, t);
    }),
  );
  const existing = new Set(allFiles.map(String));
  const dirs = new Set<string>();
  for (const f of existing) {
    let i = f.lastIndexOf('/');
    while (i > 0) {
      dirs.add(f.slice(0, i));
      i = f.slice(0, i).lastIndexOf('/');
    }
  }
  return checkDocRefs(refs, {
    exists: (p) => existing.has(p),
    isDir: (p) => dirs.has(p),
    textOf: (p) => texts.get(p) ?? null,
    commands: new Set(COMMANDS),
    configKeys: CONFIG_TOP_KEYS,
  });
}
