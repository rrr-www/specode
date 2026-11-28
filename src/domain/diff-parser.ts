/**
 * Unified-diff parser: `git diff -U0` text → structured changed files.
 * Extracts added lines only (diff-only inspection) with new-file line numbers.
 * Pure module — tolerant of binary diffs, CRLF, git-quoted and whitespace
 * filenames, empty input. Only LF separates lines (a lone CR is content).
 */

import { at } from './types.js';
import type { PosixPath } from './types.js';
import { binaryLinePath, gitLinePath, stripPrefix, unquotePath } from './diff-header.js';
import { MAX_REMOVED_LINES, finalize, newMutableFile } from './diff-file.js';
import type { AddedLine, ChangedFile, MutableFile, ParsedDiff } from './diff-file.js';

export type { AddedLine, ChangedFile, ChangeStatus, ParsedDiff } from './diff-file.js';
export { neutralizeBinaryContent } from './diff-file.js';
export { decodeGitQuotedPath, gitPath } from './git-path.js';

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/**
 * Parse unified diff text. `git diff -U0` produces hunks with only +/-/header
 * lines; context lines (if any) advance the new-file line counter too.
 */
export function parseUnifiedDiff(diffText: string): ParsedDiff {
  const files: ChangedFile[] = [];
  let cur: MutableFile | null = null;
  let newLine = 0;
  let oldLine = 0;
  let inHunk = false;
  // Declared hunk body counts from the `@@ -a,b +c,d @@` header. Body lines
  // are consumed until both reach 0 — a removed `-- x` line looks exactly
  // like a `--- x` file header, so headers are only read outside a hunk.
  let remainingOld = 0;
  let remainingNew = 0;

  const flush = () => {
    if (cur === null) return;
    const done = finalize(cur);
    if (done !== null) files.push(done);
    cur = null;
  };

  // Split on LF only. A lone CR is file content: treating it as a break
  // let `+x\r+++ b/README.md` forge a header or hide the rest of a line.
  for (const rawLine of diffText.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line.startsWith('diff --git ')) {
      flush();
      cur = newMutableFile();
      const g = gitLinePath(line);
      if (g !== null && g.exact) cur.gitLineExact = g.path;
      else if (g !== null) cur.gitLinePath = g.path;
      inHunk = false;
      continue;
    }
    if (cur === null) {
      // Tolerate diffs without `diff --git` headers (plain patch files).
      if (line.startsWith('--- ')) {
        cur = newMutableFile();
        cur.oldPathRaw = stripPrefix(line.slice(4));
        inHunk = false;
      }
      continue;
    }
    if (inHunk) {
      // Hunk body: '+'/'-'/' ' consume the declared counts, '\ No newline'
      // consumes none. Any other line ends the hunk early (truncated diff).
      const isBody =
        line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') || line.startsWith('\\');
      if (!isBody) {
        inHunk = false;
      } else {
        if (line.startsWith('+')) {
          cur.addedLines.push({ lineNumber: newLine, content: line.slice(1) });
          newLine += 1;
          remainingNew -= 1;
        } else if (line.startsWith('-')) {
          if (cur.removedLines.length < MAX_REMOVED_LINES) cur.removedLines.push({ lineNumber: oldLine, content: line.slice(1) });
          else cur.removedLinesTruncated = true;
          cur.removedLineCount += 1;
          oldLine += 1;
          remainingOld -= 1;
        } else if (line.startsWith(' ')) {
          newLine += 1;
          oldLine += 1;
          remainingOld -= 1;
          remainingNew -= 1;
        }
        if (remainingOld <= 0 && remainingNew <= 0) inHunk = false;
        continue;
      }
    }
    if (line.startsWith('--- ')) {
      cur.oldPathRaw = stripPrefix(line.slice(4));
      inHunk = false;
      continue;
    }
    if (line.startsWith('+++ ')) {
      cur.newPathRaw = stripPrefix(line.slice(4));
      inHunk = false;
      continue;
    }
    if (line.startsWith('new file mode')) {
      cur.sawNewFileMode = true;
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      cur.sawDeletedFileMode = true;
      continue;
    }
    if (line.startsWith('rename from ')) {
      cur.renameFrom = unquotePath(line.slice(12));
      continue;
    }
    if (line.startsWith('rename to ')) {
      cur.renameTo = unquotePath(line.slice(10));
      continue;
    }
    if (line.startsWith('copy to ')) {
      cur.copyTo = unquotePath(line.slice(8));
      continue;
    }
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      cur.isBinary = true;
      cur.binaryPath = binaryLinePath(line) ?? cur.binaryPath;
      continue;
    }
    const hunk = HUNK_RE.exec(line);
    if (hunk !== null) {
      cur.hunkCount += 1;
      newLine = Number.parseInt(at(hunk, 3), 10);
      oldLine = Number.parseInt(at(hunk, 1), 10);
      remainingOld = hunk[2] === undefined ? 1 : Number.parseInt(hunk[2], 10);
      remainingNew = hunk[4] === undefined ? 1 : Number.parseInt(hunk[4], 10);
      inHunk = true;
      const text = (hunk[5] ?? '').trim();
      if (text !== '' && cur.hunkHeadings.length < MAX_REMOVED_LINES) {
        cur.hunkHeadings.push({
          ...(remainingOld > 0 ? { firstOld: oldLine } : {}),
          ...(remainingNew > 0 ? { firstNew: newLine } : {}),
          text,
        });
      }
      continue;
    }
    // index/mode/similarity lines between the header and the first hunk
  }
  flush();
  return { files };
}

/** Collect added lines across files for a given path predicate. */
export function addedLinesFor(
  parsed: ParsedDiff,
  predicate: (path: PosixPath) => boolean,
): readonly { file: PosixPath; line: AddedLine }[] {
  const out: { file: PosixPath; line: AddedLine }[] = [];
  for (const f of parsed.files) {
    if (!predicate(f.path)) continue;
    for (const l of f.addedLines) out.push({ file: f.path, line: l });
  }
  return out;
}
