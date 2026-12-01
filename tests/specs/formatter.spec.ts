import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { colorsEnabled, formatViolation } from '../../src/cli/formatter.js';
import { formatFailure, gitFailure, toFailure } from '../../src/cli/errors.js';
import { renderFailure } from '../../src/cli/dispatch.js';
import { errorReportSchema, toJsonText } from '../../src/cli/json-schema.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { Violation } from '../../src/domain/types.js';

const vio = (overrides: Partial<Violation> = {}): Violation => ({
  code: 'ESCAPE_HATCH',
  file: toPosixPath('src/a.ts'),
  line: 1,
  message: 'm',
  why: 'w',
  fix: 'f',
  ...overrides,
});

describe('formatViolation — terminal escape sanitization', () => {
  it('strips control characters and escape sequences from all fields', () => {
    const out = formatViolation(
      vio({
        file: toPosixPath('src/evil.ts'),
        snippet: 'const x = 1;\x1b]52;c;SGVsbG8=\x07',
        message: 'detected \x1b[2J\x1b[H cleared',
        why: 'why\x07ring',
        fix: 'fix\x1b[31m red',
      }),
      false,
    );
    expect(out).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
    expect(out).toContain('src/evil.ts');
    expect(out).toContain('detected');
  });

  it('PBT: arbitrary bytes in fields never leak control characters to the terminal', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), (message, snippet, fix) => {
        const out = formatViolation(
          vio({ message, fix, snippet }),
          false,
        );
        return !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(out);
      }),
    );
  });
});

describe('colorsEnabled — NO_COLOR, --no-color and --json all disable color', () => {
  it('is on only for a colored TTY without --json', () => {
    expect(colorsEnabled({}, true, false)).toBe(true);
    expect(colorsEnabled({}, false, false)).toBe(false);
    expect(colorsEnabled({}, true, true)).toBe(false);
  });
  it('NO_COLOR (any value, even empty) turns color off', () => {
    expect(colorsEnabled({ NO_COLOR: '1' }, true, false)).toBe(false);
    expect(colorsEnabled({ NO_COLOR: '' }, true, false)).toBe(false);
  });
});

describe('coded failures (AGENTS.md §4) and the JSON error document', () => {
  it('classifies config issues, missing config, git errors and coded command failures', () => {
    expect(toFailure('check', { error: 'invalid config', issues: [{ path: 'mode', message: 'bad', fix: 'use enforce' }] })).toMatchObject({
      code: 'CONFIG_INVALID',
      file: 'specode.yaml',
      fix: 'use enforce',
    });
    expect(toFailure('lock', { error: 'specode.yaml not found at /x — run `specode init` first.' }).code).toBe('CONFIG_NOT_FOUND');
    expect(toFailure('check', { error: 'git diff failed', gitError: 'NOT_A_GIT_REPO' }).code).toBe('NOT_A_GIT_REPO');
    expect(toFailure('check', { error: 'git diff failed: fatal: no merge base', gitError: 'GIT_FAILED' }).fix).toContain('fetch-depth: 0');
    expect(
      toFailure('mutate', {
        code: 'MUTATION_NO_TEST_COMMAND',
        error: 'MUTATION_NO_TEST_COMMAND: missing',
        issues: [{ path: 'specode.yaml:7', message: 'Why: nothing to run', fix: 'set mutation.testCommand' }],
      }),
    ).toMatchObject({ code: 'MUTATION_NO_TEST_COMMAND', file: 'specode.yaml', line: 7, why: 'nothing to run' });
    expect(toFailure('resolve-threads', { error: 'boom' }).code).toBe('RESOLVE_THREADS_FAILED');
  });

  it('maps shallow-clone git errors in CI to GIT_HISTORY_MISSING', () => {
    expect(gitFailure('REF_NOT_FOUND', 'unknown revision', true)).toMatchObject({ code: 'GIT_HISTORY_MISSING', fix: 'Set `fetch-depth: 0` on actions/checkout in the workflow.' });
    expect(gitFailure('REF_NOT_FOUND', 'unknown revision', false).code).toBe('REF_NOT_FOUND');
  });

  it('REF_NOT_FOUND leads with a plain summary naming the ref, keeping the git line for detail', () => {
    // Raw git stderr ("fatal: ambiguous argument 'x...HEAD'") is jargon first;
    // the headline must answer "what did I get wrong" in one phrase.
    const f = gitFailure(
      'REF_NOT_FOUND',
      "git diff failed: fatal: ambiguous argument 'nope...HEAD': unknown revision or path not in the working tree.",
    );
    expect(f.message).toContain('nope');
    expect(f.message.indexOf('nope')).toBeLessThan(f.message.indexOf('fatal'));
    // Refs we cannot pick out still get the generic summary, never bare stderr.
    const generic = gitFailure('REF_NOT_FOUND', 'git merge-base failed: fatal: Not a valid object name nope');
    expect(generic.message).not.toBe('git merge-base failed: fatal: Not a valid object name nope');
    expect(generic.message).toContain('git merge-base failed');
  });

  it('renders code, location, Why, Fix and issues in text, with control bytes stripped', () => {
    const out = formatFailure(
      { code: 'X', message: 'm\x1b[2J', why: 'w', fix: 'f', file: 'a/b.yaml', line: 3, issues: [{ path: 'p', message: 'q', fix: 'r' }] },
      false,
    );
    expect(out).toBe('✖ X  a/b.yaml:3\n  Detected: m[2J\n  Why: w\n  Fix: f\n  - p: q\n    Fix: r\n');
  });

  it("does not repeat an issue's Fix line when it is the top-level fix", () => {
    // config failures derive the top-level fix from the first issue; rendering
    // it again under the issue is noise, and noise erodes the Why/Fix contract.
    const out = formatFailure(
      { code: 'X', message: 'm', why: 'w', fix: 'same fix', file: 'a.yaml', issues: [{ path: 'p', message: 'q', fix: 'same fix' }] },
      false,
    );
    expect(out).toBe('✖ X  a.yaml\n  Detected: m\n  Why: w\n  Fix: same fix\n  - p: q\n');
    // a DIFFERENT issue fix is information and stays
    const kept = formatFailure(
      { code: 'X', message: 'm', why: 'w', fix: 'top', file: 'a.yaml', issues: [{ path: 'p', message: 'q', fix: 'different' }] },
      false,
    );
    expect(kept).toContain('    Fix: different\n');
  });

  it('every rendered failure is a valid JSON error document on stdout', () => {
    const r = renderFailure('check', toFailure('check', { error: 'e', issues: [{ path: 'p', message: 'm', fix: 'f' }] }), { json: true, color: false });
    expect(r.code).toBe(2);
    expect(r.stderr).toBe('');
    const doc = errorReportSchema.parse(JSON.parse(r.stdout));
    expect(doc).toMatchObject({ version: 1, command: 'check', ok: false, code: 'CONFIG_INVALID', violations: [] });
  });

  it('the strict schemas reject an unknown top-level field (contract drift)', () => {
    const drifted: unknown = { version: 1, command: 'c', ok: false, violations: [], error: 'e', code: 'C', why: 'w', fix: 'f', extra: 1 };
    expect(() => errorReportSchema.parse(drifted)).toThrow();
    expect(toJsonText(errorReportSchema, { version: 1, command: 'c', ok: false, violations: [], error: 'e', code: 'C', why: 'w', fix: 'f' })).toContain('"code": "C"');
  });
});
