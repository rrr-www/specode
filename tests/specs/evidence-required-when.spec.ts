/**
 * `evidence.requiredWhen` — conditional evidence requirements, the
 * process-as-spec version of "a fix needs a repro": a rule
 * `{ files: [...globs], kinds: [...] }` makes extra evidence kinds required
 * only when the diff touches one of its globs. Flat `required` semantics are
 * unchanged, rules are additive-only config, and a `specode evidence` listing
 * without a diff keeps judging flat `required` only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evaluateEvidence,
  evaluateEvidenceGate,
  parseEvidenceFileDetailed,
  requiredWhenKinds,
} from '../../src/domain/evidence.js';
import type { EvidenceFile, EvidenceRecord } from '../../src/domain/evidence.js';
import { parseConfig } from '../../src/domain/config.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';

const SHA = 'a'.repeat(40) as CommitSha;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function rec(overrides: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    version: 1,
    kind: 'tests',
    sha: SHA,
    recordedAt: '2026-01-01T00:00:00Z',
    command: ['npm', 'test'],
    exitCode: 0,
    durationMs: 100,
    ...overrides,
  };
}

function fileWith(records: readonly EvidenceRecord[]): EvidenceFile {
  return { version: 1, records: [...records] };
}

/** Committed repo with `specode.yaml` = `yaml`; returns its dir and HEAD. */
function repo(yaml: string): { dir: string; head: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'specode-evrw-')));
  dirs.push(dir);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(dir, 'specode.yaml'), yaml);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { dir, head: git(['rev-parse', 'HEAD']) };
}

// ---------- config schema ----------

describe('config schema: evidence.requiredWhen', () => {
  const base = 'version: 1\nspecPaths: ["tests/**"]\n';

  it('parses rules and defaults to an empty list (v0.1 minimal config unaffected)', () => {
    const cfg = parseConfig(`${base}evidence:\n  requiredWhen:\n    - files: ["src/**"]\n      kinds: ["repro"]\n`);
    expect(cfg.ok).toBe(true);
    if (!cfg.ok) return;
    expect(cfg.value.evidence.requiredWhen).toEqual([{ files: ['src/**'], kinds: ['repro'] }]);

    const minimal = parseConfig(base);
    expect(minimal.ok).toBe(true);
    if (minimal.ok) expect(minimal.value.evidence.requiredWhen).toEqual([]);
  });

  it('rejects empty files/kinds lists, unknown keys, and oversized sections', () => {
    for (const section of [
      '  requiredWhen:\n    - files: []\n      kinds: ["repro"]\n',
      '  requiredWhen:\n    - files: ["src/**"]\n      kinds: []\n',
      '  requiredWhen:\n    - files: ["src/**"]\n      kinds: ["repro"]\n      bonus: 1\n',
      '  requiredWhen: "not-a-list"\n',
    ]) {
      const res = parseConfig(`${base}evidence:\n${section}`);
      expect(res.ok, section).toBe(false);
    }
    const tooMany = `  requiredWhen:\n${'    - files: ["a/**"]\n      kinds: ["k"]\n'.repeat(33)}`;
    expect(parseConfig(`${base}evidence:\n${tooMany}`).ok).toBe(false);
  });
});

// ---------- requiredWhenKinds ----------

describe('requiredWhenKinds', () => {
  const rules = [
    { files: ['src/**'], kinds: ['repro', 'tests'] },
    { files: ['docs/**', 'src/api/**'], kinds: ['docs-proof'] },
    { files: ['src/**'], kinds: ['tests'] },
  ] as const;

  it('adds the kinds of matching rules only, in config order, deduped', () => {
    expect([...requiredWhenKinds(['src/a.ts'], rules).keys()]).toEqual(['repro', 'tests']);
    expect([...requiredWhenKinds(['docs/x.md'], rules).keys()]).toEqual(['docs-proof']);
    expect(requiredWhenKinds(['other/f.ts'], rules).size).toBe(0);
    expect(requiredWhenKinds([], rules).size).toBe(0);
  });

  it('records the first glob that matched each kind', () => {
    expect(requiredWhenKinds(['src/api/x.ts'], rules).get('docs-proof')).toBe('src/api/**');
    expect(requiredWhenKinds(['src/a.ts'], rules).get('repro')).toBe('src/**');
  });

  it('PBT: the order of changed paths never changes the outcome', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('src/a.ts', 'src/api/x.ts', 'docs/x.md', 'other/z.ts'), { maxLength: 8 }),
        (paths) => {
          const a = [...requiredWhenKinds(paths, rules).entries()].flat().join('|');
          const b = [...requiredWhenKinds([...paths].reverse(), rules).entries()].flat().join('|');
          return a === b;
        },
      ),
    );
  });
});

// ---------- evaluateEvidence origins ----------

describe('evaluateEvidence with requiredWhen origins', () => {
  it('names the matched glob when a conditional kind is missing', () => {
    const origins = new Map([['repro', 'src/**']]);
    const v = evaluateEvidence(null, SHA, ['repro'], {}, undefined, origins);
    expect(v[0]!.code).toBe('EVIDENCE_MISSING');
    expect(v[0]!.message).toContain('requiredWhen');
    expect(v[0]!.message).toContain('src/**');
    expect(v[0]!.fix).toContain('specode evidence');
  });

  it('an unconditional kind keeps the original message', () => {
    const v = evaluateEvidence(null, SHA, ['tests'], {}, undefined, new Map());
    expect(v[0]!.message).toBe("Required evidence kind 'tests' has no record");
  });
});

// ---------- evaluateEvidenceGate ----------

describe('evaluateEvidenceGate with requiredWhen', () => {
  const gate = { required: [] as string[], requiredWhen: [{ files: ['src/**'], kinds: ['repro'] }] };

  it('a changed file matching the glob makes the kind required', () => {
    const v = evaluateEvidenceGate(null, SHA, gate, ['src/a.ts']);
    expect(v.map((x) => x.code)).toEqual(['EVIDENCE_MISSING']);
    expect(v[0]!.message).toContain('src/**');
    expect(v[0]!.file).toBe('.specode/evidence.json');
  });

  it('no matching file means the kind is not required at all', () => {
    expect(evaluateEvidenceGate(null, SHA, gate, ['docs/x.md'])).toEqual([]);
    expect(evaluateEvidenceGate(null, SHA, gate, [])).toEqual([]);
  });

  it('a fresh passing record of the conditional kind satisfies the gate', () => {
    const parsed = parseEvidenceFileDetailed(JSON.stringify(fileWith([rec({ kind: 'repro' })])));
    expect(evaluateEvidenceGate(parsed, SHA, gate, ['src/a.ts'])).toEqual([]);
  });

  it('flat required and conditional kinds compose', () => {
    const both = { required: ['tests'], requiredWhen: [{ files: ['src/**'], kinds: ['repro'] }] };
    const v = evaluateEvidenceGate(null, SHA, both, ['src/a.ts']);
    expect(v.map((x) => x.code)).toEqual(['EVIDENCE_MISSING', 'EVIDENCE_MISSING']);
    expect(evaluateEvidenceGate(null, SHA, both, ['docs/x.md']).map((x) => x.code)).toEqual(['EVIDENCE_MISSING']);
  });

  it('a kind required both flat and conditionally reports once', () => {
    const both = { required: ['tests'], requiredWhen: [{ files: ['src/**'], kinds: ['tests'] }] };
    const v = evaluateEvidenceGate(null, SHA, both, ['src/a.ts']);
    expect(v.map((x) => x.code)).toEqual(['EVIDENCE_MISSING']);
    expect(v[0]!.message).toBe("Required evidence kind 'tests' has no record");
  });
});

// ---------- check applies it to the diff ----------

describe('check applies requiredWhen to the diff', () => {
  const YAML =
    'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\nevidence:\n  requiredWhen:\n    - files: ["src/**"]\n      kinds: ["repro"]\n';

  it('a change inside the glob fails with EVIDENCE_MISSING naming the glob', async () => {
    const { dir } = repo(YAML);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    const res = await cmdCheck({ cwd: dir });
    const ev = res.result!.pipeline.violations.filter((v) => v.code === 'EVIDENCE_MISSING');
    expect(ev).toHaveLength(1);
    expect(ev[0]!.message).toContain('src/**');
    expect(res.result!.exitCode).toBe(1);
  });

  it('a change outside every glob passes the evidence gate', async () => {
    const { dir } = repo(YAML);
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'x.md'), '# doc\n');
    const res = await cmdCheck({ cwd: dir });
    expect(res.result!.pipeline.violations.filter((v) => v.code.startsWith('EVIDENCE'))).toEqual([]);
  });
});
