/**
 * Violation contract spec: every violation emitted by a real `check` run —
 * across all violation families in one pipeline — carries the full contract:
 * machine code, file path, line number, a concrete Why and a single-action
 * Fix, in both the JSON report and the text rendering.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { checkView } from '../../src/cli/views-core.js';
import { formatViolations } from '../../src/cli/formatter.js';
import type { Violation } from '../../src/domain/types.js';
import { rmDirRetry } from './rm-retry.js';

const CONFIG = [
  'version: 1',
  'mode: enforce',
  'specPaths: ["tests/**"]',
  'boundaries:',
  '  - name: ui-purity',
  '    from: ["src/ui/**"]',
  '    forbidImports: ["node:fs"]',
].join('\n');

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rmDirRetry(d);
});

/** A repo whose pending diff trips three violation families at once. */
async function repoWithViolations(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'specode-contract-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'tests'), { recursive: true });
  mkdirSync(join(dir, 'src', 'ui'), { recursive: true });
  writeFileSync(join(dir, 'specode.yaml'), CONFIG);
  writeFileSync(join(dir, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
  writeFileSync(join(dir, 'src', 'ui', 'bad.ts'), 'export const ok = 1;\n');
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  const lock = await cmdLock({ cwd: dir });
  expect(lock.error).toBeUndefined();
  // Now the dirty diff: an escape hatch, a forbidden import and a spec edit.
  writeFileSync(join(dir, 'src', 'ui', 'bad.ts'), "import { readFileSync } from 'node:fs';\nexport const v: any = readFileSync;\n");
  writeFileSync(join(dir, 'tests', 'a.spec.ts'), 'it("a", () => {});\nit("b", () => {});\n');
  return dir;
}

/**
 * Process-level violations describe a run state, not a place in the tree,
 * so they legitimately carry no file; every other violation must name a
 * file, and a file always comes with its line (file-level findings anchor
 * at line 1).
 */
const NON_LOCATIONAL: ReadonlySet<string> = new Set(['SHA_MISMATCH', 'REMEDIATION_STUCK', 'CONFIG_ERROR', 'GIT_ERROR']);

const assertContract = (v: Violation): void => {
  expect(v.code, `violation has a machine code: ${JSON.stringify(v)}`).toMatch(/^[A-Z][A-Z0-9_]+$/);
  expect(v.why, `${v.code} explains why`).toBeTruthy();
  expect(v.fix, `${v.code} gives a fix`).toBeTruthy();
  if (v.file === undefined) {
    expect(NON_LOCATIONAL.has(v.code), `${v.code} without a file must be process-level`).toBe(true);
    return;
  }
  expect(v.line, `${v.code} on ${v.file} names a line`).toBeGreaterThanOrEqual(1);
};

describe('the violation contract across families', () => {
  it('every emitted violation carries code + file:line + Why + Fix', async () => {
    const dir = await repoWithViolations();
    const out = await cmdCheck({ cwd: dir });
    expect(out.error).toBeUndefined();
    const result = out.result;
    expect(result).toBeDefined();
    const violations = result?.pipeline.violations ?? [];
    const codes = new Set(violations.map((v) => v.code));
    expect(codes.has('ESCAPE_HATCH')).toBe(true);
    expect(codes.has('BOUNDARY_VIOLATION')).toBe(true);
    expect(codes.has('SPEC_LOCK_VIOLATION')).toBe(true);
    for (const v of violations) assertContract(v);
  });

  it('the JSON report preserves the contract field for every violation', async () => {
    const dir = await repoWithViolations();
    const out = await cmdCheck({ cwd: dir });
    const result = out.result;
    expect(result).toBeDefined();
    const doc = JSON.parse(checkView.json(result ?? { pipeline: await Promise.reject(new Error('missing')), exitCode: 1 })) as {
      violations: { code?: string; file?: string; line?: number; why?: string; fix?: string }[];
    };
    expect(doc.violations.length).toBeGreaterThanOrEqual(3);
    for (const v of doc.violations) {
      expect(v.code).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(v.why).toBeTruthy();
      expect(v.fix).toBeTruthy();
      if (v.file !== undefined) {
        expect(v.line).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('the text rendering labels Detected/Why/Fix and the file:line for every violation', async () => {
    const dir = await repoWithViolations();
    const out = await cmdCheck({ cwd: dir });
    const result = out.result;
    const violations = result?.pipeline.violations ?? [];
    const text = formatViolations(violations, false, 'en');
    for (const v of violations) {
      expect(text).toContain(v.code);
      if (v.file !== undefined) expect(text).toContain(`${v.file}:${v.line}`);
      expect(text).toContain('Why');
      expect(text).toContain('Fix');
    }
  });
});
