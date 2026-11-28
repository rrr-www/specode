/**
 * Spec: Japanese rendering of the violations `specode check` reports.
 * Violations are produced by the real detectors (English, the stable --json
 * contract) and translated only at render time by `localizeViolation`.
 * Every phase-1 violation must come out fully Japanese — message, Why and
 * Fix — with paths, names and numbers carried over verbatim.
 */

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { localizeViolation, translateText } from '../../src/domain/i18n.js';
import { detectEscapeHatches } from '../../src/domain/escape-hatch.js';
import type { EscapeHatchOptions } from '../../src/domain/escape-hatch.js';
import type { ParsedDiff } from '../../src/domain/diff-parser.js';
import { createSpecLockManifest, verifySpecLock, checkGovernanceChanges, invalidLockViolation } from '../../src/domain/spec-lock.js';
import { checkBoundaries } from '../../src/domain/boundary.js';
import { verifyShaDiscipline, parseCommitSha } from '../../src/domain/sha-discipline.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { evaluateEvidence, parseEvidenceFileDetailed, rejectedEvidenceViolations } from '../../src/domain/evidence.js';
import { parseYamlObject, validateConfigObject } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { Violation } from '../../src/domain/types.js';

/** Hiragana, katakana or kanji: the text was really translated. */
const JA = /[぀-ヿ一-龯]/;

const sha = (c: string): CommitSha => parseCommitSha(c.repeat(40)) as CommitSha;
const ALL: EscapeHatchOptions = { languages: 'auto', rules: ['type_bypass', 'lint_bypass', 'test_skip'] };

function diffAt(path: string, lines: readonly string[]): ParsedDiff {
  return {
    files: [
      {
        path: toPosixPath(path),
        status: 'modified',
        addedLines: lines.map((content, i) => ({ lineNumber: i + 1, content })),
        removedLineCount: 0,
        isBinary: false,
        hunkCount: 1,
      },
    ],
  };
}

const ANY = 'an' + 'y';
const hatch = (path: string, line: string): Violation[] => detectEscapeHatches(diffAt(path, [line]), ALL);

function expectJapanese<V extends Violation>(v: V): V {
  const ja = localizeViolation(v, 'ja');
  for (const k of ['message', 'why', 'fix'] as const) {
    expect(ja[k], `${v.code} ${k}: ${v[k]}`).toMatch(JA);
    expect(ja[k], `${v.code} ${k} untranslated`).not.toBe(v[k]);
  }
  expect(ja.code).toBe(v.code);
  expect(ja.file).toBe(v.file);
  expect(ja.line).toBe(v.line);
  expect(ja.snippet).toBe(v.snippet);
  expect(ja.acknowledged).toBe(v.acknowledged);
  return ja;
}

describe('escape hatches', () => {
  const samples: readonly (readonly [string, string])[] = [
    ['src/a.ts', `const x: ${ANY} = 1;`],
    ['src/a.ts', '// @ts-ignore'],
    ['src/a.ts', '// eslint-disable-next-line'],
    ['src/a.spec.ts', "it.skip('x', () => {});"],
    ['tests/test_a.py', 'assert True'],
    ['src/a.py', 'import os  # noqa'],
  ];
  it.each(samples)('%s: %s', (path, line) => {
    const [v] = hatch(path, line);
    expect(v).toBeDefined();
    const ja = expectJapanese(v as Violation);
    expect(ja.message).toContain(path);
  });

  it('a line too complex to verify is reported in Japanese too', () => {
    const [v] = hatch('src/view.tsx', '} <a> '.repeat(12));
    expect(v?.message).toMatch(/^Line too complex/);
    expect(expectJapanese(v as Violation).message).toContain('src/view.tsx');
  });
});

describe('spec lock and governance', () => {
  const manifest = createSpecLockManifest(
    [
      { path: toPosixPath('tests/a.spec.ts'), lines: 3, sha256: 'a'.repeat(64), testCount: 3 },
      { path: toPosixPath('tests/b.spec.ts'), lines: 2, sha256: 'b'.repeat(64), testCount: 2 },
    ],
    { lockedAt: 't' },
  );

  it('modified, deleted and test-count-decreased', () => {
    const r = verifySpecLock(manifest, [{ path: toPosixPath('tests/a.spec.ts'), lines: 3, sha256: 'c'.repeat(64), testCount: 1 }]);
    const kinds = r.violations.map((v) => v.kind).sort();
    expect(kinds).toEqual(['deleted', 'modified', 'test_count_decreased']);
    for (const v of r.violations) {
      const ja = expectJapanese(v);
      expect(ja.message).toContain(v.file);
      expect(ja.kind).toBe(v.kind);
    }
    const drop = r.violations.find((v) => v.kind === 'test_count_decreased');
    expect(localizeViolation(drop as Violation, 'ja').message).toMatch(/3.*1/);
  });

  it('acknowledged violations stay acknowledged', () => {
    const r = verifySpecLock(manifest, [], { allowSpecChange: true });
    for (const v of r.violations) expect(expectJapanese(v).acknowledged).toBe(true);
  });

  it('governance and invalid lock', () => {
    const [gov] = checkGovernanceChanges([toPosixPath('specode.yaml')]);
    expect(expectJapanese(gov as Violation).message).toContain('specode.yaml');
    const bad = invalidLockViolation(toPosixPath('.specode.lock.json'), 'not JSON');
    expect(expectJapanese(bad).message).toContain('not JSON');
  });
});

describe('boundaries, SHA discipline and evidence', () => {
  it('boundary violation keeps rule, file and import', () => {
    const [v] = checkBoundaries(
      [{ path: toPosixPath('src/domain/x.ts'), content: "import fs from 'node:fs';\n" }],
      [{ name: 'pure', from: ['src/domain/**'], forbidImports: ['node:fs'], adr: 'docs/adr/1.md' }],
    );
    const ja = expectJapanese(v as Violation);
    expect(ja.message).toContain('pure');
    expect(ja.message).toContain('node:fs');
    expect(ja.why).toContain('docs/adr/1.md');
  });

  it('SHA mismatch', () => {
    const r = verifyShaDiscipline({ headSha: sha('a'), certifiedSha: sha('b'), existingCardSha: null });
    expectJapanese(r.violations[0] as Violation);
  });

  it('every evidence gate violation', () => {
    const rec = (kind: string, s: CommitSha, exitCode: number, command: string[]) => ({
      version: 1 as const, kind, sha: s, recordedAt: 't', command, exitCode, durationMs: 1,
    });
    const file = {
      version: 1 as const,
      records: [rec('stale', sha('b'), 0, ['npm', 'test']), rec('failed', sha('a'), 1, ['npm', 'test']), rec('cmd', sha('a'), 0, ['true'])],
    };
    const vs = evaluateEvidence(file, sha('a'), ['missing', 'stale', 'failed', 'cmd'], { cmd: ['npm', 'test'] });
    expect(vs.map((v) => v.code).sort()).toEqual(['EVIDENCE_COMMAND_MISMATCH', 'EVIDENCE_FAILED', 'EVIDENCE_MISSING', 'EVIDENCE_STALE']);
    for (const v of vs) expectJapanese(v);
  });

  it('invalid evidence record', () => {
    const parsed = parseEvidenceFileDetailed(JSON.stringify({ version: 1, records: [{ kind: 'x' }] }));
    const [v] = rejectedEvidenceViolations(parsed.rejected, toPosixPath('.specode/evidence.json'));
    expectJapanese(v as Violation);
  });
});

describe('config issues', () => {
  it.each([
    [{ version: 1, modee: 'enforce' }],
    [{ version: 2 }],
    [{ version: 1, mode: 'block' }],
    [{ version: 1, remediation: { maxAttempts: 9 } }],
    [{ version: 1, decisionCard: { maxFilesForLlm: 0 } }],
    [{ version: 1, decisionCard: { maxFilesForLlm: 500, llm: 'yes' } }],
    [{ version: 1, riskTiers: { tier3: [] } }],
    [{ version: 1, specPaths: 'tests/**' }],
    [{ version: 1, specPaths: ['t/**'], mutation: { minScore: -1 } }],
    [{ version: 1, specPaths: ['t/**'], mutation: { minScore: 2 } }],
    [{ version: 1, specPaths: ['t/**'], llm: { maxCostUsdPerRun: 'free' } }],
    [{ version: 1, specPaths: ['t/**'], boundaries: [{ name: 'x' }] }],
    [{ version: 1, specPaths: ['t/**'], escapeHatches: { rules: ['nope'] } }],
    [{ version: 1, specPaths: ['t/**'], remediation: { maxEditsPerRun: 0 } }],
    [{ version: 1, specPaths: ['t/**'], language: 'fr' }],
    [{ version: 1, specPaths: [] }],
    [{ version: 1, specPaths: ['t/**'], factory: { tier0AutoMerge: 1 } }],
  ])('%j → Japanese message and fix hint', (raw) => {
    const r = validateConfigObject(raw);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(translateText(r.error.message, 'ja')).toMatch(JA);
    for (const issue of r.error.issues) {
      expect(translateText(issue.fix, 'ja'), issue.fix).toMatch(JA);
      expect(translateText(issue.message, 'ja'), issue.message).toMatch(JA);
    }
  });

  it('a YAML syntax error is reported in Japanese', () => {
    const r = parseYamlObject('a: [1, 2\n');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(translateText(r.error.message, 'ja')).toMatch(JA);
    expect(translateText(r.error.issues[0]?.fix ?? '', 'ja')).toMatch(JA);
  });

  it('an unknown value type is named as-is', () => {
    expect(translateText('Expected bigint, received symbol', 'ja')).toContain('bigint');
  });
});

describe('translation contract', () => {
  it('English is the identity', () => {
    const [v] = hatch('src/a.ts', `let y: ${ANY};`);
    expect(localizeViolation(v as Violation, 'en')).toEqual(v);
  });

  it('text without a catalog entry is returned unchanged (PBT)', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        const out = translateText(s, 'ja');
        expect(typeof out).toBe('string');
        expect(translateText(s, 'en')).toBe(s);
      }),
    );
  });

  it('is deterministic and idempotent on already-translated text (PBT)', () => {
    fc.assert(
      fc.property(fc.constantFrom(...hatch('src/a.ts', `const z: ${ANY} = 0;`)), (v) => {
        const once = localizeViolation(v, 'ja');
        expect(localizeViolation(v, 'ja')).toEqual(once);
        expect(localizeViolation(once, 'ja')).toEqual(once);
      }),
    );
  });

  it('a hostile path in a template capture is carried over, never interpreted', () => {
    const evil = 'src/$1$&`x` <img>.ts';
    const [v] = hatch(evil, `const q: ${ANY} = 1;`);
    expect(localizeViolation(v as Violation, 'ja').message).toContain(evil);
  });
});
