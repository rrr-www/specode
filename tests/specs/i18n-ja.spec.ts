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
import { detectSlop } from '../../src/domain/slop.js';
import type { SlopOptions } from '../../src/domain/slop.js';
import type { ParsedDiff } from '../../src/domain/diff-parser.js';
import { createSpecLockManifest, verifySpecLock, checkGovernanceChanges, invalidLockViolation } from '../../src/domain/spec-lock.js';
import { checkBoundaries } from '../../src/domain/boundary.js';
import { verifyShaDiscipline, parseCommitSha } from '../../src/domain/sha-discipline.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { evaluateEvidence, parseEvidenceFileDetailed, rejectedEvidenceViolations } from '../../src/domain/evidence.js';
import { collectEntropy } from '../../src/domain/gc.js';
import { parseConfig, parseYamlObject, validateConfigObject } from '../../src/domain/config.js';
import { CONFIG_TOP_KEYS } from '../../src/domain/config-schema.js';
import { checkDocLinks } from '../../src/domain/doc-link.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { PosixPath, Violation } from '../../src/domain/types.js';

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

describe('slop violations', () => {
  const SLOP: SlopOptions = {
    languages: 'auto',
    rules: ['debug_leftover', 'commented_out_code', 'swallowed_error', 'duplicate_added_block'],
  };
  const slop = (path: string, lines: readonly string[]) => detectSlop(diffAt(path, lines), SLOP);

  it('debug leftover, commented-out code and swallowed errors translate fully', () => {
    const cases = [
      ...slop('src/a.ts', ['debugger;']),
      ...slop('src/a.ts', ['// const x = compute(y);']),
      ...slop('src/a.ts', ['} catch {}']),
      ...slop('pkg/a.py', ['except E: pass']),
    ];
    expect(cases.length).toBe(4);
    for (const v of cases) {
      expect(v.code).toBe('SLOP');
      const ja = expectJapanese(v);
      expect(ja.message).toContain(v.file);
    }
  });

  it('a duplicated added block translates with counts carried over', () => {
    const block = [
      '  const names = items.map((it) => it.name);',
      '  const tags = names.map((n) => n + "-a");',
      '  const flat = tags.join(",");',
      '  const count = flat.length;',
      '  const half = count / 2;',
      '  return { flat, count, half };',
    ];
    const [v] = slop('src/a.ts', [...block, '  const x = 1;', ...block]);
    expect(v?.code).toBe('SLOP');
    const ja = expectJapanese(v as Violation);
    expect(ja.message).toMatch(/2/);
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

  it('a requiredWhen-origin missing evidence names the matched glob', () => {
    const [v] = evaluateEvidence(null, sha('a'), ['smoke'], {}, undefined, new Map([['smoke', 'src/auth/**']]));
    const ja = expectJapanese(v as Violation);
    expect(ja.message).toContain('src/auth/**');
    expect(ja.message).toContain('requiredWhen');
  });

  it('invalid evidence record', () => {
    const parsed = parseEvidenceFileDetailed(JSON.stringify({ version: 1, records: [{ kind: 'x' }] }));
    const [v] = rejectedEvidenceViolations(parsed.rejected, toPosixPath('.specode/evidence.json'));
    expectJapanese(v as Violation);
  });
});

describe('gc findings', () => {
  it('every finding kind is fully Japanese, including dead-glob Why and Fix', () => {
    const parsed = parseConfig('version: 1\nspecPaths: ["tests/**", "schemas/**"]\nriskTiers:\n  tier2: ["legacy/**"]\nevidence:\n  required: ["smoke"]\n');
    if (!parsed.ok) throw new Error(parsed.error.message);
    const oldSha = 'b'.repeat(40);
    const findings = collectEntropy({
      config: parsed.value,
      files: [toPosixPath('tests/a.spec.ts')],
      manifest: {
        version: 1,
        lockedAt: 't',
        reason: '',
        files: { 'docs/spec.md': { sha256: 'f'.repeat(64), lines: 3 } },
      },
      state: {
        mutation: { version: 1, sha: oldSha, recordedAt: 't', score: 1, killed: 1, survived: 0, timeouts: 0, survivors: [] },
        audit: { version: 1, sha: oldSha, source: 'deterministic', findings: [] },
        evidence: {
          version: 1,
          records: [{ version: 1, kind: 'orphan', sha: sha('b'), recordedAt: 't', command: ['npm', 'test'], exitCode: 0, durationMs: 1 }],
        },
        remediation: { version: 1, attempts: [{ sha: oldSha, signature: 'sig', outcome: 'stuck', at: 't' }] },
        learn: { version: 1, sha: oldSha, recordedAt: 't', scanned: 1, incidents: [], proposals: [] },
      },
      headSha: 'a'.repeat(40),
      unsafeState: [{ path: '.specode/evidence.json', reason: 'symlink' }],
    });
    const missingLock = collectEntropy({
      config: parsed.value,
      files: [toPosixPath('tests/a.spec.ts')],
      manifest: null,
      state: { mutation: null, audit: null, evidence: null, remediation: null, learn: null },
      headSha: 'a'.repeat(40),
    });
    const all = [...findings, ...missingLock];
    expect(new Set(all.map((f) => f.kind))).toEqual(new Set(['dead_glob', 'missing_lock', 'stale_lock_entry', 'stale_state', 'orphan_evidence']));
    for (const v of all) expectJapanese(v);
    const dead = findings.find((f) => f.kind === 'dead_glob' && f.subject === 'schemas/**');
    expect(localizeViolation(dead as Violation, 'ja').message).toContain('schemas/**');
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

  it('a strict upper bound is translated', () => {
    expect(translateText('Number must be less than 3', 'ja')).toMatch(JA);
  });
});

describe('doc link violations', () => {
  it('every DOC_LINK kind renders fully in Japanese', () => {
    const files: Record<string, string> = {
      'docs/guide.md': 'x',
      'src/x.ts': 'const x = 1;\n',
      'docs/deep.md': '# A\n',
      'skills/tool.md': 'x',
      'skills/README.md': '# S\n',
    };
    const text = [
      '[a](./nope.md)', // broken_link
      '[b](./deep.md#noh)', // missing_anchor — no heading
      '[c](../src/x.ts#frag)', // missing_anchor — non-markdown
      '[d](../src/x.ts#L9)', // missing_anchor — past end
      '[e](../skills/#L2)', // missing_anchor — directory #L
      '[f](../skills/#no-such)', // missing_anchor — directory README
      '`specode frobnicate`', // unknown_command
      '<!-- specode:ref gone.md -->', // broken_marker
      '<!-- specode:ref src/x.ts:9 -->', // broken_marker — past end
      '<!-- specode:ref -->', // unsupported_ref
      '```yaml\nspecPaths: [a]\nbogusKey: 1\n```', // unknown_config_key
    ].join('\n');
    const out = checkDocLinks([{ path: 'docs/guide.md' as PosixPath, text }], {
      exists: (p) => p in files,
      isDir: (p) => Object.keys(files).some((f) => f.startsWith(`${p}/`)),
      textOf: (p) => files[p] ?? null,
      commands: new Set(['check']),
      configKeys: new Set(CONFIG_TOP_KEYS),
    });
    expect(out.violations.length).toBeGreaterThanOrEqual(11);
    for (const v of out.violations) expectJapanese(v);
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
