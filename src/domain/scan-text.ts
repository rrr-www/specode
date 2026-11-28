/**
 * Shared lexing helpers for the line maskers. Pure module.
 */

export interface LineParts {
  /** Line with string literal contents and comments blanked out (same length as input). */
  readonly code: string;
  /** Concatenated comment text found on the line (without comment markers kept). */
  readonly comments: string;
}

export function blank(s: string): string {
  return ' '.repeat(s.length);
}

/**
 * End of a single-line quoted string opened just before `from`: the index of
 * the closing `ch`, else the index of the first unescaped bare CR (a line
 * terminator strings cannot span), else `line.length`. Callers test
 * `line[end] === ch` to know whether the string closed.
 */
export function quoteEnd(line: string, ch: string, from: number): number {
  for (let i = from; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') {
      i += 1;
      continue;
    }
    if (c === ch || c === '\r') return i;
  }
  return line.length;
}

/** First index of a JS line terminator other than LF at or after `from`, else `line.length`. */
export function lineTerminatorIndex(line: string, from: number, terminators: string): number {
  for (let i = from; i < line.length; i++) {
    if (terminators.includes(line.charAt(i))) return i;
  }
  return line.length;
}
