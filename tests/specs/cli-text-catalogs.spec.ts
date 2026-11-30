import { describe, expect, it } from 'vitest';
import { coreText } from '../../src/cli/views-text.js';
import { statsStrings } from '../../src/cli/stats-text.js';
import { translateCli } from '../../src/cli/i18n-ja.js';
import { renderFailure, runView } from '../../src/cli/dispatch.js';
import { deepText } from '../../src/cli/views-deep-text.js';
import type { View } from '../../src/cli/dispatch.js';

const JA = /[぀-ヿ一-龯]/;

describe('core command text catalogs', () => {
  it('every English and Japanese core phrase carries its dynamic values', () => {
    for (const locale of ['en', 'ja'] as const) {
      const T = coreText(locale);
      const check = 'specode check';
      const lock = 'specode lock';
      for (const text of [
        T.initDone('greenfield'),
        T.nextLocked(check, lock),
        T.nextUnlocked(check, lock),
        T.lockWritten('.specode.lock.json', 2, 3, T.lockDelta(1, 2, 3)),
        T.checkPassed('tier2', 4, 5),
        T.checkFailed(2, 'tier1', 6),
        T.cardWritten('card.md', 'certified'),
        T.weakeningNotice(2),
        T.weakeningMore(3),
      ]) {
        expect(text.length).toBeGreaterThan(0);
      }
      expect(T.lockEmpty).toContain('specPaths');
      expect(T.observeSuffix).toContain('observe');
      expect(T.observeNonBlocking).toContain('observe');
      expect(T.observeGovernance).toContain('observe');
      const summary = T.ciSummary({ verdict: 'certified', state: 'ready', comment: 'created', allowSpecChange: true, baseRef: 'main', certifiedSha: 'abc', warnings: 1 });
      expect(summary).toContain('certified');
      expect(summary).toContain('main');
      expect(summary).toContain('abc');
      expect(T.ciSummary({ verdict: 'v', state: 's', comment: 'c', allowSpecChange: false, baseRef: null, certifiedSha: null, warnings: 0 })).not.toContain('warning');
    }
    expect(coreText('ja').initDone('greenfield')).toMatch(JA);
    expect(coreText('ja').checkPassed('tier2', 1, 2)).toMatch(JA);
    expect(coreText('ja').weakeningNotice(1)).toMatch(JA);
  });
});

describe('stats text catalogs', () => {
  it('every stats phrase renders dynamic values in both languages', () => {
    for (const locale of ['en', 'ja'] as const) {
      const T = statsStrings(locale);
      const texts = [
        T.heading(1),
        T.heading(2),
        T.noHistory,
        T.counts({ relocks: 1, emptyReasons: 2, decreases: 3, unparsable: 4, deleted: 5, unavailable: 6 }),
        T.tests(7, 9, 2),
        T.tests(9, 7, -2),
        T.window(10, null, false),
        T.window(10, '2026-01-01', true),
        T.decreasesHeading,
        T.recentHeading,
        T.files,
        T.tests_,
        T.reason,
        T.emptyReason,
        T.unreadable.invalid,
        T.unreadable.deleted,
        T.unreadable.unavailable,
        T.more(2),
        T.status.none,
        T.status.invalid,
        T.status.unsafe,
        T.stateLine('s', 'f', 't'),
        T.attempts(1),
        T.attempts(2),
        T.halted('r'),
        T.incidents(1, 2, 3),
        T.proposals(2, 1, 1),
        T.scanned(1),
        T.records(2, 1, 1),
        T.mutation('50%', 1, 1),
        T.audit(2, 1, 'deterministic'),
      ];
      for (const text of texts) expect(text.length).toBeGreaterThan(0);
      expect(T.heading(2)).toContain('2');
      expect(T.tests(7, 9, 2)).toContain('+2');
      expect(T.window(10, '2026-01-01', true)).toContain('2026-01-01');
    }
    expect(statsStrings('ja').heading(1)).toMatch(JA);
    expect(statsStrings('ja').counts({ relocks: 1, emptyReasons: 0, decreases: 0, unparsable: 0, deleted: 0, unavailable: 0 })).toMatch(JA);
    expect(statsStrings('ja').mutation('50%', 1, 1)).toMatch(JA);
  });
});

describe('CLI failure translation templates', () => {
  const cases: readonly (readonly [string, string])[] = [
    ['git merge-base failed: no merge base between main and HEAD', 'HEAD'],
    ['git diff failed: bad revision', 'bad revision'],
    ['git diff timed out after 5s', '5s'],
    ['empty base ref: pass a branch, tag or commit to --base', '--base'],
    ['specode.yaml not found at /repo/specode.yaml — run `specode init` first.', '/repo/specode.yaml'],
    ['Fix the listed fields in specode.yaml.', 'specode.yaml'],
    ['specode.yaml already exists — pass --force to overwrite it.', '--force'],
    ['no command given — --base took "check" as its value', 'check'],
    ['Give --base its own value after the command: `specode check --base main`.', '--base'],
    ['unknown command "chek" — expected one of: check, lock', 'chek'],
    ['unexpected argument "x" for `check`', 'x'],
    ['unexpected argument "x" after `--` for `check`', 'x'],
    ['`check` takes no positional arguments, so the extra argument would have been ignored silently.', 'check'],
    ['`check` takes no arguments after `--`, so they would have been ignored silently.', 'check'],
    ['--base given more than once', '--base'],
    ['--max accepts an integer between 1 and 200, but received x; nothing was run.', '1'],
    ['--timeout accepts a positive number of seconds, at most 86400, but received x; nothing was run.', '86400'],
    ['--since accepts a git date such as "2026-01-01" or 1.month.ago (1–64 printable characters), but received x; nothing was run.', '2026-01-01'],
    ['Pass --max 20 (or any value in that range), or omit --max to use the default.', '--max'],
    ['`specode check` could not complete.', 'check'],
    ['SIGTERM stopped the command before it completed.', 'SIGTERM'],
  ];

  it.each(cases)('translates %s', (english, carried) => {
    const ja = translateCli(english, 'ja');
    expect(ja).toMatch(JA);
    expect(ja).not.toBe(english);
    expect(ja).toContain(carried);
  });

  it('exact CLI failures and range phrases are translated', () => {
    for (const english of [
      'specode diffs against git history, so it must run inside a git work tree.',
      'Run the command inside a git repository (or `git init` first), or pass --cwd <repo>.',
      'The command line could not be parsed.',
      'no command given',
      'specode hit an error it does not classify yet.',
      'init never overwrites an existing configuration silently.',
    ]) {
      expect(translateCli(english, 'ja')).toMatch(JA);
    }
    expect(translateCli('not in the catalog', 'ja')).toBe('not in the catalog');
    expect(translateCli('git diff failed: x', 'en')).toBe('git diff failed: x');
  });
});

describe('deep-path text catalogs', () => {
  it('every deep-path phrase renders dynamic values in both languages', () => {
    for (const locale of ['en', 'ja'] as const) {
      const T = deepText(locale);
      const texts = [
        T.dryRun(2, null),
        T.dryRun(2, 'specCommand'),
        T.dryRun(2, 'testCommand'),
        T.mutationPassed('50%', 1, 2, 0, '.specode/mutation.json', false),
        T.mutationPassed('50%', 1, 2, 3, undefined, true),
        T.mutationFailed('50%', 1, 2, false),
        T.mutationFailed('50%', 1, 2, true),
        T.specGap,
        T.fix,
        T.mutationHint('>', '>=', 'src/a.ts', 3),
        T.evidenceRecorded('tests', 'abcdef12', 0, 12),
        T.evidenceRow('tests', 'abcdef12', 0, '2026-01-01', 'npm test'),
        T.noEvidence,
        T.audit('deterministic', 2, '.specode/audit.json'),
        T.remediateClean(2),
        T.remediateStuck(3),
        T.remediateOpen(2, 1),
        T.llmFallbackLine('output_truncated', undefined),
        T.llmFallbackLine('http_error', 'HTTP 500'),
        T.llmFallbackLine('missing_api_key', undefined),
        T.llmFallbackLine('input_cap_exceeded', 'cap'),
        T.llmFallbackLine('run_budget_exceeded', 'cost'),
        T.llmFallbackLine('provider_mismatch', undefined),
        T.resolveThreads(1, 2, true),
        T.resolveThreads(1, 2, false),
        T.learn(3, 1, 2, '.specode/learn.json'),
        T.learnProposalMessage('spec_gap', 'abcdef123456', 'src/a.ts'),
        T.learnProposalMessage('promote_tier2', 'abcdef123456', 'src/a.ts'),
        T.learnProposalFix('spec_gap', 'src/a.ts', undefined),
        T.learnProposalFix('promote_tier2', 'src/a.ts', '"src/**"'),
        T.learnIssues(1, 2, 3),
        T.gcClean,
        T.gcFindings(2),
        T.gcObserve,
      ];
      for (const text of texts) expect(text.length).toBeGreaterThan(0);
      expect(T.dryRun(2, 'specCommand')).toContain('specCommand');
      expect(T.mutationPassed('50%', 1, 2, 0, '.specode/mutation.json', true)).toContain('.specode/mutation.json');
      expect(T.evidenceRecorded('tests', 'abcdef12', 0, 12)).toContain('abcdef12');
      expect(T.evidenceRow('tests', 'abcdef12', 0, '2026-01-01', 'npm test')).toContain('npm test');
      expect(T.mutationHint('>', '>=', 'src/a.ts', 3)).toContain('src/a.ts:3');
      expect(T.learnProposalMessage('promote_tier2', 'abcdef123456', 'src/a.ts')).toContain('abcdef12');
      expect(T.learnProposalFix('promote_tier2', 'src/a.ts', '"src/**"')).toContain('riskTiers.tier2');
      expect(T.audit('deterministic', 2, '.specode/audit.json')).toContain('2');
      expect(T.llmFallbackLine('missing_api_key', undefined)).toContain('SPECODE_LLM_API_KEY');
    }
    expect(deepText('ja').mutationFailed('50%', 1, 2, true)).toMatch(JA);
    expect(deepText('ja').remediateOpen(2, 1)).toMatch(JA);
    expect(deepText('ja').llmFallbackLine('missing_api_key', undefined)).toMatch(JA);
  });
});

describe('command dispatch rendering', () => {
  const view: View<{ readonly value: number }> = {
    json: (r) => `{"value":${r.value}}`,
    text: (r) => ({ stdout: `value ${r.value}\n`, stderr: 'warning\n' }),
    exitCode: (r) => r.value,
  };

  it('renders success as text or JSON with the view exit code', async () => {
    const text = await runView('x', async () => ({ result: { value: 3 } }), view, { json: false, color: false, locale: 'en' });
    expect(text).toEqual({ code: 3, stdout: 'value 3\n', stderr: 'warning\n' });
    const json = await runView('x', async () => ({ result: { value: 4 } }), view, { json: true, color: false, locale: 'ja' });
    expect(json).toEqual({ code: 4, stdout: '{"value":4}', stderr: '' });
  });

  it('renders an outcome error as a coded failure', async () => {
    const rendered = await runView('x', async () => ({ error: 'broken' }), view, { json: false, color: false, locale: 'en' });
    expect(rendered.code).toBe(2);
    expect(rendered.stderr).toContain('broken');
    const json = renderFailure('x', { code: 'CONFIG_ERROR', message: 'broken', why: 'why', fix: 'fix', file: 'f', line: 2, issues: [{ path: 'p', message: 'm', fix: 'f' }] }, { json: true, color: false });
    const doc = JSON.parse(json.stdout) as { code: string; file: string; line: number; issues: unknown[] };
    expect(doc).toMatchObject({ code: 'CONFIG_ERROR', file: 'f', line: 2 });
    expect(doc.issues).toHaveLength(1);
  });
});
