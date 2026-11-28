import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  analyzeGaps,
  buildLearnReport,
  detectIncidents,
  parseGitLog,
  parseLearnFile,
} from '../../src/domain/learn.js';
import type { GitCommit } from '../../src/domain/learn.js';
import { parseConfig } from '../../src/domain/config.js';
import type { SpecodeConfig } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';
import { cmdLearn } from '../../src/cli/commands/learn.js';

function cfg(yaml: string): SpecodeConfig {
  const res = parseConfig(yaml);
  if (!res.ok) throw new Error(`config failed: ${res.error.message}`);
  return res.value;
}

const BASE_CFG = cfg(
  'version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/domain/**"]\n  tier1: ["src/**"]\n',
);

function commit(sha: string, subject: string, files: readonly string[]): GitCommit {
  return { sha, subject, files: files.map((f) => toPosixPath(f)) };
}

// ---------- parseGitLog ----------

describe('parseGitLog', () => {
  it('parses commits with name-only file lists', () => {
    const text =
      `\x1f${'a'.repeat(40)}\x1fRevert "feat: x"\n\nsrc/a.ts\nsrc/b.ts\n` +
      `\x1f${'b'.repeat(40)}\x1fnormal commit\n\nsrc/c.ts\n`;
    const commits = parseGitLog(text);
    expect(commits).toHaveLength(2);
    expect(commits[0]!.sha).toBe('a'.repeat(40));
    expect(commits[0]!.subject).toBe('Revert "feat: x"');
    expect(commits[0]!.files).toEqual(['src/a.ts', 'src/b.ts']);
    expect(commits[1]!.subject).toBe('normal commit');
    expect(commits[1]!.files).toEqual(['src/c.ts']);
  });

  it('handles commits with no files (merge/empty commits)', () => {
    const text = `\x1f${'a'.repeat(40)}\x1fMerge branch x\n\n\x1f${'b'.repeat(40)}\x1finit\n\nREADME.md\n`;
    const commits = parseGitLog(text);
    expect(commits).toHaveLength(2);
    expect(commits[0]!.files).toEqual([]);
    expect(commits[1]!.files).toEqual(['README.md']);
  });

  it('returns [] for empty or malformed input', () => {
    expect(parseGitLog('')).toEqual([]);
    expect(parseGitLog('just some text\n')).toEqual([]);
  });

  it('skips records whose sha field is not a hex sha', () => {
    const text =
      `\x1fnotasha\x1fbad record\n\nsrc/x.ts\n` +
      `\x1f${'a'.repeat(40)}\x1fgood\n\nsrc/y.ts\n`;
    const commits = parseGitLog(text);
    expect(commits).toHaveLength(1);
    expect(commits[0]!.subject).toBe('good');
  });

  it('normalizes backslash paths to POSIX', () => {
    const text = `\x1f${'a'.repeat(40)}\x1fx\n\nsrc\\win\\a.ts\n`;
    expect(parseGitLog(text)[0]!.files).toEqual(['src/win/a.ts']);
  });
});

// ---------- detectIncidents ----------

describe('detectIncidents', () => {
  it('flags git default revert subjects', () => {
    const inc = detectIncidents([
      commit('a'.repeat(40), 'Revert "feat: add discount"', ['src/x.ts']),
    ]);
    expect(inc).toHaveLength(1);
    expect(inc[0]!.kind).toBe('revert');
  });

  it('flags revert-style and hotfix subjects case-insensitively', () => {
    const inc = detectIncidents([
      commit('a'.repeat(40), 'revert: bad deploy', ['src/x.ts']),
      commit('b'.repeat(40), 'HOTFIX: repair auth flow', ['src/y.ts']),
    ]);
    expect(inc.map((i) => i.kind)).toEqual(['revert', 'hotfix']);
  });

  it.each([
    ['revert(ci): undo x', 'revert'],
    ['revert!: drop api', 'revert'],
    ['Revert(api)!: breaking undo', 'revert'],
    ['revert(scope) "quoted"', 'revert'],
    ['fix: hotfixes for login', 'hotfix'],
    ['hotfix(api): null deref', 'hotfix'],
    ['chore: hot-fix the build', 'hotfix'],
    ['Hotfixed prod crash', 'hotfix'],
  ])('flags Conventional Commits scope/breaking forms: %s', (subject, kind) => {
    const inc = detectIncidents([commit('a'.repeat(40), subject, ['src/x.ts'])]);
    expect(inc.map((i) => i.kind)).toEqual([kind]);
  });

  it.each(['reverted logic in parser', 'revertible: config', 'feat: hotfixing tool', 'docs: photfix'])(
    'does not flag look-alikes: %s',
    (subject) => {
      expect(detectIncidents([commit('a'.repeat(40), subject, ['src/x.ts'])])).toEqual([]);
    },
  );

  it('ignores ordinary commits', () => {
    const inc = detectIncidents([
      commit('a'.repeat(40), 'feat: add discount', ['src/x.ts']),
      commit('b'.repeat(40), 'fix: typo in docs', ['docs/a.md']),
      commit('c'.repeat(40), 'reverted logic in parser', ['src/p.ts']),
    ]);
    expect(inc).toEqual([]);
  });
});

// ---------- analyzeGaps ----------

describe('analyzeGaps', () => {
  it('proposes tier2 promotion for incident files outside all protections', () => {
    const incidents = detectIncidents([
      commit('a'.repeat(40), 'Revert "x"', ['src/api/handler.ts']),
    ]);
    const proposals = analyzeGaps(incidents, BASE_CFG);
    const promo = proposals.filter((p) => p.kind === 'promote_tier2');
    expect(promo).toHaveLength(1);
    expect(promo[0]!.glob).toBe('src/api/**');
    expect(promo[0]!.incidentSha).toBe('a'.repeat(40));
  });

  it('marks spec-covered incident files as spec_gap', () => {
    const incidents = detectIncidents([
      commit('a'.repeat(40), 'Revert "x"', ['tests/specs/billing.spec.ts']),
    ]);
    const proposals = analyzeGaps(incidents, BASE_CFG);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.kind).toBe('spec_gap');
    expect(proposals[0]!.path).toBe('tests/specs/billing.spec.ts');
  });

  it('emits no proposal for files already covered by tier2 or boundaries', () => {
    const c = cfg(
      'version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/domain/**"]\nboundaries:\n  - name: b\n    from: ["src/edge/**"]\n    forbidImports: ["node:fs"]\n',
    );
    const incidents = detectIncidents([
      commit('a'.repeat(40), 'Revert "x"', ['src/domain/x.ts', 'src/edge/y.ts']),
    ]);
    expect(analyzeGaps(incidents, c)).toEqual([]);
  });

  it('dedupes same-directory promotions into one proposal', () => {
    const incidents = detectIncidents([
      commit('a'.repeat(40), 'Revert "x"', ['src/api/a.ts', 'src/api/b.ts']),
      commit('b'.repeat(40), 'Revert "y"', ['src/api/c.ts']),
    ]);
    const promos = analyzeGaps(incidents, BASE_CFG).filter((p) => p.kind === 'promote_tier2');
    expect(promos).toHaveLength(1);
    expect(promos[0]!.glob).toBe('src/api/**');
  });

  it('proposes the file itself for root-level uncovered files', () => {
    const incidents = detectIncidents([
      commit('a'.repeat(40), 'Revert "x"', ['handler.ts']),
    ]);
    const promos = analyzeGaps(incidents, BASE_CFG).filter((p) => p.kind === 'promote_tier2');
    expect(promos[0]!.glob).toBe('handler.ts');
  });

  it('produces deterministic ordering regardless of commit order', () => {
    const inc1 = detectIncidents([
      commit('b'.repeat(40), 'Revert "b"', ['src/z/f.ts', 'src/a/f.ts']),
    ]);
    const inc2 = detectIncidents([
      commit('b'.repeat(40), 'Revert "b"', ['src/a/f.ts', 'src/z/f.ts']),
    ]);
    expect(analyzeGaps(inc1, BASE_CFG)).toEqual(analyzeGaps(inc2, BASE_CFG));
  });

  it('returns [] when there are no incidents', () => {
    expect(analyzeGaps([], BASE_CFG)).toEqual([]);
  });

  it('sorts spec_gap proposals (no glob) by path', () => {
    const incidents = detectIncidents([
      commit('a'.repeat(40), 'Revert "x"', ['tests/z.spec.ts', 'tests/a.spec.ts']),
    ]);
    expect(analyzeGaps(incidents, BASE_CFG).map((p) => p.path)).toEqual(['tests/a.spec.ts', 'tests/z.spec.ts']);
  });

  it('sorts same-kind proposals by glob', () => {
    const incidents = detectIncidents([
      commit('a'.repeat(40), 'Revert "x"', ['src/z/f.ts', 'src/a/f.ts']),
    ]);
    const promos = analyzeGaps(incidents, BASE_CFG).filter((p) => p.kind === 'promote_tier2');
    expect(promos.map((p) => p.glob)).toEqual(['src/a/**', 'src/z/**']);
  });
});

// ---------- learn report file ----------

describe('parseLearnFile', () => {
  it('round-trips a valid report and rejects malformed input', () => {
    const report = {
      version: 1,
      sha: 'a'.repeat(40),
      recordedAt: '2026-01-01T00:00:00Z',
      scanned: 50,
      incidents: [{ sha: 'b'.repeat(40), subject: 'Revert "x"', kind: 'revert', files: ['src/a.ts'] }],
      proposals: [{ kind: 'promote_tier2', path: 'src/a.ts', glob: 'src/**', incidentSha: 'b'.repeat(40), message: 'm', fix: 'f' }],
    };
    expect(parseLearnFile(JSON.stringify(report))?.incidents).toHaveLength(1);
    expect(parseLearnFile('{bad')).toBeNull();
    expect(parseLearnFile('{"version":2}')).toBeNull();
    expect(parseLearnFile('{"version":1,"sha":"x","recordedAt":"t","scanned":0,"incidents":[],"proposals":[]}')).toBeNull();
  });
});

// ---------- buildLearnReport ----------

describe('buildLearnReport', () => {
  it('caps incidents, proposals, and per-incident files so the file parses back', () => {
    const incidents = Array.from({ length: 150 }, () => ({
      kind: 'revert' as const,
      sha: 'a'.repeat(40),
      subject: 'Revert "x"',
      files: Array.from({ length: 600 }, (_, j) => toPosixPath(`src/f${j}.ts`)),
    }));
    const proposals = Array.from({ length: 60 }, (_, i) => ({
      kind: 'promote_tier2' as const,
      path: toPosixPath(`src/d${i}/f.ts`),
      glob: `src/d${i}/**`,
      incidentSha: 'a'.repeat(40),
      message: 'm',
      fix: 'f',
    }));
    const report = buildLearnReport({
      sha: 'a'.repeat(40),
      recordedAt: '2026-01-01T00:00:00Z',
      scanned: 5000,
      incidents,
      proposals,
    });
    expect(report.incidents).toHaveLength(100);
    expect(report.incidents[0]!.files).toHaveLength(500);
    expect(report.proposals).toHaveLength(50);
    expect(parseLearnFile(JSON.stringify(report))).not.toBeNull();
  });

  it('omits glob for spec_gap proposals and still parses back', () => {
    const report = buildLearnReport({
      sha: 'a'.repeat(40),
      recordedAt: '2026-01-01T00:00:00Z',
      scanned: 1,
      incidents: [],
      proposals: [
        { kind: 'spec_gap', path: toPosixPath('tests/a.spec.ts'), incidentSha: 'a'.repeat(40), message: 'm', fix: 'f' },
      ],
    });
    expect('glob' in report.proposals[0]!).toBe(false);
    expect(parseLearnFile(JSON.stringify(report))?.proposals[0]?.kind).toBe('spec_gap');
  });
});

// ---------- PBT ----------

describe('PBT', () => {
  it('detectIncidents only fires on revert/hotfix subjects and never throws', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            sha: fc.stringMatching(/^[0-9a-f]{40}$/),
            subject: fc.string({ maxLength: 120 }),
            files: fc.array(fc.string({ maxLength: 40 }), { maxLength: 10 }),
          }),
          { maxLength: 30 },
        ),
        (raw) => {
          const commits = raw.map((c) => commit(c.sha, c.subject, c.files));
          const inc = detectIncidents(commits);
          return inc.every(
            (i) =>
              /^revert(\([^)\n]*\))?!?[\s:"']/i.test(i.subject) ||
              /\bhot-?fix(es|ed)?\b/i.test(i.subject),
          );
        },
      ),
    );
  });
});

// ---------- integration: cmdLearn on a temp repo ----------

describe('cmdLearn integration', () => {
  let repo: string;

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'specode-learn-'));
    const git = (args: readonly string[]) =>
      execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    writeFileSync(
      join(repo, 'specode.yaml'),
      'version: 1\nspecPaths: ["tests/**"]\nriskTiers:\n  tier2: ["src/domain/**"]\n',
    );
    mkdirSync(join(repo, 'src', 'api'), { recursive: true });
    writeFileSync(join(repo, 'src', 'api', 'handler.ts'), 'export const h = 1;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'feat: api']);
    git(['commit', '-qm', 'Revert "feat: api"', '--allow-empty']);
    git(['commit', '-qm', 'docs: readme', '--allow-empty']);
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('writes .specode/learn.json with incidents and proposals', async () => {
    const { result, error } = await cmdLearn({ cwd: repo });
    expect(error).toBeUndefined();
    expect(result!.exitCode).toBe(0);
    const report = parseLearnFile(
      readFileSync(join(repo, '.specode', 'learn.json'), 'utf8'),
    );
    expect(report).not.toBeNull();
    expect(report!.incidents.length).toBeGreaterThanOrEqual(1);
    expect(report!.incidents[0]!.kind).toBe('revert');
  });

  it('is a no-op-ish clean report on a repo without incidents', async () => {
    const clean = mkdtempSync(join(tmpdir(), 'specode-learn-clean-'));
    try {
      const git = (args: readonly string[]) =>
        execFileSync('git', [...args], { cwd: clean, shell: false, encoding: 'utf8' });
      git(['init', '-q', '-b', 'main']);
      git(['config', 'user.email', 't@t.dev']);
      git(['config', 'user.name', 't']);
      writeFileSync(join(clean, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      git(['add', '-A']);
      git(['commit', '-qm', 'init']);
      const { result } = await cmdLearn({ cwd: clean });
      expect(result!.exitCode).toBe(0);
      expect(result!.incidents).toEqual([]);
      expect(result!.proposals).toEqual([]);
    } finally {
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it('errors outside a git work tree', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-learn-nogit-'));
    try {
      writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nspecPaths: ["tests/**"]\n');
      const { result, error } = await cmdLearn({ cwd: dir });
      expect(result).toBeUndefined();
      expect(error).toContain('not a git repository');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a bad --max without running', async () => {
    const { result, error } = await cmdLearn({ cwd: repo, max: 'nope' });
    expect(result).toBeUndefined();
    expect(error).toContain('invalid --max');
  });
});
