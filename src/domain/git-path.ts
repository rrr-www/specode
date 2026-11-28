/**
 * Paths as git prints them: branding without backslash rewriting, and
 * decoding of git's C-style quoted names. Pure module.
 */

import type { PosixPath } from './types.js';

/**
 * Brand a path that git itself printed. Git paths are already `/`-separated
 * and a backslash is a legal filename byte, so unlike `toPosixPath` this
 * must not rewrite `\` (that turned `src/\346...` into `src//346...`).
 */
export function gitPath(p: string): PosixPath {
  let s = p;
  while (s.startsWith('./')) s = s.slice(2);
  return s as PosixPath;
}

const C_ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '"': '"',
  '\\': '\\',
};

/**
 * Decode a git C-style quoted path (`"src/\343\203\255.ts"`): octal
 * escapes are raw bytes (UTF-8 decoded), plus `\"` `\\` and the C letter
 * escapes. Null when the text is not a well-formed quoted path.
 */
export function decodeGitQuotedPath(raw: string): string | null {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return null;
  const body = raw.slice(1, -1);
  const out: string[] = [];
  let bytes: number[] = [];
  const flush = (): void => {
    if (bytes.length === 0) return;
    out.push(new TextDecoder().decode(Uint8Array.from(bytes)));
    bytes = [];
  };
  for (let i = 0; i < body.length; i += 1) {
    const c = body.charAt(i);
    if (c === '"') return null;
    if (c !== '\\') {
      flush();
      out.push(c);
      continue;
    }
    const oct = /^[0-7]{1,3}/.exec(body.slice(i + 1));
    if (oct !== null) {
      bytes.push(Number.parseInt(oct[0], 8) & 0xff);
      i += oct[0].length;
      continue;
    }
    const mapped = C_ESCAPES[body.charAt(i + 1)];
    if (mapped === undefined) return null;
    flush();
    out.push(mapped);
    i += 1;
  }
  flush();
  return out.join('');
}
