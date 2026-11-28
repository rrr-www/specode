/**
 * Render-time translation of English messages. Detectors keep producing
 * English (the stable `--json` contract); human output is translated here
 * by exact phrase or by template, and anything without an entry is shown
 * in English. Captured parts (paths, names, numbers) are copied verbatim.
 * Pure module.
 */

import type { Locale } from './locale.js';
import type { Violation } from './types.js';
import { JA_DOMAIN_CATALOG } from './i18n-ja.js';

export interface Template {
  /** Anchored pattern over the whole English text. */
  readonly re: RegExp;
  /** Japanese text built from the captures (never from `String.replace` patterns). */
  readonly ja: (m: readonly string[]) => string;
}

export interface Catalog {
  readonly exact: ReadonlyMap<string, string>;
  readonly templates: readonly Template[];
}

/** Translate one text with the given catalogs; unchanged for English or without an entry. */
export function translateWith(text: string, locale: Locale, catalogs: readonly Catalog[]): string {
  if (locale === 'en') return text;
  for (const c of catalogs) {
    const hit = c.exact.get(text);
    if (hit !== undefined) return hit;
  }
  for (const c of catalogs) {
    for (const t of c.templates) {
      const m = t.re.exec(text);
      if (m !== null) return t.ja(m.map((g) => g ?? ''));
    }
  }
  return text;
}

/** Translate a message produced by the domain layer. */
export function translateText(text: string, locale: Locale): string {
  return translateWith(text, locale, [JA_DOMAIN_CATALOG]);
}

/** A violation with message / Why / Fix in `locale`; every other field is kept. */
export function localizeViolation<V extends Violation>(v: V, locale: Locale): V {
  if (locale === 'en') return v;
  return {
    ...v,
    message: translateText(v.message, locale),
    why: translateText(v.why, locale),
    fix: translateText(v.fix, locale),
  };
}
