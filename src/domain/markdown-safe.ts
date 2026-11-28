/**
 * Markdown/HTML neutralisation for untrusted text rendered into a GitHub
 * comment (LLM output, file paths, test names, violation messages).
 * Every helper returns a single line: newlines are collapsed, so untrusted
 * text can never start a line (no forged headings, list items or markers).
 * Pure module.
 */

const LINE_BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;
// C0/C1 controls plus bidi overrides/isolates (Trojan-Source style reordering).
const CONTROL = /[\x00-\x08\x0e-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const ZWSP = '\u200b';

/** Collapse line breaks, strip control characters, cap length (deterministic). */
export function flattenText(s: string, max: number): string {
  const flat = s.replace(LINE_BREAKS, ' ').replace(CONTROL, '');
  if (flat.length <= max) return flat;
  let cut = flat.slice(0, Math.max(0, max));
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1); // never split a surrogate pair
  return `${cut}…`;
}

/** Break sequences GitHub would act on even inside literal text. */
function defuse(s: string): string {
  return s
    .replace(/<!--/g, `<${ZWSP}!--`)
    .replace(/specode:decision-card/gi, (m) => `${m.slice(0, 9)}${ZWSP}${m.slice(9)}`);
}

/**
 * Plain inline text: markdown/HTML control characters escaped, `@mentions`,
 * `#123` issue references and `scheme://` autolinks broken with a ZWSP.
 */
export function mdText(s: string, max = 1000): string {
  return defuse(flattenText(s, max))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_[\]|~]/g, '\\$&')
    .replace(/@/g, `@${ZWSP}`)
    .replace(/#(?=\d)/g, `#${ZWSP}`)
    .replace(/:\/\//g, `:${ZWSP}//`);
}

/** Inline code span whose fence is longer than any backtick run inside. */
export function mdCode(s: string, max = 1000): string {
  const body = defuse(flattenText(s, max));
  if (body === '') return '`(empty)`';
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  const pad = body.startsWith('`') || body.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${body}${pad}${fence}`;
}

/**
 * Text that may carry `single-backtick` code spans (our own violation
 * messages embed paths and snippets that way): balanced spans are
 * re-rendered through `mdCode`, everything else through `mdText`.
 */
export function mdRich(s: string, max = 1000): string {
  const parts = flattenText(s, max).split('`');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? '';
    const isCode = i % 2 === 1 && i < parts.length - 1;
    if (isCode) out.push(part === '' ? mdText('``') : mdCode(part, max));
    else out.push(mdText(i % 2 === 1 ? `\`${part}` : part, max));
  }
  return out.join('');
}
