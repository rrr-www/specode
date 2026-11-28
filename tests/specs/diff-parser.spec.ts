import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  addedLinesFor,
  decodeGitQuotedPath,
  gitPath,
  neutralizeBinaryContent,
  parseUnifiedDiff,
} from '../../src/domain/diff-parser.js';

const BASIC_DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -10,0 +11,2 @@ export function a() {
+const x = 1;
+const y = 2;
diff --git a/src/b.ts b/src/b.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/b.ts
@@ -0,0 +1,3 @@
+line one
+line two
+line three
`;

describe('parseUnifiedDiff', () => {
  it('parses modified and added files with correct line numbers', () => {
    const r = parseUnifiedDiff(BASIC_DIFF);
    expect(r.files).toHaveLength(2);
    const a = r.files[0]!;
    expect(a.status).toBe('modified');
    expect(a.path).toBe('src/a.ts');
    expect(a.addedLines.map((l) => l.lineNumber)).toEqual([11, 12]);
    expect(a.addedLines[0]?.content).toBe('const x = 1;');
    const b = r.files[1]!;
    expect(b.status).toBe('added');
    expect(b.path).toBe('src/b.ts');
    expect(b.addedLines).toHaveLength(3);
  });

  it('detects deleted files', () => {
    const d = `diff --git a/src/old.ts b/src/old.ts
deleted file mode 100644
index 1111111..0000000
--- a/src/old.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-gone
-away
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.status).toBe('deleted');
    expect(r.files[0]?.path).toBe('src/old.ts');
    expect(r.files[0]?.removedLineCount).toBe(2);
    expect(r.files[0]?.addedLines).toHaveLength(0);
  });

  it('detects renames with oldPath', () => {
    const d = `diff --git a/old/name.ts b/new/name.ts
similarity index 92%
rename from old/name.ts
rename to new/name.ts
index 1111111..2222222 100644
--- a/old/name.ts
+++ b/new/name.ts
@@ -5,0 +6 @@
+changed
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.status).toBe('renamed');
    expect(r.files[0]?.path).toBe('new/name.ts');
    expect(r.files[0]?.oldPath).toBe('old/name.ts');
  });

  it('handles binary diffs without crashing', () => {
    const d = `diff --git a/img.png b/img.png
index 1111111..2222222 100644
Binary files a/img.png and b/img.png differ
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.isBinary).toBe(true);
    expect(r.files[0]?.addedLines).toHaveLength(0);
  });

  it('handles filenames containing spaces', () => {
    const d = `diff --git a/src/my file.ts b/src/my file.ts
index 1111111..2222222 100644
--- a/src/my file.ts
+++ b/src/my file.ts
@@ -1,0 +2 @@
+const z = 3;
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.path).toBe('src/my file.ts');
    expect(r.files[0]?.addedLines[0]?.lineNumber).toBe(2);
  });

  it('normalizes CRLF line endings', () => {
    const d = BASIC_DIFF.replace(/\n/g, '\r\n');
    const r = parseUnifiedDiff(d);
    expect(r.files).toHaveLength(2);
    expect(r.files[0]?.addedLines[0]?.content).toBe('const x = 1;');
  });

  it('returns empty for empty/garbage input without crashing', () => {
    expect(parseUnifiedDiff('').files).toHaveLength(0);
    expect(parseUnifiedDiff('not a diff\nat all').files).toHaveLength(0);
  });

  it('skips "\\ No newline at end of file" markers', () => {
    const d = `diff --git a/f.ts b/f.ts
index 1..2 100644
--- a/f.ts
+++ b/f.ts
@@ -1,1 +1,1 @@
-old
\\ No newline at end of file
+new
\\ No newline at end of file
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.addedLines).toHaveLength(1);
    expect(r.files[0]?.addedLines[0]?.content).toBe('new');
    expect(r.files[0]?.removedLineCount).toBe(1);
  });

  it('handles multiple hunks in one file', () => {
    const d = `diff --git a/m.ts b/m.ts
index 1..2 100644
--- a/m.ts
+++ b/m.ts
@@ -3,0 +4 @@
+first
@@ -20,0 +22,2 @@
+second
+third
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.hunkCount).toBe(2);
    expect(r.files[0]?.addedLines.map((l) => l.lineNumber)).toEqual([4, 22, 23]);
  });

  it('parses plain patches without diff --git headers', () => {
    const d = `--- a/plain.ts
+++ b/plain.ts
@@ -1,0 +2 @@
+added
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.path).toBe('plain.ts');
    expect(r.files[0]?.addedLines[0]?.content).toBe('added');
  });

  it('handles quoted filenames with escapes', () => {
    const d = `diff --git "a/we\\"ird.ts" "b/we\\"ird.ts"
index 1..2 100644
--- "a/we\\"ird.ts"
+++ "b/we\\"ird.ts"
@@ -1,0 +1 @@
+x
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.path).toBe('we"ird.ts');
  });

  it('handles malformed quoted path gracefully', () => {
    const d = `--- a/x.ts
+++ "b/x.ts
@@ -1,0 +1 @@
+x
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.path).toBe('"b/x.ts');
  });

  it('handles mode-only change blocks (no hunks)', () => {
    const d = `diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.path).toBe('run.sh');
    expect(r.files[0]?.status).toBe('modified');
  });

  it('handles a malformed diff --git line without path info', () => {
    const d = `diff --git not-a-path also-not
some junk
Binary files x and y differ
`;
    const r = parseUnifiedDiff(d);
    // binaryPath fallback resolves the path
    expect(r.files[0]?.path).toBe('x');
    expect(r.files[0]?.isBinary).toBe(true);
  });

  it('uses the b/ side when a/ and b/ differ without rename markers', () => {
    const d = `diff --git a/old.ts b/new.ts
index 1..2 100644
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.path).toBe('new.ts');
  });

  it('handles rename-from only (no rename to)', () => {
    const d = `diff --git a/old.ts b/new.ts
rename from old.ts
index 1..2 100644
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.status).toBe('renamed');
    expect(r.files[0]?.path).toBe('old.ts');
  });

  it('handles binary new files (/dev/null side)', () => {
    const d = `diff --git a/img.png b/img.png
new file mode 100644
index 0000000..1111111
Binary files /dev/null and b/img.png differ
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.status).toBe('added');
    expect(r.files[0]?.isBinary).toBe(true);
  });

  it('advances the line counter through context lines', () => {
    const d = `diff --git a/c.ts b/c.ts
index 1..2 100644
--- a/c.ts
+++ b/c.ts
@@ -1,2 +1,3 @@
 const keep = 1;
+added line
 const keep2 = 2;
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.addedLines[0]?.lineNumber).toBe(2);
  });

  it('survives a quoted path with an invalid escape', () => {
    const d = `--- a/x.ts
+++ "b/x\\q.ts"
@@ -1,0 +1 @@
+x
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.addedLines).toHaveLength(1);
  });

  it('addedLinesFor filters by predicate', () => {
    const r = parseUnifiedDiff(BASIC_DIFF);
    const hits = addedLinesFor(r, (p) => p === 'src/b.ts');
    expect(hits).toHaveLength(3);
    expect(hits[0]?.file).toBe('src/b.ts');
  });

  it('PBT: never crashes on arbitrary input', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const r = parseUnifiedDiff(s);
        return r.files.every((f) => typeof f.path === 'string' && f.path.length > 0);
      }),
    );
  });

  it('PBT: added line numbers are strictly increasing per file', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const r = parseUnifiedDiff(s);
        return r.files.every((f) =>
          f.addedLines.every((l, i) => i === 0 || l.lineNumber > (f.addedLines[i - 1]?.lineNumber ?? -1)),
        );
      }),
    );
  });
});

describe('edge cases: path resolution & modes', () => {
  it('drops a diff block with no resolvable path', () => {
    const d = `diff --git not-a-path also-not
index 1111111..2222222 100644
`;
    expect(parseUnifiedDiff(d).files).toHaveLength(0);
  });

  it('drops a block whose resolved path is /dev/null', () => {
    const d = `--- /dev/null
+++ /dev/null
@@ -0,0 +1 @@
+x
`;
    expect(parseUnifiedDiff(d).files).toHaveLength(0);
  });

  it('resolves mode-only changes via the diff --git line', () => {
    const d = `diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.path).toBe('run.sh');
    expect(r.files[0]?.status).toBe('modified');
  });

  it('handles rename-from without rename-to', () => {
    const d = `diff --git a/old.ts b/new.ts
similarity index 88%
rename from old.ts
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.status).toBe('renamed');
    expect(r.files[0]?.path).toBe('old.ts');
    expect(r.files[0]?.oldPath).toBe('old.ts');
  });

  it('treats `--- /dev/null` without new file mode as added', () => {
    const d = `diff --git a/fresh.ts b/fresh.ts
--- /dev/null
+++ b/fresh.ts
@@ -0,0 +1 @@
+const x = 1;
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.status).toBe('added');
    expect(r.files[0]?.path).toBe('fresh.ts');
  });

  it('handles `GIT binary patch` without Binary files line', () => {
    const d = `diff --git a/b.bin b/b.bin
index 1..2 100644
GIT binary patch
literal 0
`;
    const r = parseUnifiedDiff(d);
    expect(r.files[0]?.isBinary).toBe(true);
    expect(r.files[0]?.path).toBe('b.bin');
  });

  it('drops binary blocks where both sides are /dev/null', () => {
    const d = `diff --git a/x.bin b/x.bin
Binary files /dev/null and /dev/null differ
`;
    expect(parseUnifiedDiff(d).files).toHaveLength(0);
  });
});

describe('hunk body line collisions with ---/+++ headers', () => {
  it('a removed line starting with `-- ` does not end the hunk', () => {
    // Removing the line `-- old note` produces the diff line `--- old note`,
    // which must not be read as a file header — the added line after it is
    // still hunk body and must be collected.
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -5,1 +5,2 @@
--- old note
+const x = v as any;
`;
    const r = parseUnifiedDiff(d);
    const f = r.files[0]!;
    expect(f.path).toBe('src/a.ts');
    expect(f.removedLineCount).toBe(1);
    expect(f.addedLines).toHaveLength(1);
    expect(f.addedLines[0]?.content).toBe('const x = v as any;');
    expect(f.addedLines[0]?.lineNumber).toBe(5);
  });

  it('an added line starting with `++ ` does not corrupt the file path', () => {
    // Adding the line `++ decoy` produces `+++ decoy` mid-hunk; the file path
    // must stay src/a.ts so escape-hatch scanning still applies.
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3,0 +4,2 @@
+++ decoy
+const x = v as any;
`;
    const r = parseUnifiedDiff(d);
    const f = r.files[0]!;
    expect(f.path).toBe('src/a.ts');
    expect(f.addedLines.map((l) => l.content)).toEqual(['++ decoy', 'const x = v as any;']);
    expect(f.addedLines.map((l) => l.lineNumber)).toEqual([4, 5]);
  });

  it('header interpretation resumes after the declared hunk body is consumed', () => {
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,0 +2,1 @@
+x
diff --git a/src/b.ts b/src/b.ts
index 3..4 100644
--- a/src/b.ts
+++ b/src/b.ts
@@ -1,0 +2,1 @@
+y
`;
    const r = parseUnifiedDiff(d);
    expect(r.files.map((f) => f.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(r.files[1]?.addedLines[0]?.content).toBe('y');
  });
});

// ---------- git C-style quoting, lone CR, binary content ----------

describe('decodeGitQuotedPath', () => {
  it('decodes octal UTF-8 byte escapes into the real name', () => {
    expect(decodeGitQuotedPath('"src/\\343\\203\\255\\343\\202\\260.ts"')).toBe('src/ログ.ts');
  });
  it('decodes \\" \\\\ \\t \\n and the other C escapes', () => {
    expect(decodeGitQuotedPath('"a\\"b\\\\c\\td\\ne\\rf\\ag\\bh\\fi\\vj"')).toBe(
      'a"b\\c\td\ne\rf\x07g\bh\fi\vj',
    );
  });
  it('returns null for unterminated, unescaped-quote, unknown-escape and trailing-backslash input', () => {
    expect(decodeGitQuotedPath('"abc')).toBeNull();
    expect(decodeGitQuotedPath('abc')).toBeNull();
    expect(decodeGitQuotedPath('"a"b"')).toBeNull();
    expect(decodeGitQuotedPath('"a\\qb"')).toBeNull();
    expect(decodeGitQuotedPath('"a\\"')).toBeNull();
  });
  it('PBT: round-trips git-style quoting of arbitrary names', () => {
    const quote = (s: string): string => {
      const bytes = new TextEncoder().encode(s);
      let out = '"';
      for (const b of bytes) {
        if (b === 0x22) out += '\\"';
        else if (b === 0x5c) out += '\\\\';
        else if (b === 0x09) out += '\\t';
        else if (b === 0x0a) out += '\\n';
        else if (b < 0x20 || b >= 0x7f) out += `\\${b.toString(8).padStart(3, '0')}`;
        else out += String.fromCharCode(b);
      }
      return `${out}"`;
    };
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', minLength: 1 }), (s) => decodeGitQuotedPath(quote(s)) === s),
    );
  });
});

describe('parseUnifiedDiff — quoted and whitespace-edged paths', () => {
  it('decodes an octal-quoted non-ASCII path instead of turning backslashes into slashes', () => {
    const d = `diff --git "a/src/\\343\\203\\255.ts" "b/src/\\343\\203\\255.ts"
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ "b/src/\\343\\203\\255.ts"
@@ -0,0 +1 @@
+const a = 1;
`;
    expect(parseUnifiedDiff(d).files[0]?.path).toBe('src/ロ.ts');
  });

  it('keeps a literal backslash in a quoted name', () => {
    const d = `diff --git "a/src/b\\\\s.ts" "b/src/b\\\\s.ts"
index 1..2 100644
--- "a/src/b\\\\s.ts"
+++ "b/src/b\\\\s.ts"
@@ -1,0 +2 @@
+x
`;
    expect(parseUnifiedDiff(d).files[0]?.path).toBe('src/b\\s.ts');
  });

  it("strips git's whitespace-name tab terminator but keeps a trailing space in the name", () => {
    const d = `diff --git a/src/x .ts b/src/x .ts
index 1..2 100644
--- a/src/x .ts\t
+++ b/src/x .ts\t
@@ -1,0 +2 @@
+x
`;
    expect(parseUnifiedDiff(d).files[0]?.path).toBe('src/x .ts');
  });

  it('decodes quoted rename from/to lines', () => {
    const d = `diff --git "a/\\346\\227\\247.ts" "b/\\346\\226\\260.ts"
similarity index 100%
rename from "\\346\\227\\247.ts"
rename to "\\346\\226\\260.ts"
`;
    const f = parseUnifiedDiff(d).files[0];
    expect(f?.path).toBe('新.ts');
    expect(f?.oldPath).toBe('旧.ts');
  });
});

describe('parseUnifiedDiff — lone CR is content, not a line break', () => {
  it('keeps the tail after a lone CR on the same added line', () => {
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,0 +2 @@
+const a = 1;\r const x = y as any;
`;
    const f = parseUnifiedDiff(d).files[0];
    expect(f?.addedLines).toHaveLength(1);
    expect(f?.addedLines[0]?.content).toBe('const a = 1;\r const x = y as any;');
  });

  it('a CR cannot forge a binary marker', () => {
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,0 +2,2 @@
+x\rBinary files a/src/a.ts and b/src/a.ts differ
+const z = q as any;
`;
    const f = parseUnifiedDiff(d).files[0];
    expect(f?.isBinary).toBe(false);
    expect(f?.addedLines.map((l) => l.content)).toEqual([
      'x\rBinary files a/src/a.ts and b/src/a.ts differ',
      'const z = q as any;',
    ]);
  });

  it('a CR cannot forge a file header', () => {
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,0 +2,2 @@
+x\r+++ b/README.md
+const z = q as any;
`;
    const r = parseUnifiedDiff(d);
    expect(r.files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(r.files[0]?.addedLines).toHaveLength(2);
  });

  it('still strips the CR of CRLF line endings', () => {
    const d = 'diff --git a/a.ts b/a.ts\r\n--- a/a.ts\r\n+++ b/a.ts\r\n@@ -0,0 +1 @@\r\n+x\r\n';
    expect(parseUnifiedDiff(d).files[0]?.addedLines[0]?.content).toBe('x');
  });
});

describe('parseUnifiedDiff — binary content under --text', () => {
  it('drops NUL-bearing added lines of a non-scanned file and marks it binary', () => {
    const d = `diff --git a/img.png b/img.png
index 1..2 100644
--- a/img.png
+++ b/img.png
@@ -1,0 +1,2 @@
+\u0000PNG
+more
`;
    const f = parseUnifiedDiff(d).files[0];
    expect(f?.isBinary).toBe(true);
    expect(f?.addedLines).toHaveLength(0);
  });

  it('keeps every line of a scanned-language file even when it contains NUL', () => {
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,0 +1,2 @@
+// \u0000
+const x = y as any;
`;
    const f = parseUnifiedDiff(d).files[0];
    expect(f?.isBinary).toBe(false);
    expect(f?.addedLines).toHaveLength(2);
  });

  it('neutralizeBinaryContent leaves NUL-free and already-binary files untouched', () => {
    const f = parseUnifiedDiff(BASIC_DIFF).files[0];
    expect(f).toBeDefined();
    if (f === undefined) return;
    expect(neutralizeBinaryContent(f)).toBe(f);
    const bin = { ...f, path: gitPath('x.bin'), isBinary: true };
    expect(neutralizeBinaryContent(bin)).toBe(bin);
  });
});
