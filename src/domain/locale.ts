/**
 * Output language of human-facing text (terminal and Decision Card).
 * `--json` output is never localized. Pure module: the environment is
 * passed in, never read here.
 */

export type Locale = 'en' | 'ja';

export const LOCALES: readonly Locale[] = ['en', 'ja'];

/**
 * A locale tag (`ja`, `ja_JP.UTF-8`, `en-US`, `C`, `POSIX`) → a supported
 * locale; null for an empty or unsupported tag.
 */
export function parseLocaleTag(raw: string | undefined): Locale | null {
  const tag = (raw ?? '').trim().toLowerCase();
  if (tag === '') return null;
  const lang = tag.split(/[_.@-]/)[0] ?? '';
  if (lang === 'ja') return 'ja';
  if (lang === 'en' || lang === 'c' || lang === 'posix') return 'en';
  return null;
}

/**
 * Precedence: `SPECODE_LANG` → specode.yaml `language` → the POSIX locale
 * (the first non-empty of LC_ALL, LC_MESSAGES, LANG) → English. An
 * unsupported `SPECODE_LANG` is skipped; an unsupported OS locale is English.
 */
export function resolveLocale(env: Readonly<Record<string, string | undefined>>, configured?: Locale): Locale {
  const override = parseLocaleTag(env['SPECODE_LANG'] ?? env['CODESPEC_LANG']);
  if (override !== null) return override;
  if (configured !== undefined) return configured;
  const os = [env['LC_ALL'], env['LC_MESSAGES'], env['LANG']].find((v) => v !== undefined && v.trim() !== '');
  return parseLocaleTag(os) ?? 'en';
}
