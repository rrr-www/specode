import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  isGovernancePath,
  isGovernanceViolation,
  parseSpecLockManifestDetailed,
  invalidLockViolation,
  createSpecLockManifest,
  serializeManifest,
  parseSpecLockManifest,
  verifySpecLock,
  countTests,
  countTestsForPath,
  checkGovernanceChanges,
} from '../../src/domain/spec-lock.js';
import type { SpecFileEntry } from '../../src/domain/spec-lock.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { Violation } from '../../src/domain/types.js';
import { exitCodeFor } from '../../src/cli/commands/check.js';

const shaArb = fc
  .array(fc.constantFrom(...'0123456789abcdef'.split('')), { minLength: 64, maxLength: 64 })
  .map((c) => c.join(''));

const entry = (path: string, sha256: string, testCount?: number): SpecFileEntry => ({
  path: toPosixPath(path),
  sha256,
  lines: 10,
  ...(testCount !== undefined ? { testCount } : {}),
});

const MANIFEST = createSpecLockManifest(
  [entry('b/spec.ts', 'b'.repeat(64), 3), entry('a/spec.ts', 'a'.repeat(64), 2)],
  { lockedAt: '2026-01-01T00:00:00Z', reason: 'initial' },
);

describe('createSpecLockManifest / serializeManifest', () => {
  it('sorts files by path for deterministic output', () => {
    const m = createSpecLockManifest(
      [entry('z/x.ts', '1'.repeat(64)), entry('a/x.ts', '2'.repeat(64))],
      { lockedAt: '2026-01-01T00:00:00Z' },
    );
    expect(Object.keys(m.files)).toEqual(['a/x.ts', 'z/x.ts']);
    const s = serializeManifest(m);
    expect(s.indexOf('a/x.ts')).toBeLessThan(s.indexOf('z/x.ts'));
    expect(s.endsWith('\n')).toBe(true);
  });

  it('round-trips through parseSpecLockManifest', () => {
    const parsed = parseSpecLockManifest(serializeManifest(MANIFEST));
    expect(parsed).toEqual(MANIFEST);
  });

  it('rejects malformed manifests', () => {
    expect(parseSpecLockManifest('not json')).toBeNull();
    expect(parseSpecLockManifest('{"version":2}')).toBeNull();
    expect(parseSpecLockManifest('{"version":1,"lockedAt":"x","files":{"a":{"sha256":"zz","lines":1}}}')).toBeNull();
  });

  it('PBT: output is identical regardless of entry ordering', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.record({ p: fc.stringMatching(/^[a-z/._-]{1,20}$/), s: shaArb }),
          { minLength: 0, maxLength: 8, selector: (r) => r.p },
        ),
        (rs) => {
          const mk = (arr: typeof rs) =>
            serializeManifest(
              createSpecLockManifest(
                arr.map((r) => entry(r.p, r.s)),
                { lockedAt: 't' },
              ),
            );
          return mk(rs) === mk([...rs].reverse());
        },
      ),
    );
  });
});

describe('duplicate normalized paths', () => {
  it('picks a deterministic winner regardless of input order', () => {
    // `entry()` normalizes paths, so two entries can share one manifest key
    // with different payloads — the winner must not depend on input order.
    const a = entry('./dup.ts', '0'.repeat(64));
    const b = entry('dup.ts', '1'.repeat(64));
    const m1 = serializeManifest(createSpecLockManifest([a, b], { lockedAt: 't' }));
    const m2 = serializeManifest(createSpecLockManifest([b, a], { lockedAt: 't' }));
    expect(m1).toBe(m2);
    expect(Object.keys(JSON.parse(m1).files)).toEqual(['dup.ts']);
  });
  it('falls back through lines and testCount when key and sha match', () => {
    const mk = (a: SpecFileEntry, b: SpecFileEntry) => [
      serializeManifest(createSpecLockManifest([a, b], { lockedAt: 't' })),
      serializeManifest(createSpecLockManifest([b, a], { lockedAt: 't' })),
    ];
    const sha = 'a'.repeat(64);
    const [l1, l2] = mk(
      { ...entry('d.ts', sha), lines: 5 },
      { ...entry('d.ts', sha), lines: 9 },
    );
    expect(l1).toBe(l2);
    const [t1, t2] = mk(
      { ...entry('d.ts', sha), lines: 9, testCount: 2 },
      { ...entry('d.ts', sha), lines: 9 },
    );
    expect(t1).toBe(t2);
  });
});

describe('verifySpecLock', () => {
  it('passes when current matches the lock', () => {
    const r = verifySpecLock(MANIFEST, [entry('a/spec.ts', 'a'.repeat(64), 2), entry('b/spec.ts', 'b'.repeat(64), 3)]);
    expect(r.violations).toHaveLength(0);
    expect(r.acknowledged).toBe(false);
  });

  it('detects modified spec files', () => {
    const r = verifySpecLock(MANIFEST, [entry('a/spec.ts', 'f'.repeat(64), 2), entry('b/spec.ts', 'b'.repeat(64), 3)]);
    expect(r.violations).toHaveLength(1);
    expect(r.violations[0]?.kind).toBe('modified');
    expect(r.violations[0]?.file).toBe('a/spec.ts');
    expect(r.violations[0]?.code).toBe('SPEC_LOCK_VIOLATION');
  });

  it('detects deleted spec files', () => {
    const r = verifySpecLock(MANIFEST, [entry('a/spec.ts', 'a'.repeat(64), 2)]);
    expect(r.violations[0]?.kind).toBe('deleted');
    expect(r.violations[0]?.file).toBe('b/spec.ts');
  });

  it('detects test count decreases separately from hash changes', () => {
    const r = verifySpecLock(MANIFEST, [
      entry('a/spec.ts', 'a'.repeat(64), 2),
      entry('b/spec.ts', 'e'.repeat(64), 1), // modified AND fewer tests
    ]);
    const kinds = r.violations.map((v) => v.kind).sort();
    expect(kinds).toEqual(['modified', 'test_count_decreased']);
  });

  it('reports added spec files without violating', () => {
    const r = verifySpecLock(MANIFEST, [
      entry('a/spec.ts', 'a'.repeat(64), 2),
      entry('b/spec.ts', 'b'.repeat(64), 3),
      entry('new/spec.ts', '9'.repeat(64), 1),
    ]);
    expect(r.violations).toHaveLength(0);
    expect(r.addedSpecFiles).toEqual(['new/spec.ts']);
  });

  it('skips test-count check when either side lacks a count', () => {
    const m = createSpecLockManifest([entry('a/spec.md', 'a'.repeat(64), undefined)], { lockedAt: 't' });
    const r = verifySpecLock(m, [entry('a/spec.md', 'a'.repeat(64), 5)]);
    expect(r.violations).toHaveLength(0);
    const m2 = createSpecLockManifest([entry('b/spec.ts', 'b'.repeat(64), 3)], { lockedAt: 't' });
    const cur = { path: toPosixPath('b/spec.ts'), sha256: 'b'.repeat(64), lines: 10 };
    const r2 = verifySpecLock(m2, [cur]);
    expect(r2.violations).toHaveLength(0);
  });

  it('acknowledges violations when allowSpecChange', () => {
    const r = verifySpecLock(MANIFEST, [entry('a/spec.ts', 'f'.repeat(64), 2), entry('b/spec.ts', 'b'.repeat(64), 3)], {
      allowSpecChange: true,
    });
    expect(r.acknowledged).toBe(true);
    expect(r.violations.every((v) => v.acknowledged === true)).toBe(true);
  });

  it('PBT: any single-char content change produces a modified violation', () => {
    const hexOther = (c: string) => (c === 'a' ? 'b' : 'a');
    fc.assert(
      fc.property(shaArb, fc.nat({ max: 63 }), (sha, i) => {
        const tampered = sha.slice(0, i) + hexOther(sha[i] ?? 'a') + sha.slice(i + 1);
        const m = createSpecLockManifest([entry('s.ts', sha)], { lockedAt: 't' });
        const r = verifySpecLock(m, [entry('s.ts', tampered)]);
        return r.violations.some((v) => v.kind === 'modified');
      }),
    );
  });
});

describe('countTests', () => {
  it('counts live it/test in TS (a skipped test is not a live test)', () => {
    const src = 'it("a", () => {});\ntest("b", () => {});\nit.skip("c", () => {});\ndescribe("d", () => {});';
    expect(countTests(src, 'typescript')).toBe(2);
  });
  it('counts def test_ in python', () => {
    expect(countTests('def test_a():\n  pass\nasync def test_b():\n  pass\ndef helper():\n  pass', 'python')).toBe(2);
  });
  it('does not count inside identifiers (e.g. "suite(", "contest")', () => {
    expect(countTests('suite(x)\nconst contest = 1;', 'typescript')).toBe(0);
  });
  it('countTestsForPath returns undefined for non-test languages', () => {
    expect(countTestsForPath('x', 'a.md')).toBeUndefined();
    expect(countTestsForPath('def test_x():', 'a.py')).toBe(1);
  });
});

describe('checkGovernanceChanges', () => {
  it('flags specode.yaml, .specode.lock.json and .github/workflows/** as SPEC_LOCK_VIOLATION', () => {
    const v = checkGovernanceChanges(
      ['specode.yaml', '.specode.lock.json', '.github/workflows/ci.yml', 'src/a.ts'].map(toPosixPath),
    );
    expect(v).toHaveLength(3);
    expect(v.every((x) => x.code === 'SPEC_LOCK_VIOLATION' && x.kind === 'governance')).toBe(true);
    expect(v.map((x) => x.file)).toEqual([
      '.github/workflows/ci.yml',
      '.specode.lock.json',
      'specode.yaml',
    ]);
  });

  it('emits nothing for ordinary files and non-CI .github paths', () => {
    const v = checkGovernanceChanges(
      ['src/a.ts', 'tests/b.spec.ts', '.github/PULL_REQUEST_TEMPLATE.md', 'docs/x.md'].map(toPosixPath),
    );
    expect(v).toHaveLength(0);
  });

  it('flags a change to only a composite action as one governance violation', () => {
    const v = checkGovernanceChanges([toPosixPath('.github/actions/setup/action.yml')]);
    expect(v).toHaveLength(1);
    expect(v[0]!.kind).toBe('governance');
    expect(v[0]!.file).toBe('.github/actions/setup/action.yml');
  });

  it('marks violations acknowledged when allowSpecChange (spec-change-approved label)', () => {
    const v = checkGovernanceChanges([toPosixPath('specode.yaml')], { allowSpecChange: true });
    expect(v).toHaveLength(1);
    expect(v[0]!.acknowledged).toBe(true);
  });

  it('fix names --allow-spec-change so a local user is never stuck after a re-lock', () => {
    // The label only exists in CI; locally the acknowledgment mechanism is the
    // flag itself (CI derives the flag FROM the label). A fix that only says
    // "label the PR" leaves a developer who just re-locked with no way forward.
    const v = checkGovernanceChanges([toPosixPath('.specode.lock.json')]);
    expect(v[0]!.fix).toContain('--allow-spec-change');
    expect(v[0]!.fix).toContain('spec-change-approved');
  });

  it('spec-lock why explains the --allow-spec-change acknowledgment path', () => {
    const r = verifySpecLock(MANIFEST, [entry('a/spec.ts', 'f'.repeat(64), 2), entry('b/spec.ts', 'b'.repeat(64), 3)]);
    const modified = r.violations.find((v) => v.kind === 'modified');
    expect(modified).toBeDefined();
    expect(modified!.why).toContain('--allow-spec-change');
  });

  it('PBT: only governance paths produce violations', () => {
    const GOV = new Set(['specode.yaml', '.specode.lock.json']);
    const CI = new Set(['action.yml', 'action.yaml', 'codeowners', '.github/codeowners', 'docs/codeowners']);
    const isCi = (p: string) => CI.has(p) || p.startsWith('.github/workflows/') || p.startsWith('.github/actions/');
    // `.gitattributes` (any directory) is governance too; `../` climbs out of
    // the specode root, where only ancestor CI code/CODEOWNERS/.gitattributes count.
    const isGov = (p: string) => {
      const rest = p.replace(/^(\.\.\/)+/, '');
      if (rest !== p) return rest === '.gitattributes' || isCi(rest);
      return GOV.has(p) || isCi(p) || p === '.gitattributes' || p.endsWith('/.gitattributes');
    };
    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[a-z._/-]{1,30}$/), { maxLength: 10 }),
        (paths) => {
          const out = checkGovernanceChanges(paths.map(toPosixPath));
          return (
            out.every((v) => isGov(v.file as string)) &&
            out.length === paths.filter(isGov).length
          );
        },
      ),
    );
  });
});

describe('createSpecLockManifest — dedupe', () => {
  it('keeps the first occurrence when paths repeat', () => {
    const m = createSpecLockManifest(
      [
        { path: toPosixPath('a.spec.ts'), sha256: 'x'.repeat(64), lines: 1 },
        { path: toPosixPath('a.spec.ts'), sha256: 'y'.repeat(64), lines: 2 },
      ],
      { lockedAt: '2026-01-01T00:00:00Z', reason: 'r' },
    );
    expect(Object.keys(m.files)).toHaveLength(1);
    expect(m.files['a.spec.ts']?.lines).toBe(1);
  });
});

describe('exitCodeFor — governance violations cannot be defused by mode', () => {
  const gov = () =>
    checkGovernanceChanges([toPosixPath('specode.yaml')]).map((v) => v as Violation);
  const escapeHatch: Violation = {
    code: 'ESCAPE_HATCH',
    file: toPosixPath('src/a.ts'),
    line: 1,
    message: 'm',
    why: 'w',
    fix: 'f',
  };

  it('unacknowledged governance violation exits 1 even in observe mode', () => {
    expect(exitCodeFor({ violations: gov(), config: { mode: 'observe' } })).toBe(1);
  });

  it('acknowledged governance violation (spec-change-approved) exits 0 in observe mode', () => {
    const acked = gov().map((v) => ({ ...v, acknowledged: true as const }));
    expect(exitCodeFor({ violations: acked, config: { mode: 'observe' } })).toBe(0);
  });

  it('ordinary violations still respect observe mode', () => {
    expect(exitCodeFor({ violations: [escapeHatch], config: { mode: 'observe' } })).toBe(0);
    expect(exitCodeFor({ violations: [escapeHatch], config: { mode: 'enforce' } })).toBe(1);
  });
});

// ---------- governance: renames, .gitattributes, presets, outside the root ----------

describe('isGovernancePath — extended contract', () => {
  const gov = (p: string, extra: readonly string[] = []) => isGovernancePath(toPosixPath(p), extra);

  it('treats .gitattributes in any directory of the root as governance', () => {
    expect(gov('.gitattributes')).toBe(true);
    expect(gov('src/deep/.gitattributes')).toBe(true);
    expect(gov('src/x.gitattributes')).toBe(false);
  });

  it('treats explicitly passed preset/config files as governance', () => {
    expect(gov('team.yaml', ['team.yaml'])).toBe(true);
    expect(gov('presets/team.yaml', ['presets/team.yaml'])).toBe(true);
    expect(gov('team.yaml')).toBe(false);
  });

  it('outside the specode root only ancestor .gitattributes and workflows count', () => {
    expect(gov('../../.github/workflows/ci.yml')).toBe(true);
    expect(gov('../.gitattributes')).toBe(true);
    expect(gov('../q/.gitattributes')).toBe(false);
    expect(gov('../specode.yaml')).toBe(false);
    expect(gov('../q/specode.yaml')).toBe(false);
  });
});

describe('checkGovernanceChanges — extra paths and dedupe', () => {
  it('flags a preset file passed via extraPaths and dedupes repeated paths', () => {
    const v = checkGovernanceChanges(['team.yaml', 'team.yaml', 'src/a.ts'].map(toPosixPath), {
      extraPaths: ['team.yaml'],
    });
    expect(v.map((x) => x.file)).toEqual(['team.yaml']);
  });
});

describe('parseSpecLockManifestDetailed — absent vs invalid', () => {
  it('returns the manifest for valid input', () => {
    const r = parseSpecLockManifestDetailed(serializeManifest(MANIFEST));
    expect(r.ok && r.manifest).toEqual(MANIFEST);
  });

  it('reports a JSON syntax error with its line', () => {
    const r = parseSpecLockManifestDetailed('{\n  "version": 1,\n  oops\n}');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toMatch(/JSON/);
    expect(r.line).toBe(3);
  });

  it('reports schema violations by field path', () => {
    const r = parseSpecLockManifestDetailed('{"version":2,"lockedAt":"x","files":{}}');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain('version');
    expect(r.line).toBeUndefined();
  });

  it('invalidLockViolation is a blocking, never-acknowledged SPEC_LOCK_VIOLATION', () => {
    const v = invalidLockViolation(toPosixPath('.specode.lock.json'), 'bad', 3);
    expect(v.code).toBe('SPEC_LOCK_VIOLATION');
    expect(v.kind).toBe('invalid_lock');
    expect(v.line).toBe(3);
    expect(v.acknowledged).toBeUndefined();
    expect(v.fix).toContain('specode lock');
    expect(isGovernanceViolation(v)).toBe(true);
    expect(exitCodeFor({ violations: [v], config: { mode: 'observe' } })).toBe(1);
    expect(invalidLockViolation(toPosixPath('.specode.lock.json'), 'bad').line).toBeUndefined();
  });
});

describe('spec-lock violation fixes are single actions', () => {
  it('modified/deleted/test_count fixes name exactly one action', () => {
    const r = verifySpecLock(MANIFEST, [entry('a/spec.ts', 'f'.repeat(64), 1)]);
    expect(r.violations.length).toBeGreaterThanOrEqual(3);
    for (const v of r.violations) {
      expect(v.fix).not.toMatch(/\band label\b|, or /);
    }
  });

  it('modified/deleted fixes still lead with restore and name the intended-change re-lock path', () => {
    // "Restore" alone is a dead end when the spec edit was intended — the
    // legitimate path (re-lock) must be reachable from the fix itself.
    const r = verifySpecLock(MANIFEST, [entry('a/spec.ts', 'f'.repeat(64), 1)]);
    const fixFor = (k: string): string => r.violations.find((v) => v.kind === k)?.fix ?? '';
    for (const k of ['modified', 'deleted']) {
      expect(fixFor(k)).toContain('Restore');
      expect(fixFor(k)).toContain('specode lock --reason');
    }
  });
});

describe('countTests — comments, strings and skips are not live tests', () => {
  const ts = (s: string) => countTests(s, 'typescript');
  const py = (s: string) => countTests(s, 'python');
  const SKIP = 'skip';

  it('ignores line and block comments', () => {
    expect(ts('// it("a", () => {});\n/* test("b", () => {});\nit("c") */\nit("d", () => {});')).toBe(1);
  });

  it('ignores string and template literals', () => {
    expect(ts(`const s = 'it("a")'; const t = "test(1)"; const u = \`it(\${1})\`;\nit("live", () => {});`)).toBe(1);
  });

  it('counts code inside template ${} but not the template text', () => {
    expect(ts('const s = `x ${it("a", f)} it("b")`;')).toBe(1);
  });

  it('does not count skipped, todo or x-prefixed tests, nor tests in a skipped describe', () => {
    const src = [
      `it.${SKIP}("a", () => {});`,
      'it.todo("b");',
      `test.${SKIP}If(true)("c", () => {});`,
      'xit("d", () => {});',
      `describe.${SKIP}("e", () => { it("f", () => {}); test("g", () => {}); });`,
      'xdescribe("h", () => { it("i", () => {}); });',
      'describe("j", () => { it("k", () => {}); });',
      'it.only("l", () => {});',
      'it.each([1, 2])("m %i", () => {});',
    ].join('\n');
    expect(ts(src)).toBe(3);
  });

  it('handles regex literals containing quotes and escapes in strings', () => {
    expect(ts('const r = /it\\("/; const s = "a\\"it(";\nit("x", () => {});')).toBe(1);
    expect(ts('const n = a / b; it("x", () => {}); const m = c / d;')).toBe(1);
    expect(ts('const r = /[/]it(/; it("x", () => {});')).toBe(1);
  });

  it('tolerates unterminated comments, strings and templates', () => {
    expect(ts('it("a", f); /* never closed it("b")')).toBe(1);
    expect(ts('it("a", f); const s = "never closed it(')).toBe(1);
    expect(ts('it("a", f); const s = `never ${closed} it(')).toBe(1);
    expect(ts(`describe.${SKIP}("x", () => { it("y")`)).toBe(0);
  });

  it('python: ignores comments, strings, docstrings and skip decorators', () => {
    const src = [
      '# def test_a(): pass',
      'S = "def test_b(): pass"',
      '"""',
      'def test_c(): pass',
      '"""',
      `@pytest.mark.${SKIP}(reason="x")`,
      'def test_d(): pass',
      `@unittest.${SKIP}If(True, "x")`,
      'def test_e(): pass',
      '@pytest.mark.parametrize("x", [1])',
      'def test_f(x): pass',
      "T = '''def test_g(): pass'''",
      "U = 'it\\'s def test_h(): pass'",
      'async def test_i(): pass',
    ].join('\n');
    expect(py(src)).toBe(2);
  });

  it('python: a skip-decorated class skips its methods only', () => {
    const src = [
      `@unittest.${SKIP}("x")`,
      'class TestA:',
      '    def test_a(self): pass',
      '',
      '    def test_b(self): pass',
      'class TestB:',
      '    def test_c(self): pass',
      'def test_d(): pass',
    ].join('\n');
    expect(py(src)).toBe(2);
  });

  it('PBT: wrapping a live test in a comment never increases the count', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('it("a", f);', 'test("b", f);', 'const x = 1;'), { maxLength: 8 }), (lines) => {
        const live = ts(lines.join('\n'));
        const commented = ts(lines.map((l) => `// ${l}`).join('\n'));
        return commented === 0 && live === lines.filter((l) => !l.startsWith('const')).length;
      }),
    );
  });
});

describe('parseSpecLockManifestDetailed — edge reasons', () => {
  it('omits the line when the JSON error has none, and names the root for a non-object', () => {
    const empty = parseSpecLockManifestDetailed('');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.line).toBeUndefined();
    const scalar = parseSpecLockManifestDetailed('5');
    expect(scalar.ok).toBe(false);
    if (!scalar.ok) expect(scalar.reason).toContain('(root)');
  });

  it('countTests: regexes ending at EOF, escaped slashes and multi-line skip decorators', () => {
    expect(countTests('const r = /a\\/it(/; it("x", f);', 'typescript')).toBe(1);
    expect(countTests('it("x", f); const r = (/abc', 'typescript')).toBe(1);
    const py = ['@pytest.mark.' + 'skip(', '    reason="later",', ')', 'def test_a(): pass', 'def test_b(): pass'].join('\n');
    expect(countTests(py, 'python')).toBe(1);
  });
});

describe('countTests — masking edge cases', () => {
  const ts = (s: string) => countTests(s, 'typescript');
  it('a regex-looking slash without a closing slash on its line is division', () => {
    expect(ts('const r = (/abc\nit("x", f);')).toBe(1);
  });
  it('escaped backticks and nested braces inside templates', () => {
    expect(ts('const s = `a\\` it("no")`;\nit("x", f);')).toBe(1);
    expect(ts('const s = `${ {a: 1}.a } it("no")`;\nit("x", f);')).toBe(1);
  });
  it('python: unterminated one-line strings end at the newline; trailing comment at EOF', () => {
    expect(countTests("x = 'abc\ndef test_a(): pass", 'python')).toBe(1);
    expect(countTests('def test_a(): pass  # trailing', 'python')).toBe(1);
  });
});
