/**
 * Spec: Reverse-Spec ↔ test linkage. Each LLM spec item's free-text
 * `testRef` is resolved deterministically against the spec files the
 * pipeline knows about: `linked` only when it names a real spec/test file
 * (and an in-range line, when given) or an added test, `unverified` when the
 * claim cannot be confirmed, `missing` when the item names no test.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import picomatch from 'picomatch';
import {
  classifyTestLink,
  linkTests,
  parseTestRef,
  testLinkGaps,
} from '../../src/domain/spec-test-link.js';
import type { TestLinkContext } from '../../src/domain/spec-test-link.js';
import { renderDecisionCard } from '../../src/domain/decision-card.js';
import type { DecisionCardInput, LlmSpecItem } from '../../src/domain/decision-card.js';
import { parseCommitSha } from '../../src/domain/sha-discipline.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { PosixPath } from '../../src/domain/types.js';

const isSpec = picomatch(['tests/specs/**/*.spec.ts'], { dot: true });

const ctx: TestLinkContext = {
  isSpecPath: (p: PosixPath) => isSpec(p),
  knownSpecFiles: new Set(['tests/specs/tax.spec.ts', 'src/a.test.ts', 'tests/test_x.py', 'docs/notes.md']),
  lineCounts: new Map([['tests/specs/tax.spec.ts', 40]]),
  addedTestNames: ['adds tax', 'test_rounding'],
};

const classify = (ref: string | undefined) => classifyTestLink(ref, ctx);

describe('parseTestRef', () => {
  it('reads a bare path, path:line, path:line:col, path#Lline and "path L18"', () => {
    expect(parseTestRef('tests/specs/tax.spec.ts')).toEqual({ kind: 'path', path: 'tests/specs/tax.spec.ts' });
    expect(parseTestRef('tests/specs/tax.spec.ts:18')).toEqual({ kind: 'path', path: 'tests/specs/tax.spec.ts', line: 18 });
    expect(parseTestRef('tests/specs/tax.spec.ts:18:5')).toEqual({ kind: 'path', path: 'tests/specs/tax.spec.ts', line: 18 });
    expect(parseTestRef('tests/specs/tax.spec.ts#L18')).toEqual({ kind: 'path', path: 'tests/specs/tax.spec.ts', line: 18 });
    expect(parseTestRef('tests/specs/tax.spec.ts L18')).toEqual({ kind: 'path', path: 'tests/specs/tax.spec.ts', line: 18 });
    expect(parseTestRef('tests/specs/tax.spec.ts line 18')).toEqual({ kind: 'path', path: 'tests/specs/tax.spec.ts', line: 18 });
  });
  it('reads path::name (pytest style, nested classes kept in the name)', () => {
    expect(parseTestRef('tests/test_x.py::TestA::test_b')).toEqual({ kind: 'path', path: 'tests/test_x.py', name: 'TestA::test_b' });
  });
  it('normalises backslashes, ./ prefixes and wrapping backticks or quotes', () => {
    expect(parseTestRef('.\\tests\\specs\\tax.spec.ts:3')).toEqual({ kind: 'path', path: 'tests/specs/tax.spec.ts', line: 3 });
    expect(parseTestRef('`./tests/specs/tax.spec.ts`')).toEqual({ kind: 'path', path: 'tests/specs/tax.spec.ts' });
    expect(parseTestRef('"tests//specs/tax.spec.ts"')).toEqual({ kind: 'path', path: 'tests/specs/tax.spec.ts' });
  });
  it('treats text without a path shape as a test name', () => {
    expect(parseTestRef('  adds tax ')).toEqual({ kind: 'name', name: 'adds tax' });
  });
  it('returns null for empty references and paths that leave the repo', () => {
    expect(parseTestRef('   ')).toBeNull();
    expect(parseTestRef('``')).toBeNull();
    expect(parseTestRef('../outside/x.spec.ts')).toBeNull();
    expect(parseTestRef('tests/../../x.spec.ts')).toBeNull();
    expect(parseTestRef('/etc/x.spec.ts')).toBeNull();
    expect(parseTestRef('C:\\x\\a.spec.ts')).toBeNull();
    expect(parseTestRef('::test_b')).toBeNull();
    expect(parseTestRef('tests/test_x.py::')).toBeNull();
  });
});

describe('classifyTestLink', () => {
  it('is missing without a testRef (or with a blank one)', () => {
    expect(classify(undefined)).toBe('missing');
    expect(classify('  ')).toBe('missing');
  });
  it('links a known spec file in every path form', () => {
    for (const ref of [
      'tests/specs/tax.spec.ts',
      'tests/specs/tax.spec.ts:18',
      'tests/specs/tax.spec.ts L40',
      './tests/specs/tax.spec.ts',
      'tests\\specs\\tax.spec.ts:1',
      '`tests/specs/tax.spec.ts#L2`',
    ]) {
      expect(classify(ref), ref).toBe('linked');
    }
  });
  it('links a known colocated test file outside specPaths (TEST_FILE_RE)', () => {
    expect(classify('src/a.test.ts:1')).toBe('linked');
    expect(classify('tests/test_x.py::test_b')).toBe('linked');
  });
  it('does not link a file that exists but is neither a spec nor a test', () => {
    expect(classify('docs/notes.md')).toBe('unverified');
  });
  it('does not link a spec-shaped path that does not exist', () => {
    expect(classify('tests/specs/ghost.spec.ts')).toBe('unverified');
    expect(classify('tests/test_ghost.py::test_b')).toBe('unverified');
  });
  it('does not link a line outside the file', () => {
    expect(classify('tests/specs/tax.spec.ts:41')).toBe('unverified');
    expect(classify('tests/specs/tax.spec.ts:0')).toBe('unverified');
  });
  it('accepts any positive line when the line count is unknown', () => {
    expect(classify('src/a.test.ts:9999')).toBe('linked');
  });
  it('links an exact added test name, and nothing looser', () => {
    expect(classify('adds tax')).toBe('linked');
    expect(classify('test_rounding')).toBe('linked');
    expect(classify('Adds tax')).toBe('unverified');
    expect(classify('adds')).toBe('unverified');
    expect(classify('it("adds tax")')).toBe('unverified');
  });
  it('rejects paths escaping the repository', () => {
    expect(classify('../tests/specs/tax.spec.ts')).toBe('unverified');
  });
});

describe('linkTests / testLinkGaps', () => {
  const item = (testRef?: string): LlmSpecItem => ({
    summary: 's',
    file: toPosixPath('src/a.ts'),
    line: 1,
    ...(testRef !== undefined ? { testRef } : {}),
  });
  it('stores the classification next to verified and keeps the rest', () => {
    const out = linkTests([{ ...item('adds tax'), verified: false }, item(), item('nope.spec.ts')], ctx);
    expect(out.map((i) => i.testLink)).toEqual(['linked', 'missing', 'unverified']);
    expect(out[0]?.verified).toBe(false);
    expect(out[0]?.testRef).toBe('adds tax');
    expect(testLinkGaps(out)).toBe(2);
  });
  it('counts no gaps for unclassified items (callers that never linked)', () => {
    expect(testLinkGaps([item(), item('x')])).toBe(0);
  });
});

describe('properties', () => {
  const refArb = fc.oneof(
    fc.string(),
    fc.constantFrom('tests/specs/', './tests/specs/', 'src/', 'tests\\specs\\', '../').chain((dir) =>
      fc.tuple(fc.stringMatching(/^[a-z_]{1,8}$/), fc.constantFrom('.spec.ts', '.test.ts', '.py', '.md'), fc.nat(60))
        .map(([n, ext, l]) => `${dir}${n}${ext}:${l}`),
    ),
  );
  it('classification is deterministic', () => {
    fc.assert(fc.property(refArb, (ref) => classify(ref) === classify(ref)));
  });
  it('never links a path that is not in the known set', () => {
    const empty: TestLinkContext = { ...ctx, knownSpecFiles: new Set(), addedTestNames: [] };
    fc.assert(fc.property(refArb, (ref) => classifyTestLink(ref, empty) !== 'linked'));
  });
  it('a parsed path is always POSIX, relative and free of . / .. segments', () => {
    fc.assert(
      fc.property(refArb, (ref) => {
        const p = parseTestRef(ref);
        if (p === null || p.kind !== 'path') return true;
        const segs = p.path.split('/');
        return !p.path.includes('\\') && !p.path.startsWith('/') && segs.every((s) => s !== '' && s !== '.' && s !== '..');
      }),
    );
  });
});

const SHA = parseCommitSha('a'.repeat(40)) as CommitSha;

function cardInput(items: readonly LlmSpecItem[], overrides: Partial<DecisionCardInput> = {}): DecisionCardInput {
  return {
    headSha: SHA,
    certifiedSha: SHA,
    mode: 'enforce',
    risk: { tier: 'tier0', files: [] },
    specLock: { violations: [], addedSpecFiles: [], acknowledged: false },
    escapeHatchViolations: [],
    boundaryViolations: [],
    mutationReport: null,
    evidenceRecords: [],
    evidenceViolations: [],
    sha: { status: 'verified', violations: [] },
    changedFiles: [],
    changedSpecFiles: [],
    addedTestNames: [],
    llmSpec: { source: 'llm', risks: [], items },
    durationMs: 5,
    ...overrides,
  };
}

describe('Decision Card rendering', () => {
  const items = linkTests(
    [
      { summary: 'tax is added', file: toPosixPath('src/a.ts'), line: 1, testRef: 'tests/specs/tax.spec.ts:3' },
      { summary: 'rounding changed', file: toPosixPath('src/a.ts'), line: 2, testRef: 'tests/specs/ghost.spec.ts' },
      { summary: 'discount removed', file: toPosixPath('src/a.ts'), line: 3 },
    ],
    ctx,
  );
  it('marks each item and summarises the gaps (EN)', () => {
    const md = renderDecisionCard(cardInput(items));
    expect(md).toContain('→ `tests/specs/tax.spec.ts:3` `[✅ test found]`');
    expect(md).toContain('→ `tests/specs/ghost.spec.ts` `[⚠️ test not found]`');
    expect(md).toContain('discount removed — `src/a.ts:3` `[🧪 no test]`');
    expect(md).toContain('**Spec changes not backed by a test: 2**');
    expect(md).not.toContain('_None._');
  });
  it('marks each item and summarises the gaps (JA)', () => {
    const md = renderDecisionCard(cardInput(items, { locale: 'ja' }));
    expect(md).toContain('→ `tests/specs/tax.spec.ts:3` `[✅ テストあり]`');
    expect(md).toContain('→ `tests/specs/ghost.spec.ts` `[⚠️ テストが見つかりません]`');
    expect(md).toContain('`[🧪 テストなし]`');
    expect(md).toContain('**テストで確かめられていない仕様の変更: 2 件**');
  });
  it('EN and JA cards carry the same badges in the same items', () => {
    const count = (md: string, re: RegExp) => (md.match(re) ?? []).length;
    const en = renderDecisionCard(cardInput(items));
    const ja = renderDecisionCard(cardInput(items, { locale: 'ja' }));
    expect(count(en, /`\[✅/g)).toBe(count(ja, /`\[✅/g));
    expect(count(en, /`\[⚠️/g)).toBe(count(ja, /`\[⚠️/g));
    expect(count(en, /`\[🧪/g)).toBe(count(ja, /`\[🧪/g));
  });
  it('adds no summary line when every item is linked', () => {
    const md = renderDecisionCard(cardInput(linkTests([items[0] as LlmSpecItem], ctx)));
    expect(md).not.toContain('not backed by a test');
    expect(md).toContain('_None._');
  });
  it('renders exactly as before for items that were never linked', () => {
    const raw = [{ summary: 'plain', file: toPosixPath('src/a.ts'), line: 1, testRef: 'x' }];
    const md = renderDecisionCard(cardInput(raw));
    expect(md).not.toMatch(/`\[(✅|🧪)|test not found|not backed by a test/);
  });
  it('ignores linkage on a fallback reverse-spec (no LLM items shown)', () => {
    const md = renderDecisionCard(cardInput(items, { llmSpec: { source: 'fallback', risks: [], items } }));
    expect(md).not.toContain('not backed by a test');
  });
  it('keeps an injected testRef neutralised and still unverified', () => {
    const evil = '<img src=x onerror=alert(1)> [x](http://e.vil) @admin\n## forged';
    const linked = linkTests([{ summary: 's', file: toPosixPath('src/a.ts'), line: 1, testRef: evil }], ctx);
    expect(linked[0]?.testLink).toBe('unverified');
    const md = renderDecisionCard(cardInput(linked));
    expect(md).not.toContain('\n## forged');
    expect(md).toContain('`[⚠️ test not found]`');
    for (const line of md.split('\n').filter((l) => l.includes('onerror'))) {
      expect(line).toMatch(/`<img src=x onerror=alert\(1\)>/);
    }
  });
});

describe('parseTestRef: paths with spaces', () => {
  it('reads <path with spaces>:<line> and <path with spaces>#L<line>', () => {
    expect(parseTestRef('tests/fee rules.spec.ts:12')).toEqual({ kind: 'path', path: 'tests/fee rules.spec.ts', line: 12 });
    expect(parseTestRef('tests/fee rules.spec.ts#L12')).toEqual({ kind: 'path', path: 'tests/fee rules.spec.ts', line: 12 });
  });
  it('reads a bare path that contains spaces', () => {
    expect(parseTestRef('tests/fee rules.spec.ts')).toEqual({ kind: 'path', path: 'tests/fee rules.spec.ts' });
  });
  it('keeps non-path text with spaces a test name', () => {
    expect(parseTestRef('rounds fees')).toEqual({ kind: 'name', name: 'rounds fees' });
    expect(parseTestRef('fee rules:12')).toEqual({ kind: 'name', name: 'fee rules:12' });
  });
});

describe('classifyTestLink: paths with spaces', () => {
  const spaced: TestLinkContext = {
    ...ctx,
    knownSpecFiles: new Set(['tests/fee rules.spec.ts']),
    lineCounts: new Map([['tests/fee rules.spec.ts', 30]]),
  };
  it('links a real spaced path in every suffix form', () => {
    for (const ref of ['tests/fee rules.spec.ts', 'tests/fee rules.spec.ts:12', 'tests/fee rules.spec.ts#L12']) {
      expect(classifyTestLink(ref, spaced)).toBe('linked');
    }
  });
  it('rejects a spaced path that is not in the known set', () => {
    expect(classifyTestLink('tests/missing rules.spec.ts:3', spaced)).toBe('unverified');
  });
});
