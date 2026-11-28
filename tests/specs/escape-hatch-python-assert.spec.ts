/**
 * Python tautological assertions: `assert True` (and `assertTrue(True)`)
 * always passes, so a test body reduced to it verifies nothing — the same
 * silence as a skip. Reported as `test_skip` on added lines only.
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

describe('python: tautological assert', () => {
  it('detects assert True in its common spellings as a test skip', () => {
    const added = [
      'def test_a():',
      '    assert True',
      '    assert True, "placeholder"',
      '    assert (True)',
      '    assert(True)',
      '    assert True  # TODO real check',
      '    self.assertTrue(True)',
    ];
    const hits = scan('tests/test_a.py', added);
    expect(hits.map((h) => h.line)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(hits.every((h) => h.code === 'ESCAPE_HATCH' && h.message.includes('assert True'))).toBe(true);
    // The rule category is test_skip: selecting it alone reports every line.
    expect(scan('tests/test_a.py', added, { languages: 'auto', rules: ['test_skip'] })).toHaveLength(6);
  });

  it('does not flag assertions that compare or call something', () => {
    const added = [
      '    assert True == result',
      '    assert True is f()',
      '    assert result is True',
      '    assert flag',
      '    assert Truex',
      'check = assertTrue',
      'fns = [assertTrue, other]',
      '    self.assertTrue(result)',
      '    self.assertTrue(True == result)',
    ];
    expect(scan('tests/test_a.py', added)).toHaveLength(0);
  });

  it('ignores comments and strings', () => {
    expect(scan('tests/test_a.py', ['# assert True is a placeholder', 'x = "assert True"'])).toHaveLength(0);
  });

  it('is a Python-only signature and respects the rule selection', () => {
    expect(scan('src/a.ts', ['assert(True);'])).toHaveLength(0);
    const only: EscapeHatchOptions = { languages: 'auto', rules: ['type_bypass', 'lint_bypass'] };
    expect(scan('tests/test_a.py', ['    assert True'], only)).toHaveLength(0);
  });

  it('only checks added lines', () => {
    const diff = `diff --git a/tests/test_a.py b/tests/test_a.py
index 1..2 100644
--- a/tests/test_a.py
+++ b/tests/test_a.py
@@ -1,2 +1,2 @@
 def test_a():
-    assert True
+    assert compute() == 3
`;
    expect(detectEscapeHatches(parseUnifiedDiff(diff), OPTS)).toHaveLength(0);
  });
});
