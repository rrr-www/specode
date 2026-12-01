/**
 * Commented-out-code classification for the slop scan: does a pure-comment
 * line hold code? A strong line (ends in a statement/block delimiter, or a
 * Python suite header) flags alone; weakly code-like lines only flag as a
 * run, so a single ambiguous note never reports.
 * Pure module.
 */

import type { SourceDialect } from './types.js';

export type CommentClass = 'none' | 'weak' | 'strong';

/** A line that ends like a terminated statement or a block edge is almost surely code. */
const DELIMITER_END = /[;{}]\s*$/;
/** Python suite opener: a keyword-led line ending in a colon. */
const PY_SUITE = /^(?:def|if|elif|else|for|while|try|except|finally|with|class|async)\b[^:\n]*:$/;

const TS_KEYWORD = /^(?:const|let|var|return|if|else|for|while|switch|function|import|export|await|throw|try|catch|finally|class|interface|type|enum|new|async|typeof|do|case|break|continue|default)\b/;
const PY_KEYWORD = /^(?:def|return|if|elif|else|for|while|import|from|try|except|finally|class|with|yield|raise|pass|break|continue|async|await|assert|print|del|global|nonlocal)\b/;
/** `name.field(args) = rhs` shapes without the rhs ever following `=` — assignments and augmented assigns. */
const ASSIGN = /^[\w$.[\]'"]+\s*[-+*/%|&^?]*=(?!=)/;
/** Comparison or boolean operator right after a word — `x == y`, `a != b`. */
const COMPARE = /^[\w$.[\]'"]+\s*(?:===?|!==?|<=?|>=?|&&|\|\|)\s*\S/;
/** A call expression filling the whole segment — `foo(a, b)`. */
const CALL = /^[\w$.[\]'"]+\s*\(.*\)\s*$/;
/** A trailing opener or separator — the comment breaks inside an expression. */
const OPEN_END = /[(,]\s*$/;
/** A leading closer — `} else`, `)`, `]` at segment start. */
const CLOSE_START = /^[}\])]/;
/** A Python decorator — `@name` or `@name(args)`. */
const PY_DECORATOR = /^@[\w$.]+/;

function segmentClass(dialect: SourceDialect, seg: string): CommentClass {
  if (seg === '') return 'none';
  if (DELIMITER_END.test(seg)) return 'strong';
  if (dialect === 'python' && PY_SUITE.test(seg)) return 'strong';
  const keyword = dialect === 'python' ? PY_KEYWORD : TS_KEYWORD;
  if (
    keyword.test(seg) ||
    ASSIGN.test(seg) ||
    COMPARE.test(seg) ||
    CALL.test(seg) ||
    OPEN_END.test(seg) ||
    CLOSE_START.test(seg) ||
    (dialect === 'python' && PY_DECORATOR.test(seg))
  ) {
    return 'weak';
  }
  return 'none';
}

/**
 * Strongest classification over the comment segments of one line. Comment
 * text arrives without markers (block-comment `*` prefixes are stripped
 * here); a pure-comment line is code-like when any segment is.
 */
export function classifyComment(dialect: SourceDialect, comments: string): CommentClass {
  let out: CommentClass = 'none';
  for (const rawSeg of comments.split('\n')) {
    const seg = rawSeg.trim().replace(/^\*+\s?/, '');
    const c = segmentClass(dialect, seg);
    if (c === 'strong') return 'strong';
    if (c === 'weak') out = 'weak';
  }
  return out;
}
