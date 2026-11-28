/**
 * Python suppressions of the same kind as the ones already detected:
 * `# pyright: ignore` (a type-checker bypass like `# type: ignore`) and
 * pytest's xfail forms (a test that no longer has to pass, like a skip).
 */
import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '../../src/domain/diff-parser.js';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { EscapeHatchOptions } from '../../src/domain/escape-hatch.js';

const OPTS: EscapeHatchOptions = {
  languages: 'auto',
  rules: ['type_bypass', 'lint_bypass', 'test_skip'],
};

function scan(path: string, added: readonly string[], opts = OPTS) {
  const body = added.map((l) => `+${l}`).join('\n');
  const diff = `diff --git a/${path} b/${path}
index 1..2 100644
--- a/${path}
+++ b/${path}
@@ -0,0 +1,${added.length} @@
${body}
`;
  return detectEscapeHatches(parseUnifiedDiff(diff), opts);
}

const RULES = ['type_bypass', 'lint_bypass', 'test_skip'] as const;

/** Per added line, the rule categories whose selection alone reports it. */
function rulesByLine(path: string, added: readonly string[]): Array<[number | undefined, string]> {
  const out: Array<[number | undefined, string]> = [];
  for (const rule of RULES) {
    for (const v of scan(path, added, { languages: 'auto', rules: [rule] })) out.push([v.line, rule]);
  }
  return out.sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
}

describe('python: pyright ignore comments', () => {
  it('detects the bare and the rule-scoped form as a type bypass', () => {
    const added = ['x = f()  # pyright: ignore', 'y = g()  # pyright: ignore[reportGeneralTypeIssues]'];
    const v = scan('pkg/a.py', added);
    expect(v.map((x) => [x.code, x.file, x.line])).toEqual([
      ['ESCAPE_HATCH', 'pkg/a.py', 1],
      ['ESCAPE_HATCH', 'pkg/a.py', 2],
    ]);
    expect(v[0]?.message).toContain('# pyright: ignore');
    expect(rulesByLine('pkg/a.py', added)).toEqual([
      [1, 'type_bypass'],
      [2, 'type_bypass'],
    ]);
  });

  it('tolerates spacing variants and a trailing second comment', () => {
    expect(scan('pkg/a.py', ['x = f()  #pyright:ignore'])).toHaveLength(1);
    expect(scan('pkg/a.py', ['x = f()  #   pyright:   ignore [reportFoo]'])).toHaveLength(1);
    expect(scan('pkg/a.py', ['x = f()  # pyright: ignore  # explained below'])).toHaveLength(1);
    expect(scan('pkg/a.py', ['x = f()  # why # pyright: ignore'])).toHaveLength(1);
  });

  it('works in .pyi stubs', () => {
    expect(scan('pkg/a.pyi', ['x: int  # pyright: ignore'])).toHaveLength(1);
  });

  it('reports both signatures when both checkers are silenced on one line', () => {
    const v = scan('pkg/a.py', ['x = f()  # type: ignore # pyright: ignore']);
    expect(v.map((x) => x.line)).toEqual([1, 1]);
    expect(v.map((x) => x.message).join('\n')).toContain('# pyright: ignore');
  });

  it('ignores prose that merely mentions it, and string contents', () => {
    expect(scan('pkg/a.py', ['x = 1  # do not use pyright: ignore here'])).toHaveLength(0);
    expect(scan('pkg/a.py', ['x = 1  # pyright: ignored modules are listed below'])).toHaveLength(0);
    expect(scan('pkg/a.py', ['msg = "# pyright: ignore"', "doc = '''# pyright: ignore'''"])).toHaveLength(0);
    expect(scan('pkg/a.py', ['x = 1  # pyright: strict'])).toHaveLength(0);
  });

  it('respects the rule selection', () => {
    const only: EscapeHatchOptions = { languages: 'auto', rules: ['test_skip'] };
    expect(scan('pkg/a.py', ['x = f()  # pyright: ignore'], only)).toHaveLength(0);
  });

  it('is a Python-only signature', () => {
    expect(scan('src/a.ts', ['const x = f(); // pyright: ignore'])).toHaveLength(0);
  });
});

describe('python: pytest xfail', () => {
  it('detects the decorator with and without arguments as a test skip', () => {
    const added = [
      '@pytest.mark.xfail',
      'def test_a(): ...',
      '@pytest.mark.xfail(reason="flaky", strict=False)',
      'def test_b(): ...',
    ];
    expect(scan('tests/test_a.py', added).map((x) => x.line)).toEqual([1, 3]);
    expect(rulesByLine('tests/test_a.py', added)).toEqual([
      [1, 'test_skip'],
      [3, 'test_skip'],
    ]);
  });

  it('detects the marker outside a decorator', () => {
    expect(scan('tests/test_a.py', ['pytestmark = pytest.mark.xfail'])).toHaveLength(1);
    expect(scan('tests/test_a.py', ['    pytest.param(1, marks=pytest.mark.xfail(reason="x")),'])).toHaveLength(1);
    expect(scan('tests/test_a.py', ['from pytest import mark', '@mark.xfail'])).toHaveLength(1);
    expect(scan('tests/test_a.py', ['@pytest . mark . xfail'])).toHaveLength(1);
  });

  it('detects the imperative pytest.xfail( call', () => {
    expect(scan('tests/test_a.py', ['    pytest.xfail("not ready")'])).toHaveLength(1);
    expect(rulesByLine('tests/test_a.py', ['    pytest.xfail("not ready")'])).toEqual([[1, 'test_skip']]);
  });

  it('ignores comments, strings and look-alike names', () => {
    expect(scan('tests/test_a.py', ['# pytest.mark.xfail is discouraged', '# pytest.xfail( too'])).toHaveLength(0);
    expect(scan('tests/test_a.py', ['x = "@pytest.mark.xfail"', "y = 'pytest.xfail('"])).toHaveLength(0);
    expect(scan('tests/test_a.py', ['@pytest.mark.xfailing', 'pytest.xfailed(1)', 'report.xfail = True'])).toHaveLength(0);
    expect(scan('tests/test_a.py', ['outcome = result.xfail("x")'])).toHaveLength(0);
  });

  it('respects the rule selection', () => {
    const only: EscapeHatchOptions = { languages: 'auto', rules: ['type_bypass'] };
    expect(scan('tests/test_a.py', ['@pytest.mark.xfail'], only)).toHaveLength(0);
  });

  it('keeps the existing skip signatures intact', () => {
    expect(scan('tests/test_a.py', ['@pytest.mark.skip', '@pytest.mark.skipif(True, reason="x")', 'pytest.skip("x")'])).toHaveLength(3);
    expect(scan('pkg/a.py', ['x = f()  # type: ignore[arg-type]'])).toHaveLength(1);
  });
});
