/**
 * `specode audit` reviews the diff, not just its violations: the LLM pass
 * sees the changed files (violation-cited first), runs even on a clean
 * check, and a finding only counts when it cites a file inside the diff —
 * the "interrogate keeps only what a run proves" rule, made deterministic.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeAuditFindings } from '../../src/domain/audit.js';
import type { AuditFinding } from '../../src/domain/audit.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import type { AuditReviewRequest, LlmAuditResult } from '../../src/adapters/llm-remediation.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';

const OTHER = 'b'.repeat(40) as CommitSha;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const finding = (file: string, message: string, line = 1): AuditFinding => ({
  file,
  line,
  severity: 'warn',
  message,
  suggestion: '',
});

// ---------- domain: diff grounding in mergeAuditFindings ----------

describe('mergeAuditFindings diff grounding', () => {
  const det = [finding('src/a.ts', 'det')];
  const llm = [finding('src/b.ts', 'in-diff'), finding('.specode/evidence.json', 'context-file')];
  const provided = new Map([
    ['src/b.ts', 10],
    ['.specode/evidence.json', 5],
  ]);

  it('drops LLM findings citing a file outside the diff and counts them', () => {
    const m = mergeAuditFindings(det, llm, provided, new Set(['src/b.ts']));
    expect(m.findings.map((f) => f.message)).toEqual(['det', 'in-diff']);
    expect(m.droppedLlm).toBe(1);
  });

  it('without a diff set, behaviour is unchanged (sent-file grounding only)', () => {
    const m = mergeAuditFindings(det, llm, provided);
    expect(m.findings).toHaveLength(3);
    expect(m.droppedLlm).toBe(0);
  });

  it('deterministic findings are never dropped by the diff filter', () => {
    const m = mergeAuditFindings(det, [finding('docs/x.md', 'in-diff')], new Map([['docs/x.md', 9]]), new Set(['docs/x.md']));
    expect(m.findings[0]!.message).toBe('det');
    expect(m.findings.map((f) => f.message)).toEqual(['det', 'in-diff']);
  });

  it('PBT: deterministic findings always form the result prefix', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('src/a.ts', 'src/b.ts', 'src/c.ts'), { minLength: 1, maxLength: 5 }),
        fc.array(fc.constantFrom('src/a.ts', 'src/b.ts', 'src/c.ts', 'other.ts'), { maxLength: 5 }),
        (detFiles, llmFiles) => {
          const detFindings = detFiles.map((f, i) => finding(f, `d${i}`));
          const llmFindings = llmFiles.map((f, i) => finding(f, `l${i}`));
          const prov = new Map(llmFiles.map((f) => [f, 100]));
          const m = mergeAuditFindings(detFindings, llmFindings, prov, new Set(['src/a.ts', 'src/b.ts', 'src/c.ts']));
          return m.findings.slice(0, detFindings.length).every((f, i) => f === detFindings[i]);
        },
      ),
    );
  });
});

// ---------- command: the diff is what gets reviewed ----------

function repo(files: Record<string, string>, yaml: string): { dir: string; head: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'specode-audg-')));
  dirs.push(dir);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(dir, 'specode.yaml'), yaml);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { dir, head: git(['rev-parse', 'HEAD']) };
}

const YAML = 'version: 1\nspecPaths: ["tests/**"]\n';
const ENV: Record<string, string | undefined> = {};

describe('cmdAudit reviews the diff', () => {
  it('runs the LLM pass on a clean diff — no violations needed', async () => {
    const { dir } = repo({ 'docs/x.md': '# doc\n' }, YAML);
    writeFileSync(join(dir, 'docs', 'x.md'), '# doc\n\nmore\n');
    let req: AuditReviewRequest | undefined;
    await cmdAudit({ cwd: dir }, {
      env: ENV,
      auditImpl: async (r): Promise<LlmAuditResult> => {
        req = r;
        return { status: 'ok', findings: [] };
      },
    });
    expect(req).toBeDefined();
    expect(req!.files.map((f) => f.path)).toEqual(['docs/x.md']);
  });

  it('violation-cited files come first, then the rest of the diff', async () => {
    const { dir } = repo({ 'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 1;\n' }, YAML);
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = v as any;\n');
    writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 2;\n');
    let req: AuditReviewRequest | undefined;
    await cmdAudit({ cwd: dir }, {
      env: ENV,
      auditImpl: async (r): Promise<LlmAuditResult> => {
        req = r;
        return { status: 'ok', findings: [] };
      },
    });
    expect(req!.files[0]!.path).toBe('src/a.ts');
    expect(req!.files.map((f) => f.path)).toContain('src/b.ts');
  });

  it('findings citing a sent file outside the diff are dropped and counted', async () => {
    const yaml = 'version: 1\nspecPaths: ["tests/**"]\nevidence:\n  required: ["tests"]\n';
    const { dir, head } = repo({ 'src/a.ts': 'export const a = 1;\n' }, yaml);
    // A committed, unchanged evidence file carrying a stale record: it is
    // violation-cited (EVIDENCE_STALE) and sent, but not part of the diff.
    mkdirSync(join(dir, '.specode'), { recursive: true });
    writeFileSync(
      join(dir, '.specode', 'evidence.json'),
      JSON.stringify({ version: 1, records: [{ version: 1, kind: 'tests', sha: OTHER, recordedAt: '2026-01-01T00:00:00Z', command: ['npm', 'test'], exitCode: 0, durationMs: 1 }] }),
    );
    execFileSync('git', ['add', '-A'], { cwd: dir, shell: false });
    execFileSync('git', ['commit', '-qm', 'evidence'], { cwd: dir, shell: false });
    void head;
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = v as any;\n');

    const { result } = await cmdAudit({ cwd: dir }, {
      env: ENV,
      auditImpl: async (r): Promise<LlmAuditResult> => {
        // The state file must actually have been sent for this to be a
        // meaningful drop (not just "not provided").
        expect(r.files.map((f) => f.path)).toContain('.specode/evidence.json');
        return {
          status: 'ok',
          findings: [
            finding('src/a.ts', 'on the patch'),
            finding('.specode/evidence.json', 'on the state file'),
          ],
        };
      },
    });
    const msgs = result!.findings.map((f) => f.message);
    expect(msgs).toContain('on the patch');
    expect(msgs).not.toContain('on the state file');
    expect(result!.droppedLlm).toBe(1);
  });

  it('no diff and no violations: the LLM is not called', async () => {
    const { dir } = repo({ 'src/a.ts': 'export const a = 1;\n' }, YAML);
    let called = false;
    const { result } = await cmdAudit({ cwd: dir }, {
      env: ENV,
      auditImpl: async (): Promise<LlmAuditResult> => {
        called = true;
        return { status: 'ok', findings: [] };
      },
    });
    expect(called).toBe(false);
    expect(result!.source).toBe('deterministic');
  });
});
