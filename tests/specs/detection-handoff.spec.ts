/**
 * Seams between the lexer, escape-hatch detection, test counting and the
 * Spec Lock:
 *  - a line the lexer could not mask reliably (`uncertain`) is reported, not
 *    silently passed;
 *  - `.tsx` / `.jsx` specs are counted with the JSX-aware lexer, `.ts` never;
 *  - an unchanged locked file (same sha256) is never a test-count violation,
 *    whatever the counter says.
 * Hatch tokens are assembled from pieces so the repo's own scans stay quiet.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { EscapeHatchOptions } from '../../src/domain/escape-hatch.js';
import type { ParsedDiff } from '../../src/domain/diff-parser.js';
import { scanTsLine } from '../../src/domain/ts-scanner.js';
import type { TsState } from '../../src/domain/ts-scanner.js';
import { countLiveTests } from '../../src/domain/test-count.js';
import { countTests, countTestsForPath, createSpecLockManifest, verifySpecLock } from '../../src/domain/spec-lock.js';
import type { SpecFileEntry } from '../../src/domain/spec-lock.js';
import { isJsxPath, toPosixPath } from '../../src/domain/types.js';

const ALL: EscapeHatchOptions = { languages: 'auto', rules: ['type_bypass', 'lint_bypass', 'test_skip'] };

function scan(path: string, added: readonly string[], options: EscapeHatchOptions = ALL) {
  const diff: ParsedDiff = {
    files: [
      {
        path: toPosixPath(path),
        status: 'modified',
        addedLines: added.map((content, i) => ({ lineNumber: i + 1, content })),
        removedLineCount: 0,
        isBinary: false,
        hunkCount: 1,
      },
    ],
  };
  return detectEscapeHatches(diff, options);
}

const ANY = 'an' + 'y';
/** More JSX-or-comparison forks than the lexer follows at once. */
const TOO_MANY_READINGS = '} <a> '.repeat(12);
/** Nesting too deep to fork at the ambiguous `/`. */
const TOO_DEEP = `${'('.repeat(300)}} /a/ + 1`;

describe('escape-hatch detection: a line the lexer cannot verify', () => {
  it('reports an uncertain added line as ESCAPE_HATCH with file, line, Why and a one-step Fix', () => {
    const found = scan('src/view.tsx', ['const a = 1;', TOO_MANY_READINGS, 'const b = 2;']);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: 'ESCAPE_HATCH', file: 'src/view.tsx', line: 2 });
    expect(found[0]?.message).toBe('Line too complex to verify for escape hatches in src/view.tsx');
    expect(found[0]?.why).toContain('too complex');
    expect(found[0]?.why).toContain('cannot be guaranteed');
    expect(found[0]?.fix).toBe('Split the line into shorter, simpler statements.');
    expect(found[0]?.snippet).toBe(TOO_MANY_READINGS.trim());
  });

  it('reports nesting too deep to follow, in plain .ts and in JS-family files', () => {
    for (const path of ['src/a.ts', 'src/a.mjs']) {
      const found = scan(path, [TOO_DEEP]);
      expect(found.map((v) => [v.code, v.line, v.message])).toEqual([
        ['ESCAPE_HATCH', 1, `Line too complex to verify for escape hatches in ${path}`],
      ]);
    }
  });

  it('is reported once per line, next to whatever else the line trips', () => {
    const found = scan('src/a.ts', [`${TOO_DEEP}; const y: ${ANY} = 1;`]);
    expect(found.filter((v) => v.message.startsWith('Line too complex'))).toHaveLength(1);
    expect(found.length).toBeGreaterThanOrEqual(2);
    expect(found.every((v) => v.code === 'ESCAPE_HATCH' && v.line === 1)).toBe(true);
  });

  it('ordinary code, forked slashes and JSX stay silent', () => {
    expect(scan('src/a.ts', ['const a = b / c / d;', 'const r = /a\\/b/.test(x) ? 1 / 2 : 3;', `${'('.repeat(40)}1${')'.repeat(40)};`])).toEqual([]);
    expect(scan('src/a.tsx', ['const el = <a href="x">it\'s {n < 2 ? <b>1</b> : <i>2</i>}</a>;', 'if (a < b && c > d) f();'])).toEqual([]);
  });

  it('follows the language filter and the enabled rules like every other finding', () => {
    expect(scan('src/a.ts', [TOO_DEEP], { languages: ['python'], rules: ALL.rules })).toEqual([]);
    expect(scan('src/a.ts', [TOO_DEEP], { languages: 'auto', rules: [] })).toEqual([]);
    expect(scan('src/a.ts', [TOO_DEEP], { languages: ['typescript'], rules: ['lint_bypass'] })).toHaveLength(1);
    expect(scan('notes.md', [TOO_DEEP])).toEqual([]);
  });

  it('never fires on this repository: no line of src/ or tests/ is uncertain', () => {
    const root = join(import.meta.dirname, '..', '..');
    const uncertain: string[] = [];
    let files = 0;
    for (const dir of ['src', 'tests']) {
      for (const entry of readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })) {
        if (!/\.[cm]?[jt]sx?$/.test(entry)) continue;
        files += 1;
        const st: TsState = { inBlockComment: false, templates: [], jsx: isJsxPath(entry) };
        readFileSync(join(root, dir, entry), 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (scanTsLine(line, st).uncertain === true) uncertain.push(`${dir}/${entry}:${i + 1}`);
          });
      }
    }
    expect(files).toBeGreaterThan(100);
    expect(uncertain).toEqual([]);
  });
});

describe('isJsxPath — one decision shared by escape-hatch detection and test counting', () => {
  it.each(['a.tsx', 'a.jsx', 'dir/a.spec.TSX', 'a.mtsx', 'a.cjsx'])('%s is JSX', (p) => expect(isJsxPath(p)).toBe(true));
  it.each(['a.ts', 'a.js', 'a.mts', 'a.cjs', 'tsx', 'a.tsx.ts', 'a.py', ''])('%j is not JSX', (p) => expect(isJsxPath(p)).toBe(false));
});

describe('test counting: JSX text in .tsx / .jsx specs', () => {
  const TICK = '`';
  const JSX_SPEC = [
    "import { it } from 'vitest';",
    `it('renders a key', () => { render(<kbd>${TICK}</kbd>); });`,
    "it('second', () => {});",
    "it('third', () => {});",
    '',
  ].join('\n');

  it('a backquote in JSX text does not swallow the tests after it', () => {
    expect(countLiveTests(JSX_SPEC, 'typescript', 'tests/key.spec.tsx')).toBe(3);
    expect(countLiveTests(JSX_SPEC, 'typescript', 'tests/key.spec.jsx')).toBe(3);
    expect(countTests(JSX_SPEC, 'typescript', 'tests/key.spec.tsx')).toBe(3);
    expect(countTestsForPath(JSX_SPEC, 'tests/key.spec.tsx')).toBe(3);
  });

  it('without a path, or for a .ts path, the plain TS lexer is used (a backquote opens a template)', () => {
    const plain = countLiveTests(JSX_SPEC, 'typescript');
    expect(plain).toBeLessThan(3);
    expect(countLiveTests(JSX_SPEC, 'typescript', 'tests/key.spec.ts')).toBe(plain);
    expect(countTestsForPath(JSX_SPEC, 'tests/key.spec.ts')).toBe(plain);
  });

  it('a `<T>x` type assertion in a .ts spec is not read as a JSX tag', () => {
    const src = ["const v = <Thing>make();", "it('a', () => {});", "const w = <Other>v;", "it('b', () => {});", ''].join('\n');
    expect(countLiveTests(src, 'typescript', 'tests/a.spec.ts')).toBe(2);
    expect(countTestsForPath(src, 'tests/a.spec.ts')).toBe(2);
    expect(countLiveTests(src, 'typescript')).toBe(2);
  });

  it('the path does not change Python counting', () => {
    const py = 'def test_a():\n    pass\n\ndef test_b():\n    pass\n';
    expect(countLiveTests(py, 'python', 'tests/test_x.py')).toBe(2);
    expect(countTestsForPath(py, 'tests/test_x.py')).toBe(2);
  });
});

describe('Spec Lock: the test count is compared only when the file changed', () => {
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);
  const entry = (sha256: string, testCount?: number): SpecFileEntry => ({
    path: toPosixPath('tests/a.spec.ts'),
    sha256,
    lines: 10,
    ...(testCount !== undefined ? { testCount } : {}),
  });
  const locked = createSpecLockManifest([entry(A, 5)], { lockedAt: '2026-01-01T00:00:00Z' });
  const kinds = (cur: SpecFileEntry) => verifySpecLock(locked, [cur]).violations.map((v) => v.kind);

  it('same sha256 with a lower count (the counter changed, the file did not) is not a violation', () => {
    expect(kinds(entry(A, 3))).toEqual([]);
    expect(kinds(entry(A, 0))).toEqual([]);
    expect(kinds(entry(A, 5))).toEqual([]);
    expect(kinds(entry(A, 9))).toEqual([]);
  });

  it('a changed file with a lower count still reports both the change and the drop', () => {
    const res = verifySpecLock(locked, [entry(B, 4)]);
    expect(res.violations.map((v) => v.kind)).toEqual(['modified', 'test_count_decreased']);
    expect(res.violations[1]?.message).toBe('Test count in tests/a.spec.ts dropped 5 → 4');
    expect(kinds(entry(B, 0))).toEqual(['modified', 'test_count_decreased']);
  });

  it('a changed file with the same or a higher count reports the change only', () => {
    expect(kinds(entry(B, 5))).toEqual(['modified']);
    expect(kinds(entry(B, 6))).toEqual(['modified']);
    expect(kinds(entry(B))).toEqual(['modified']);
  });
});
