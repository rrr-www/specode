import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '../../src/domain/diff-parser.js';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { EscapeHatchOptions } from '../../src/domain/escape-hatch.js';

const OPTS: EscapeHatchOptions = {
  languages: 'auto',
  rules: ['type_bypass', 'lint_bypass', 'test_skip'],
};

function diffOf(path: string, added: readonly string[], startLine = 1): string {
  const body = added.map((l) => `+${l}`).join('\n');
  return `diff --git a/${path} b/${path}
index 1..2 100644
--- a/${path}
+++ b/${path}
@@ -0,0 +${startLine},${added.length} @@
${body}
`;
}

function scan(path: string, added: readonly string[], opts = OPTS) {
  return detectEscapeHatches(parseUnifiedDiff(diffOf(path, added)), opts);
}

describe('escape-hatch: TypeScript true positives', () => {
  it('detects : any annotation', () => {
    expect(scan('src/a.ts', ['const x: any = foo();'])).toHaveLength(1);
  });
  it('detects as any', () => {
    expect(scan('src/a.ts', ['const y = input as any;'])).toHaveLength(1);
  });
  it('detects generic <any>', () => {
    expect(scan('src/a.ts', ['const z: Array<any> = [];', 'type R = Record<string, any>;'])).toHaveLength(2);
  });
  it('detects as unknown as', () => {
    expect(scan('src/a.ts', ['const w = raw as unknown as Foo;'])).toHaveLength(1);
  });
  it('detects ts directive comments', () => {
    const v = scan('src/a.ts', [
      '// @ts-ignore',
      'const a = 1;',
      '/* @ts-expect-error */',
      '// @ts-nocheck',
      '/** @ts-ignore */',
      '/**', ' * @ts-expect-error', ' */',
    ]);
    expect(v).toHaveLength(5);
    expect(v.every((x) => v0(x, 'ESCAPE_HATCH'))).toBe(true);
  });
  it('does not flag directives mentioned mid-comment', () => {
    const v = scan('src/a.ts', [
      '// note: prefer types over @ts-ignore',
      '/* see docs for eslint-disable usage */',
      '/** JSDoc about @ts-nocheck in prose */',
    ]);
    expect(v).toHaveLength(0);
  });
  it('detects eslint/biome disables', () => {
    expect(scan('src/a.ts', ['// eslint-disable-next-line no-console', '/* biome-ignore lint/suspicious: x */'])).toHaveLength(2);
  });
  it('detects test skips and only', () => {
    const v = scan('tests/a.spec.ts', [
      'it.skip("flaky", () => {});',
      'describe.only("x", () => {});',
      'xit("y", () => {});',
      'xtest("z", () => {});',
      'xdescribe("w", () => {});',
      'fit("focused", () => {});',
      'fdescribe("focused suite", () => {});',
    ]);
    expect(v).toHaveLength(7);
    expect(v.every((x) => x.code === 'ESCAPE_HATCH')).toBe(true);
  });
  it('does not flag fit/fdescribe as member calls or substrings', () => {
    expect(scan('src/a.ts', ['model.fit(data);', 'const outfit = wear();'])).toHaveLength(0);
  });
  it('includes file/line/snippet/why/fix in every violation', () => {
    const v = scan('src/a.ts', ['const x: any = 1;']);
    const one = v[0]!;
    expect(one.file).toBe('src/a.ts');
    expect(one.line).toBe(1);
    expect(one.snippet).toContain(': any');
    expect(one.why.length).toBeGreaterThan(0);
    expect(one.fix.length).toBeGreaterThan(0);
  });
});

describe('escape-hatch: TypeScript false-positive prevention', () => {
  it('does not flag `: any` inside a string literal', () => {
    expect(scan('src/a.ts', ['const msg = "do not use : any";'])).toHaveLength(0);
  });
  it('does not flag `as any` inside template literals', () => {
    expect(scan('src/a.ts', ['const s = `avoid as any in code`;'])).toHaveLength(0);
  });
  it('does not flag patterns inside ordinary line comments', () => {
    expect(scan('src/a.ts', ['// avoid : any and as any here', '/* .skip( and .only( */'])).toHaveLength(0);
  });
  it('does not flag `.skip(` inside strings', () => {
    expect(scan('src/a.ts', ["const t = 'call .skip( later';"])).toHaveLength(0);
  });
  it('does not flag exit( or context (word boundary)', () => {
    expect(scan('src/a.ts', ['process.exit(1);', 'const ctx = context();'])).toHaveLength(0);
  });
  it('does not flag `any` as part of longer identifiers', () => {
    expect(scan('src/a.ts', ['const anyway = 1;', 'let x: anyhow = y;'])).toHaveLength(0);
  });
  it('does not flag directive text inside strings', () => {
    expect(scan('src/a.ts', ['const hint = "use @ts-ignore sparingly";'])).toHaveLength(0);
  });
});

describe('escape-hatch: template/f-string interpolation is code', () => {
  it('detects `as any` inside a ${} template interpolation', () => {
    const v = scan('src/a.ts', ['const s = `${v as any}`;']);
    expect(v).toHaveLength(1);
  });
  it('detects `as unknown as` inside ${} but not the surrounding text', () => {
    const v = scan('src/a.ts', ['const s = `x${y as unknown as T}z`;']);
    expect(v).toHaveLength(1);
  });
  it('detects escape hatches in nested ${} expressions and object literals', () => {
    const v = scan('src/a.ts', ['const s = `${o.k ? `n${q as any}` : `${{a:1}}`}`;']);
    expect(v).toHaveLength(1);
  });
  it('detects `.skip(` inside ${} interpolation', () => {
    const v = scan('src/a.ts', ['const s = `${it.skip(1)}`;']);
    expect(v).toHaveLength(1);
  });
  it('does not flag plain template text without interpolation', () => {
    expect(scan('src/a.ts', ['const s = `as any in words`;'])).toHaveLength(0);
  });
  it('does not flag escaped braces in f-strings as code', () => {
    expect(scan('pkg/a.py', ['x = f"{{cast(Any, y)}}"'])).toHaveLength(0);
  });
  it('detects cast(Any inside an f-string {} expression', () => {
    const v = scan('pkg/a.py', ['x = f"{cast(Any, y)}"']);
    expect(v).toHaveLength(1);
  });
  it('detects violations in triple-quoted f-string interpolation', () => {
    const v = scan('pkg/a.py', ['x = f"""{cast(Any, y)}"""']);
    expect(v).toHaveLength(1);
  });
});

describe('escape-hatch: Python', () => {
  it('detects type/lint/test bypasses', () => {
    const v = scan('pkg/a.py', [
      'x = cast(Any, raw)',
      'import os  # noqa: F401',
      'def f():  # type: ignore',
      '@pytest.mark.skip(reason="flaky")',
      '@unittest.skip("broken")',
      'pytest.skip("nope")',
      '# pylint: disable=C0114',
    ]);
    expect(v).toHaveLength(7);
  });
  it('does not flag noqa inside strings or ignore-case mismatches', () => {
    expect(scan('pkg/a.py', ['msg = "# noqa is bad"', 'note = "# type: ignore explained"'])).toHaveLength(0);
  });
  it('detects flake8-style noqa anywhere in the comment, case-insensitively', () => {
    const v = scan('pkg/a.py', [
      'x = 1  # explanation # noqa',
      'y = 1  ## noqa',
      'z = 1  # NOQA',
      'w = 1  # Noqa: F401',
    ]);
    expect(v).toHaveLength(4);
  });
  it('does not flag noqa-like words in comments', () => {
    expect(scan('pkg/a.py', ['x = 1  # noquals here', 'y = 1  # see noqa2 docs'])).toHaveLength(0);
  });
  it('flags conditional pytest.mark.skipif (it disables the test on some runs)', () => {
    expect(scan('pkg/a.py', ['@pytest.mark.skipif(sys.platform == "win32", reason="unix only")'])).toHaveLength(1);
  });
  it('does not flag comments mentioning pytest.skip', () => {
    expect(scan('pkg/a.py', ['# pytest.skip( is discouraged'])).toHaveLength(0);
  });
  it('handles triple-quoted strings without leaking', () => {
    expect(scan('pkg/a.py', ['doc = """example: # noqa here"""', 'x = "pytest.skip("'])).toHaveLength(0);
  });
});

describe('escape-hatch: options & diffs', () => {
  it('skips deleted files and non-added lines', () => {
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,1 +1,0 @@
-const x: any = 1;
`;
    expect(detectEscapeHatches(parseUnifiedDiff(d), OPTS)).toHaveLength(0);
  });
  it('respects language restriction', () => {
    const tsOnly: EscapeHatchOptions = { languages: ['typescript'], rules: ['type_bypass', 'lint_bypass', 'test_skip'] };
    expect(scan('pkg/a.py', ['x = cast(Any, y)'], tsOnly)).toHaveLength(0);
    expect(scan('src/a.ts', ['const x: any = 1;'], tsOnly)).toHaveLength(1);
  });
  it('respects rule filtering', () => {
    const noLint: EscapeHatchOptions = { languages: 'auto', rules: ['type_bypass'] };
    expect(scan('src/a.ts', ['// eslint-disable'], noLint)).toHaveLength(0);
    expect(scan('src/a.ts', ['const x: any = 1;'], noLint)).toHaveLength(1);
  });
  it('tracks block comments across consecutive added lines', () => {
    const v = scan('src/a.ts', [
      '/* multi line',
      ' * mention of as any inside comment',
      ' */',
      'const ok = 1;',
    ]);
    expect(v).toHaveLength(0);
  });
  it('handles multi-line template literals across consecutive lines', () => {
    const v = scan('src/a.ts', [
      'const s = `start',
      'as any inside template',
      'end`;',
      'const real: any = 1;',
    ]);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(4);
  });
  it('handles an unterminated string at EOL', () => {
    expect(scan('src/a.ts', ["const s = 'unterminated as any text;"])).toHaveLength(0);
  });
  it('handles unterminated template at EOL', () => {
    const v = scan('src/a.ts', ['const s = `unterminated', 'as any still inside;']);
    expect(v).toHaveLength(0);
  });
  it('handles block comment closing mid-line then code', () => {
    const v = scan('src/a.ts', ['const x = 1 /* note: as any */ + 2;']);
    expect(v).toHaveLength(0);
  });
  it('handles escaped quotes inside strings', () => {
    expect(scan('src/a.ts', ['const s = "escaped \\" as any";'])).toHaveLength(0);
    expect(scan('src/a.ts', ["const s = 'it\\'s .skip( test';"])).toHaveLength(0);
  });
  it('masks multi-line python triple-quoted strings', () => {
    const v = scan('pkg/a.py', [
      'doc = """',
      '# noqa inside docstring',
      'pytest.skip( inside docstring',
      '"""',
      'x = cast(Any, y)',
    ]);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(5);
  });
  it('handles unterminated python strings and .pyi files', () => {
    expect(scan('pkg/a.pyi', ["s = 'open # noqa"])).toHaveLength(0);
    expect(scan('pkg/a.pyi', ['def f(x: int) -> str: ...  # type: ignore'])).toHaveLength(1);
  });
  it('handles python triple-quote open and close on same line', () => {
    expect(scan('pkg/a.py', ["d = '''x # noqa y'''", "e = \"\"\"type: ignore\"\"\""])).toHaveLength(0);
  });
  it('flags type bypass in single-quoted region boundary', () => {
    const v = scan('pkg/a.py', ["x = 'safe'  # type: ignore[arg-type]"]);
    expect(v).toHaveLength(1);
  });
  it('resets state on non-consecutive added lines', () => {
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,0 +2 @@
+/* opens
@@ -10,0 +12 @@
+const real: any = 1;
`;
    const v = detectEscapeHatches(parseUnifiedDiff(d), OPTS);
    // line 12 is not consecutive with line 2 → state reset → : any detected
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(12);
  });
});

function v0(v: { code: string }, code: string): boolean {
  return v.code === code;
}

describe('escape-hatch: file filtering', () => {
  it('skips files with unsupported extensions', () => {
    expect(scan('README.md', ['const x: any = 1;', 'y = 1  # noqa'])).toHaveLength(0);
  });
  it('produces nothing when the ruleset is empty', () => {
    expect(
      scan('src/a.ts', ['const x: any = 1;'], { ...OPTS, rules: [] }),
    ).toHaveLength(0);
  });
});
