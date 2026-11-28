/**
 * Python line masker: blanks string/f-string literal text and `#` comments;
 * f-string `{expr}` regions stay visible as code. Output keeps the input's
 * length and columns. Pure module.
 */

import { blank, lineTerminatorIndex, quoteEnd } from './scan-text.js';
import type { LineParts } from './scan-text.js';

export interface PyState {
  /** Triple-quote terminator currently open (''' or """), else null. */
  inTriple: string | null;
  /** True while the open triple-quoted string is an f-string. */
  inTripleF: boolean;
  /** {} interpolation depth inside the open triple f-string. */
  fDepth: number;
}

/** True when the quote at index i is f-string-prefixed (f, F with r/b combos). */
function isFString(line: string, i: number): boolean {
  let j = i - 1;
  let sawF = false;
  while (j >= 0 && 'fFrRbBuU'.includes(line.charAt(j))) {
    if (line[j] === 'f' || line[j] === 'F') sawF = true;
    j -= 1;
  }
  // A prefix run must start at a non-identifier boundary (`xf"` is not one).
  if (j >= 0 && /[\w]/.test(line.charAt(j))) return false;
  return sawF;
}

/**
 * Scan an f-string body from index i until the terminator or EOL. Literal
 * text is blanked; `{expr}` regions are emitted verbatim as code. `{{`/`}}`
 * are escaped braces. Returns the index just past the terminator, or
 * line.length when unterminated.
 */
function scanFString(
  line: string,
  i: number,
  term: string,
  code: string[],
  st: PyState,
): { next: number; closed: boolean } {
  while (i < line.length) {
    const c = line.charAt(i);
    if (st.fDepth > 0) {
      code.push(c);
      i += 1;
      if (c === '{') st.fDepth += 1;
      else if (c === '}') st.fDepth -= 1;
    } else if (line.startsWith(term, i)) {
      code.push(blank(term));
      return { next: i + term.length, closed: true };
    } else if (c === '\\') {
      code.push(blank(line.slice(i, i + 2)));
      i += 2;
    } else if (c === '{' && line[i + 1] === '{') {
      code.push(blank('{{'));
      i += 2;
    } else if (c === '{') {
      code.push('{');
      st.fDepth = 1;
      i += 1;
    } else {
      code.push(blank(c));
      i += 1;
    }
  }
  return { next: i, closed: false };
}

function scanTriple(line: string, i: number, code: string[], st: PyState, term: string): number {
  if (st.inTripleF) {
    const r = scanFString(line, i, term, code, st);
    if (r.closed) {
      st.inTriple = null;
      st.inTripleF = false;
    }
    return r.next;
  }
  const end = line.indexOf(term, i);
  const stop = end < 0 ? line.length : end + 3;
  code.push(blank(line.slice(i, stop)));
  if (end >= 0) st.inTriple = null;
  return stop;
}

export function scanPyLine(line: string, st: PyState): LineParts {
  const code: string[] = [];
  const comments: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (st.inTriple !== null) {
      i = scanTriple(line, i, code, st, st.inTriple);
      continue;
    }
    const c = line.charAt(i);
    if (c === '#') {
      // A bare CR is a Python line terminator too: the comment ends there.
      const end = lineTerminatorIndex(line, i + 1, '\r');
      comments.push(line.slice(i + 1, end));
      code.push(blank(line.slice(i, end)));
      i = end;
    } else if (c === "'" || c === '"') {
      const triple = line.slice(i, i + 3);
      const f = isFString(line, i);
      if (triple === "'''" || triple === '"""') {
        code.push(blank(triple));
        st.inTriple = triple;
        st.inTripleF = f;
        st.fDepth = 0;
        i = scanTriple(line, i + 3, code, st, triple);
      } else if (f) {
        code.push(blank(c));
        st.fDepth = 0;
        i = scanFString(line, i + 1, c, code, st).next;
      } else {
        const end = quoteEnd(line, c, i + 1);
        if (line[end] === c) {
          code.push(c, blank(line.slice(i + 1, end)), c);
          i = end + 1;
        } else {
          code.push(blank(line.slice(i, end)));
          i = end;
        }
      }
    } else {
      code.push(c);
      i += 1;
    }
  }
  return { code: code.join(''), comments: comments.join('\n') };
}
