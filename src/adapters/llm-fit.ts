/**
 * Fit prompt content to `llm.maxInputTokensPerCall` using the SAME estimate
 * the budget reservation uses (`estimateTokens`), so whatever is built here
 * is never refused for size afterwards. Pure helpers — no I/O.
 *
 * `estimateTokens(s)` depends only on how many ASCII and non-ASCII UTF-16
 * code units `s` has, so sizes are tracked as those two counts.
 */

import { CHARS_PER_TOKEN, estimateTokens } from '../domain/llm-budget.js';
import { neutralizeUntrusted, wrapUntrusted } from './llm-transport.js';

export const TRUNCATED = '\n[truncated]';

interface Units {
  readonly ascii: number;
  readonly nonAscii: number;
}

function units(text: string): Units {
  let nonAscii = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x7f) nonAscii += 1;
  }
  return { ascii: text.length - nonAscii, nonAscii };
}

/** Same formula as `estimateTokens`, on counts. */
function tokensOf(ascii: number, nonAscii: number): number {
  return Math.ceil(ascii / CHARS_PER_TOKEN) + nonAscii;
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

export interface FitOptions {
  /** Cap for `estimateTokens(frame + result)`. */
  readonly maxTokens: number;
  /** Fixed text sent in the same string as the result (headers, wrappers). */
  readonly frame?: string;
  /** Extra bound on the result's length in UTF-16 code units. */
  readonly maxChars?: number;
}

/**
 * Return `text` when `frame + text` fits; otherwise the longest prefix that
 * fits together with the `[truncated]` marker, never cutting a surrogate
 * pair. Returns '' when not even the marker fits (the caller's cap check
 * then refuses the call).
 */
export function fitToTokens(text: string, options: FitOptions): string {
  const frame = units(options.frame ?? '');
  const maxChars = options.maxChars ?? Number.POSITIVE_INFINITY;
  const whole = units(text);
  if (text.length <= maxChars && tokensOf(frame.ascii + whole.ascii, frame.nonAscii + whole.nonAscii) <= options.maxTokens) {
    return text;
  }
  let ascii = frame.ascii + TRUNCATED.length;
  let nonAscii = frame.nonAscii;
  if (tokensOf(ascii, nonAscii) > options.maxTokens || TRUNCATED.length > maxChars) return '';
  const limit = Math.min(text.length, maxChars - TRUNCATED.length);
  let end = 0;
  while (end < limit) {
    if (text.charCodeAt(end) > 0x7f) nonAscii += 1;
    else ascii += 1;
    if (tokensOf(ascii, nonAscii) > options.maxTokens) break;
    end += 1;
  }
  if (end > 0 && end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  return `${text.slice(0, end)}${TRUNCATED}`;
}

export interface PromptFile {
  readonly path: string;
  readonly content: string;
}

export interface PromptViolation {
  readonly code: string;
  readonly file?: string;
  readonly line?: number;
  readonly message: string;
  readonly fix?: string;
}

export interface FilePromptRequest {
  readonly violations: readonly PromptViolation[];
  readonly files: readonly PromptFile[];
}

export interface FilePromptOptions {
  /** Cap for the system + user estimate; callers pass the per-call cap or the run budget left, whichever is lower. */
  readonly maxInputTokens: number;
  readonly maxFiles: number;
  /** Per-file content cap (chars), applied before selection. */
  readonly maxFileChars: number;
  /**
   * Drop violations of files left out for size (they cannot be fixed this call).
   * Selection then counts a candidate file's violations only when that file is taken.
   */
  readonly dropOmittedViolations: boolean;
}

export interface FilePrompt {
  readonly prompt: string;
  /** Paths whose content is in the prompt, in priority order. */
  readonly sentFiles: readonly string[];
  /** Input paths left out (size or `maxFiles`), in priority order. */
  readonly omittedFiles: readonly string[];
}

const violationLine = (v: PromptViolation): string =>
  `- ${v.code} ${v.file ?? ''}:${v.line ?? 0} ${v.message}${v.fix !== undefined ? ` (fix: ${v.fix})` : ''}`;

function render(violations: readonly PromptViolation[], chunks: readonly string[]): string {
  return [wrapUntrusted('violations', violations.map(violationLine).join('\n')), '', wrapUntrusted('files', chunks.join('\n'))].join('\n');
}

/** Files cited by violations first (in violation order), then the rest in input order. Stable. */
function byPriority(req: FilePromptRequest): PromptFile[] {
  const rank = new Map<string, number>();
  req.violations.forEach((v, i) => {
    if (v.file !== undefined && !rank.has(v.file)) rank.set(v.file, i);
  });
  const key = (f: PromptFile): number => rank.get(f.path) ?? Number.POSITIVE_INFINITY;
  return req.files
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (key(a.f) === key(b.f) ? a.i - b.i : key(a.f) < key(b.f) ? -1 : 1))
    .map((x) => x.f);
}

/**
 * The part of a file the model is shown: the first `maxChars` characters,
 * marked with TRUNCATED when the file is longer so the model never takes a
 * cut-off file for the whole one.
 */
export function capFileContent(content: string, maxChars: number): string {
  return content.length > maxChars ? `${content.slice(0, maxChars)}${TRUNCATED}` : content;
}

/** Lines the model can cite in a file it was sent (the truncated prefix only, marker excluded). */
export function sentLineCount(content: string, maxChars: number): number {
  const shown = content.slice(0, maxChars);
  if (shown === '') return 0;
  return shown.split('\n').length - (shown.endsWith('\n') ? 1 : 0);
}

/**
 * Build the violations + files prompt with WHOLE files only: walk the files
 * in priority order and include each one that still fits the input cap
 * (system + user estimate) and `maxFiles`; a file that does not fit is left
 * out entirely and smaller later ones may still be taken. Deterministic.
 *
 * When files were given but none fits, the top-priority file is rendered
 * alone so the transport's reservation refuses the call (input_cap_exceeded)
 * with its usual detail.
 */
export function buildFilePrompt(req: FilePromptRequest, system: string, options: FilePromptOptions): FilePrompt {
  const ordered = byPriority(req);
  const chunkOf = (f: PromptFile): string => `--- ${f.path}\n${capFileContent(f.content, options.maxFileChars)}`;
  const userBudget = options.maxInputTokens - estimateTokens(system);
  // When omitted files' violations are dropped, a candidate's violations are paid for only
  // once the file is taken, so a file left out never crowds out files that would fit.
  const candidates = new Set(ordered.map((f) => f.path));
  const deferred = (v: PromptViolation): boolean => options.dropOmittedViolations && v.file !== undefined && candidates.has(v.file);
  const always: PromptViolation[] = [];
  const ownSize = new Map<string, { readonly count: number; readonly ascii: number; readonly nonAscii: number }>();
  for (const v of req.violations) {
    if (!deferred(v) || v.file === undefined) {
      always.push(v);
      continue;
    }
    const lu = units(neutralizeUntrusted(violationLine(v)));
    const prev = ownSize.get(v.file) ?? { count: 0, ascii: 0, nonAscii: 0 };
    ownSize.set(v.file, { count: prev.count + 1, ascii: prev.ascii + lu.ascii, nonAscii: prev.nonAscii + lu.nonAscii });
  }
  // The empty frame already holds the newlines around both bodies; only lines
  // after the first one in a body add a joining newline.
  const frame = units(render(always, []));
  let ascii = frame.ascii;
  let nonAscii = frame.nonAscii;
  let listed = always.length;
  const included: PromptFile[] = [];
  const omitted: PromptFile[] = [];
  for (const f of ordered) {
    const u = units(neutralizeUntrusted(chunkOf(f)));
    const own = ownSize.get(f.path) ?? { count: 0, ascii: 0, nonAscii: 0 };
    const joins = (included.length > 0 ? 1 : 0) + (own.count === 0 ? 0 : own.count - (listed > 0 ? 0 : 1));
    const nextAscii = ascii + u.ascii + own.ascii + joins;
    const nextNonAscii = nonAscii + u.nonAscii + own.nonAscii;
    if (included.length < options.maxFiles && tokensOf(nextAscii, nextNonAscii) <= userBudget) {
      included.push(f);
      ascii = nextAscii;
      nonAscii = nextNonAscii;
      listed += own.count;
    } else {
      omitted.push(f);
    }
  }
  const first = ordered[0];
  if (included.length === 0 && first !== undefined) {
    return { prompt: render(req.violations, [chunkOf(first)]), sentFiles: [first.path], omittedFiles: omitted.slice(1).map((f) => f.path) };
  }
  const gone = new Set(omitted.map((f) => f.path));
  const violations = options.dropOmittedViolations
    ? req.violations.filter((v) => v.file === undefined || !gone.has(v.file))
    : req.violations;
  return {
    prompt: render(violations, included.map(chunkOf)),
    sentFiles: included.map((f) => f.path),
    omittedFiles: omitted.map((f) => f.path),
  };
}
