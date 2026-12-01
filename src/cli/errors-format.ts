/**
 * Rendering for CliFailure — the coded block (AGENTS.md §4): marker + code +
 * location, then Detected / Why / Fix and issues. Identical in text and
 * `--json` adjacent paths.
 */

import { LABELS, paint, sanitize } from './formatter.js';
import { translateCli } from './i18n-ja.js';
import type { Locale } from '../domain/locale.js';
import type { CliFailure } from './errors.js';

/** The coded block (AGENTS.md §4): marker + code + location, then Detected / Why / Fix and issues. */
function formatBlock(marker: string, f: CliFailure, color: boolean, locale: Locale): string {
  const t = (s: string): string => translateCli(s, locale);
  const L = LABELS[locale];
  const loc = f.file !== undefined ? `  ${paint(color, 'cyan', `${f.file}${f.line !== undefined ? `:${f.line}` : ''}`)}` : '';
  const lines = [
    `${marker} ${paint(color, 'bold', f.code)}${loc}`,
    `  ${L.detected}: ${sanitize(t(f.message))}`,
    `  ${L.why}: ${t(f.why)}`,
    `  ${L.fix}: ${t(f.fix)}`,
  ];
  for (const i of f.issues ?? []) {
    lines.push(`  - ${sanitize(i.path)}: ${sanitize(t(i.message))}`);
    // The top-level fix is often derived from the first issue: repeating the
    // same sentence under it is noise, not information.
    if (i.fix !== f.fix) lines.push(`    ${L.fix}: ${sanitize(t(i.fix))}`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatFailure(f: CliFailure, color: boolean, locale: Locale = 'en'): string {
  return formatBlock(paint(color, 'red', '✖'), f, color, locale);
}

/** A warning keeps the coded block but reads ⚠, not ✖ — the command still succeeded. */
export function formatWarning(f: CliFailure, color: boolean, locale: Locale = 'en'): string {
  return formatBlock(paint(color, 'yellow', '⚠'), f, color, locale);
}
