/**
 * Template data loader. The YAML/Markdown `specode init` ships to users is
 * plain data under src/templates/ — kept out of the bundle so it costs zero
 * bytes in the minified cli.js. The relative anchor resolves to
 * src/templates/ under vitest and to dist/templates/ in the shipped bundle
 * (scripts/postbuild.mjs copies it there); both are exactly one level below
 * the file carrying this URL expression.
 */

import { readFileSync } from 'node:fs';

/** Text of one bundled template (e.g. 'specode.yml', 'skills/specode-frame.md'). LF-normalized: a CRLF checkout (Windows autocrlf) must not leak into the files init installs. */
export function templateText(name: string): string {
  try {
    return readFileSync(new URL(`./templates/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  } catch {
    throw new Error(
      `template "${name}" is missing next to the CLI — reinstall specode or restore the templates directory that ships alongside the bundle.`,
    );
  }
}
