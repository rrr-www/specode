/**
 * Human-facing colored text output. The `--json` contract lives in json-schema.ts.
 */

import type { Violation } from '../domain/types.js';
import type { Locale } from '../domain/locale.js';
import { localizeViolation } from '../domain/i18n.js';

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
};

export function colorsEnabled(env: Record<string, string | undefined>, isTty: boolean, json: boolean): boolean {
  return isTty && !json && env['NO_COLOR'] === undefined;
}

export function paint(enabled: boolean, color: keyof typeof C, s: string): string {
  return enabled ? `${C[color]}${s}${C.reset}` : s;
}

/** Strip control bytes (except \t and \n) — violation fields carry untrusted text that must never reach the terminal raw. */
export function sanitize(s: string): string {
  return s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/** Labels of a violation or failure block, per output language. */
export const LABELS: Readonly<Record<Locale, { readonly code: string; readonly detected: string; readonly why: string; readonly fix: string; readonly repository: string; readonly acknowledged: string }>> = {
  en: { code: 'Code', detected: 'Detected', why: 'Why', fix: 'Fix', repository: '(repository)', acknowledged: '  (acknowledged)' },
  ja: { code: 'コード', detected: '検出', why: '理由', fix: '直し方', repository: '（リポジトリ）', acknowledged: '  （承認済み）' },
};

/** Render one violation block per AGENTS.md §4 convention. */
export function formatViolation(raw: Violation, color: boolean, locale: Locale = 'en'): string {
  const v = localizeViolation(raw, locale);
  const L = LABELS[locale];
  const loc =
    v.file !== undefined ? `${sanitize(v.file as string)}${v.line !== undefined ? `:${v.line}` : ''}` : L.repository;
  const head = `${paint(color, 'red', '✖')} ${paint(color, 'bold', v.code)}  ${paint(color, 'cyan', loc)}${v.acknowledged === true ? paint(color, 'dim', L.acknowledged) : ''}`;
  const lines = [head, `  ${L.detected}: ${sanitize(v.message)}`, `  ${L.why}: ${sanitize(v.why)}`, `  ${L.fix}: ${sanitize(v.fix)}`];
  if (v.snippet !== undefined) lines.splice(1, 0, `  ${L.code}: ${paint(color, 'dim', sanitize(v.snippet))}`);
  return lines.join('\n');
}

export function formatViolations(violations: readonly Violation[], color: boolean, locale: Locale = 'en'): string {
  return violations.map((v) => formatViolation(v, color, locale)).join('\n\n');
}
