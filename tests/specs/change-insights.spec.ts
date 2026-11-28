/**
 * Deterministic change insights for the Decision Card: functions declared on
 * added lines, added branches in source files no changed test covers, and
 * breaking-change candidates (removed exports, destructive SQL).
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseUnifiedDiff } from '../../src/domain/diff-parser.js';
import { MAX_REMOVED_LINES } from '../../src/domain/diff-file.js';
import { analyzeChanges, isTestFilePath } from '../../src/domain/change-insights.js';
import { insightsRow } from '../../src/domain/decision-card-insights.js';
import type { PosixPath } from '../../src/domain/types.js';

const isSpec = (p: PosixPath): boolean => p.startsWith('tests/');

interface Block {
  readonly path: string;
  readonly removed?: readonly string[];
  readonly added?: readonly string[];
  readonly status?: 'added' | 'deleted';
}

function diffOf(blocks: readonly Block[]): string {
  return blocks
    .map((b) => {
      const removed = b.removed ?? [];
      const added = b.added ?? [];
      const header =
        b.status === 'added'
          ? `new file mode 100644\n--- /dev/null\n+++ b/${b.path}`
          : b.status === 'deleted'
            ? `deleted file mode 100644\n--- a/${b.path}\n+++ /dev/null`
            : `--- a/${b.path}\n+++ b/${b.path}`;
      return [
        `diff --git a/${b.path} b/${b.path}`,
        header,
        `@@ -${removed.length > 0 ? 1 : 0},${removed.length} +${added.length > 0 ? 1 : 0},${added.length} @@`,
        ...removed.map((l) => `-${l}`),
        ...added.map((l) => `+${l}`),
      ].join('\n');
    })
    .join('\n');
}

const analyze = (blocks: readonly Block[]) => analyzeChanges(parseUnifiedDiff(diffOf(blocks)).files, isSpec);

describe('isTestFilePath', () => {
  it('recognises colocated and Python test files', () => {
    for (const p of ['src/a.test.ts', 'src/a.spec.tsx', 'pkg/test_a.py', 'pkg/a_test.py', 'pkg/conftest.py']) {
      expect(isTestFilePath(p as PosixPath)).toBe(true);
    }
    for (const p of ['src/a.ts', 'src/testing.ts', 'pkg/atest.py']) {
      expect(isTestFilePath(p as PosixPath)).toBe(false);
    }
  });
});

describe('analyzeChanges: changed functions', () => {
  it('lists functions, arrow consts, classes and methods declared on added lines', () => {
    const r = analyze([
      {
        path: 'src/domain/shipping.ts',
        added: [
          'export function shippingFee(total: number): number {',
          'export const isIsland = (code: string): boolean => code.startsWith("9");',
          'export class Quote {',
          '  async price(x: number): Promise<number> {',
          '  if (x > 0) {',
          'const LIMIT = 5000;',
        ],
      },
      { path: 'pkg/billing.py', added: ['def charge(amount):', 'class Invoice:', '    async def total(self):'] },
    ]);
    expect(r.changedFunctions.map((f) => `${f.file}:${f.line}:${f.text}`)).toEqual([
      'pkg/billing.py:1:charge',
      'pkg/billing.py:2:Invoice',
      'pkg/billing.py:3:total',
      'src/domain/shipping.ts:1:shippingFee',
      'src/domain/shipping.ts:2:isIsland',
      'src/domain/shipping.ts:3:Quote',
      'src/domain/shipping.ts:4:price',
    ]);
  });

  it('ignores test files, comments and strings', () => {
    const r = analyze([
      { path: 'tests/a.spec.ts', added: ['function helper() {'] },
      { path: 'src/a.ts', added: ['// function notReal() {', 'const s = "function fake() {";'] },
    ]);
    expect(r.changedFunctions).toEqual([]);
  });

  it('does not read a call whose argument opens a block as a method declaration', () => {
    const r = analyze([
      { path: 'src/app.ts', added: ['setTimeout(function () {', 'useEffect(function tick() {', 'run(() => {', '  render(props) {'] },
    ]);
    expect(r.changedFunctions.map((f) => f.text)).toEqual(['tick', 'render']);
  });
});

describe('analyzeChanges: untested branches', () => {
  it('reports added branches in a source file when no changed test covers it', () => {
    const r = analyze([
      { path: 'src/domain/shipping.ts', added: ['const a = 1;', 'if (isIsland(code)) {', '} else {', 'switch (k) {', '  case "x":'] },
    ]);
    expect(r.untestedBranches.map((b) => b.line)).toEqual([2, 3, 4, 5]);
    expect(r.untestedBranches[0]?.text).toBe('if (isIsland(code)) {');
  });

  it('is silent when a changed test file has the same stem', () => {
    const r = analyze([
      { path: 'src/domain/shipping.ts', added: ['if (x) {'] },
      { path: 'tests/specs/shipping.spec.ts', added: ['it("a", () => {});'] },
    ]);
    expect(r.untestedBranches).toEqual([]);
  });

  it('is silent when a changed test imports the module', () => {
    const r = analyze([
      { path: 'src/domain/shipping.ts', added: ['if (x) {'] },
      { path: 'tests/specs/fees.spec.ts', added: ["import { fee } from '../../src/domain/shipping.js';"] },
      { path: 'pkg/billing.py', added: ['    if amount < 0:'] },
      { path: 'tests/test_money.py', added: ['from pkg.billing import charge'] },
    ]);
    expect(r.untestedBranches).toEqual([]);
  });

  it('detects Python branches and ignores comments, strings and look-alikes', () => {
    const r = analyze([
      {
        path: 'pkg/billing.py',
        added: ['    if amount < 0:', '    elif amount == 0:', '    else:', '    # if commented:', '    s = "if x:"', '    verify = 1'],
      },
      { path: 'src/a.ts', added: ['const ifx = 1;', '// if (x) {', 'const s = "if (y)";', 'obj.if(1);'] },
    ]);
    expect(r.untestedBranches.map((b) => `${b.file}:${b.line}`)).toEqual(['pkg/billing.py:1', 'pkg/billing.py:2', 'pkg/billing.py:3']);
  });

  it('reads Python `case` / `match` as branches only when the line ends in a colon', () => {
    const r = analyze([
      { path: 'pkg/route.py', added: ['case = load()', 'match = re.match(p, s)', '    match cmd:', '        case "go":', '    case_id = 1'] },
    ]);
    expect(r.untestedBranches.map((b) => b.line)).toEqual([3, 4]);
  });

  it('does not count a deleted test file as covering the module', () => {
    const r = analyze([
      { path: 'src/domain/shipping.ts', added: ['if (x) {'] },
      { path: 'src/domain/shipping.test.ts', status: 'deleted', removed: ['it("a", () => {});'] },
    ]);
    expect(r.untestedBranches.map((b) => `${b.file}:${b.line}`)).toEqual(['src/domain/shipping.ts:1']);
  });

  it('never reports branches inside test files or unscanned files', () => {
    const r = analyze([
      { path: 'tests/a.spec.ts', added: ['if (x) {'] },
      { path: 'src/a.test.ts', added: ['if (x) {'] },
      { path: 'docs/a.md', added: ['if (x) {'] },
    ]);
    expect(r.untestedBranches).toEqual([]);
  });
});

describe('analyzeChanges: breaking-change candidates', () => {
  it('reports exports removed and not re-added in the same file', () => {
    const r = analyze([
      {
        path: 'src/domain/order.ts',
        removed: ['export function total(o: Order): number {', 'export const LIMIT = 3;', 'export { a, b as c };', 'export interface Kept {}'],
        added: ['export interface Kept { x: number }'],
      },
    ]);
    expect(r.breakingChanges.map((b) => b.text)).toEqual([
      'export `total` removed',
      'export `LIMIT` removed',
      'export `a` removed',
      'export `c` removed',
    ]);
    expect(r.breakingChanges[0]?.line).toBe(1);
  });

  it('does not report an export moved to another changed module', () => {
    const r = analyze([
      { path: 'src/a.ts', removed: ['export function fee(t: number) {', 'export const GONE = 1;'] },
      { path: 'src/b.ts', status: 'added', added: ['export function fee(t: number) {'] },
    ]);
    expect(r.breakingChanges.map((b) => b.text)).toEqual(['export `GONE` removed']);
  });

  it('is not fooled by an unrelated export of the same name in another existing file', () => {
    const r = analyze([
      { path: 'src/a.ts', removed: ['export function handler() {'] },
      { path: 'src/b.ts', added: ['export const handler = () => 1;'] },
    ]);
    expect(r.breakingChanges.map((b) => `${b.file}:${b.text}`)).toEqual(['src/a.ts:export `handler` removed']);
  });

  it('follows a multi-line export list across removed lines and from the hunk heading', () => {
    const diff = [
      'diff --git a/src/index.ts b/src/index.ts',
      '--- a/src/index.ts',
      '+++ b/src/index.ts',
      '@@ -3 +2,0 @@ export {',
      '-  foo,',
      '@@ -10,4 +8,0 @@',
      '-export {',
      '-  bar as baz,',
      '-  qux',
      '-} from "./q";',
      '@@ -20 +18,0 @@ export function notAList() {',
      '-  local,',
    ].join('\n');
    const r = analyzeChanges(parseUnifiedDiff(diff).files, isSpec);
    expect(r.breakingChanges.map((b) => `${b.line}:${b.text}`)).toEqual([
      '3:export `foo` removed',
      '11:export `baz` removed',
      '12:export `qux` removed',
    ]);
  });

  it('keeps a name re-listed in a multi-line export list of the same file', () => {
    const diff = [
      'diff --git a/src/index.ts b/src/index.ts',
      '--- a/src/index.ts',
      '+++ b/src/index.ts',
      '@@ -1 +1,4 @@',
      '-export { a, b };',
      '+export {',
      '+  a,',
      '+  b,',
      '+};',
    ].join('\n');
    expect(analyzeChanges(parseUnifiedDiff(diff).files, isSpec).breakingChanges).toEqual([]);
  });

  it('says the removed-export scan was partial when removed lines were truncated', () => {
    const n = MAX_REMOVED_LINES + 1;
    const r = analyze([{ path: 'src/gen.ts', status: 'deleted', removed: Array.from({ length: n }, (_, i) => `const c${i} = ${i};`) }]);
    expect(r.partialFiles).toEqual(['src/gen.ts']);
    expect(insightsRow(r)).toContain('removed-export scan partial in 1 file(s)');
    expect(analyze([{ path: 'src/a.ts', removed: ['x();'] }]).partialFiles).toBeUndefined();
  });

  it('reports public top-level Python definitions removed, not private or nested ones', () => {
    const r = analyze([
      { path: 'pkg/api.py', removed: ['def charge(x):', 'def _helper():', '    def inner():', 'class Client:'] },
    ]);
    expect(r.breakingChanges.map((b) => b.text)).toEqual(['def `charge` removed', 'class `Client` removed']);
  });

  it('locates a removed export of a renamed file at its old path (old-file line numbers)', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/b.ts',
      'similarity index 90%',
      'rename from src/a.ts',
      'rename to src/b.ts',
      '--- a/src/a.ts',
      '+++ b/src/b.ts',
      '@@ -40 +39,0 @@',
      '-export function foo() {}',
    ].join('\n');
    const r = analyzeChanges(parseUnifiedDiff(diff).files, isSpec);
    expect(r.breakingChanges.map((b) => `${b.file}:${b.line}:${b.text}`)).toEqual(['src/a.ts:40:export `foo` removed']);
  });

  it('reports every export of a deleted module', () => {
    const r = analyze([{ path: 'src/old.ts', status: 'deleted', removed: ['export function gone() {', '}'] }]);
    expect(r.breakingChanges.map((b) => `${b.file}:${b.text}`)).toEqual(['src/old.ts:export `gone` removed']);
  });

  it('reports destructive SQL on added migration lines, ignoring SQL comments', () => {
    const r = analyze([
      {
        path: 'db/migrations/002.sql',
        added: ['ALTER TABLE users DROP COLUMN email;', '-- DROP TABLE x;', 'DROP TABLE legacy;', 'CREATE TABLE t (id int);', 'ALTER TABLE a RENAME COLUMN b TO c;'],
      },
    ]);
    expect(r.breakingChanges.map((b) => b.line)).toEqual([1, 3, 5]);
    expect(r.breakingChanges[0]?.text).toContain('destructive SQL');
  });

  it('ignores removed exports in test files and comments', () => {
    const r = analyze([
      { path: 'tests/a.spec.ts', removed: ['export function helper() {'] },
      { path: 'src/a.ts', removed: ['// export function old() {'] },
    ]);
    expect(r.breakingChanges).toEqual([]);
  });
});

describe('analyzeChanges: invariants', () => {
  it('is deterministic and every location points into the diff', () => {
    const line = fc.constantFrom('if (x) {', 'export function f() {', 'const a = 1;', '} else {', 'def g():', 'x = "if (y)"');
    fc.assert(
      fc.property(fc.array(line, { maxLength: 12 }), fc.array(line, { maxLength: 12 }), (added, removed) => {
        const blocks: Block[] = [{ path: 'src/m.ts', added, removed }];
        const a = analyze(blocks);
        expect(analyze(blocks)).toEqual(a);
        for (const loc of [...a.changedFunctions, ...a.untestedBranches]) {
          expect(loc.line).toBeGreaterThanOrEqual(1);
          expect(loc.line).toBeLessThanOrEqual(added.length);
        }
        for (const loc of a.breakingChanges) expect(loc.line).toBeLessThanOrEqual(removed.length);
      }),
    );
  });
});

describe('parseUnifiedDiff: removed lines', () => {
  it('keeps removed lines with their old-file line numbers', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -3,2 +3,1 @@',
      '-export const a = 1;',
      '-export const b = 2;',
      '+export const a = 3;',
      '@@ -10 +9,0 @@',
      '-old();',
    ].join('\n');
    const f = parseUnifiedDiff(diff).files[0];
    expect(f?.removedLines).toEqual([
      { lineNumber: 3, content: 'export const a = 1;' },
      { lineNumber: 4, content: 'export const b = 2;' },
      { lineNumber: 10, content: 'old();' },
    ]);
    expect(f?.removedLineCount).toBe(3);
    expect(f?.removedLinesTruncated).toBeUndefined();
  });

  it('keeps at most MAX_REMOVED_LINES removed lines per file and says so', () => {
    const n = MAX_REMOVED_LINES + 10;
    const diff = [
      'diff --git a/gen.ts b/gen.ts',
      'deleted file mode 100644',
      '--- a/gen.ts',
      '+++ /dev/null',
      `@@ -1,${n} +0,0 @@`,
      ...Array.from({ length: n }, (_, i) => `-export const c${i} = ${i};`),
    ].join('\n');
    const f = parseUnifiedDiff(diff).files[0];
    expect(f?.removedLineCount).toBe(n);
    expect(f?.removedLines).toHaveLength(MAX_REMOVED_LINES);
    expect(f?.removedLinesTruncated).toBe(true);
  });

  it('drops NUL-bearing removed lines of an unscanned file without marking it binary', () => {
    const diff = ['diff --git a/a.bin b/a.bin', '--- a/a.bin', '+++ b/a.bin', '@@ -1 +1 @@', '-x\0y', '+text'].join('\n');
    const f = parseUnifiedDiff(diff).files[0];
    expect(f?.isBinary).toBe(false);
    expect(f?.removedLines).toEqual([]);
    expect(f?.addedLines).toHaveLength(1);
  });
});
