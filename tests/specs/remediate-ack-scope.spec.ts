/**
 * `remediate --allow-spec-change` only acknowledges an approved spec /
 * governance change (the same active set as `ci` with the
 * `spec-change-approved` label). It never widens what the loop may edit:
 * spec files and governance files stay frozen (AGENTS.md: Spec Lock holds
 * during remediation).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { LlmFixResult } from '../../src/adapters/llm-remediation.js';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { cmdLock } from '../../src/cli/commands/lock.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CONFIG = 'version: 1\nspecPaths: ["tests/**"]\n';
const SPEC = 'it("a", () => {});\n';
const HATCH = `export const f: an${'y'} = 1;\n`;

function put(dir: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
}

/** main: config + locked spec; branch `pr`: one escape hatch in src/f.ts. */
async function prRepo(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'specode-ack-scope-'));
  dirs.push(dir);
  const git = (args: readonly string[]): string => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  put(dir, { '.gitignore': '.specode/\n', 'specode.yaml': CONFIG, 'tests/a.spec.ts': SPEC });
  await cmdLock({ cwd: dir });
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  git(['checkout', '-q', '-b', 'pr']);
  put(dir, { 'src/f.ts': HATCH });
  git(['add', '-A']);
  git(['commit', '-qm', 'feat: f']);
  return dir;
}

describe('remediate --allow-spec-change never widens the edit allow-list', () => {
  for (const target of ['tests/a.spec.ts', 'specode.yaml', '.specode.lock.json']) {
    it(`a proposed edit to ${target} is refused even with the flag`, async () => {
      const dir = await prRepo();
      const before = readFileSync(join(dir, target), 'utf8');
      let calls = 0;
      const fixer = async (): Promise<LlmFixResult> => {
        calls += 1;
        return { status: 'ok', edits: [{ file: target, find: before.slice(0, 5), replace: 'XXXXX' }] };
      };
      const out = await cmdRemediate({ cwd: dir, base: 'main', 'allow-spec-change': true }, { generateFixesImpl: fixer });
      // A proposal was generated, and refused as an edit of a protected file (not skipped earlier).
      expect(out.result).toBeDefined();
      expect(calls).toBe(1);
      const refused = out.result?.violations.filter((v) => v.code === 'REMEDIATION_SCOPE_VIOLATION') ?? [];
      expect(refused.map((v) => v.file)).toEqual([target]);
      expect(out.result?.attempts.map((a) => a.outcome)).toEqual(['rejected']);
      expect(readFileSync(join(dir, target), 'utf8')).toBe(before);
      expect(out.result?.editsApplied ?? 0).toBe(0);
      expect(out.result?.status).not.toBe('clean');
      expect(readFileSync(join(dir, 'src/f.ts'), 'utf8')).toBe(HATCH);
    });
  }
});
