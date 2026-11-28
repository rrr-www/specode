/**
 * Spec: Japanese terminal output. Violation blocks, coded failures and the
 * help text follow the resolved locale; `--json` is never localized.
 */

import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatViolation } from '../../src/cli/formatter.js';
import { formatFailure, gitFailure, invalidFlagValue } from '../../src/cli/errors.js';
import { COMMANDS } from '../../src/cli/args.js';
import { usageText } from '../../src/cli/usage-ja.js';
import { detectLocale } from '../../src/cli/locale-source.js';
import { renderFailure } from '../../src/cli/dispatch.js';
import { validateConfigObject } from '../../src/domain/config.js';
import { translateText } from '../../src/domain/i18n.js';
import { readFileSync } from 'node:fs';
import { toPosixPath } from '../../src/domain/types.js';
import type { Violation } from '../../src/domain/types.js';

const JA = /[぀-ヿ一-龯]/;

const v: Violation = {
  code: 'ESCAPE_HATCH',
  file: toPosixPath('src/a.ts'),
  line: 5,
  snippet: 'let x: any',
  message: 'Escape hatch `: any` added in src/a.ts',
  why: 'It weakens the type system and hides defects the spec cannot see.',
  fix: 'Give the value a precise type (or `unknown` plus narrowing) instead of bypassing the checker.',
  acknowledged: true,
};

describe('violation block', () => {
  it('uses Japanese labels and text, keeping code and location', () => {
    const out = formatViolation(v, false, 'ja');
    expect(out).toContain('ESCAPE_HATCH  src/a.ts:5');
    expect(out).toContain('（承認済み）');
    for (const label of ['  コード: let x: any', '  検出: ', '  理由: ', '  直し方: ']) expect(out).toContain(label);
    expect(out).not.toMatch(/Detected:|Why:|Fix:/);
  });

  it('English output is unchanged by default', () => {
    expect(formatViolation(v, false)).toBe(formatViolation(v, false, 'en'));
    expect(formatViolation(v, false)).toContain('  Why: It weakens');
  });
});

describe('coded failures', () => {
  it.each([
    ['REF_NOT_FOUND', gitFailure('REF_NOT_FOUND', "fatal: ambiguous argument 'main...HEAD'")],
    ['NOT_A_GIT_REPO', gitFailure('NOT_A_GIT_REPO', 'not a git repository')],
    ['GIT_HISTORY_MISSING', gitFailure('REF_NOT_FOUND', 'x', true)],
    ['INVALID_FLAG_VALUE', invalidFlagValue('max', '0', 'an integer between 1 and 5000', '100').failure],
  ])('%s: Why and Fix in Japanese, git output untouched', (code, f) => {
    const out = formatFailure(f, false, 'ja');
    expect(out).toContain(code);
    const why = out.split('\n').find((l) => l.startsWith('  理由: '));
    const fix = out.split('\n').find((l) => l.startsWith('  直し方: '));
    expect(why).toMatch(JA);
    expect(fix).toMatch(JA);
    expect(out).toContain(f.message.slice(0, 20));
  });

  it('config failures: not found and invalid with Japanese issue hints', () => {
    const notFound = { code: 'CONFIG_NOT_FOUND', message: 'specode.yaml not found at /x/specode.yaml — run `specode init` first.', why: 'Every specode command reads its rules from specode.yaml.', fix: 'Run `specode init` in the repository root (or pass --config <path>).', file: 'specode.yaml' };
    const out = formatFailure(notFound, false, 'ja');
    expect(out).toMatch(/検出: .*specode\.yaml/);
    expect(out).toContain('/x/specode.yaml');
    expect(out).not.toMatch(/Why:|Fix:/);
    const r = validateConfigObject({ version: 1, modee: 'x' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const issues = r.error.issues.map((i) => ({ path: i.path, message: i.message, fix: i.fix }));
    const invalid = formatFailure({ code: 'CONFIG_INVALID', message: r.error.message, why: 'specode.yaml (or a preset it references) failed schema validation, so no check can run.', fix: issues[0]?.fix ?? '', issues }, false, 'ja');
    expect(invalid).toContain('modee');
    expect(invalid).not.toMatch(/Fix:|Unrecognized key/);
  });

  it('--json failures stay English whatever the locale', () => {
    const f = gitFailure('REF_NOT_FOUND', 'boom');
    const doc = JSON.parse(renderFailure('check', f, { json: true, color: false, locale: 'ja' }).stdout) as { why: string };
    expect(doc.why).toBe(f.why);
  });
});

describe('help', () => {
  it('Japanese help lists every command and global option', () => {
    const ja = usageText('ja');
    expect(ja).toMatch(JA);
    for (const c of COMMANDS) expect(ja).toContain(`  ${c}`);
    for (const o of ['--json', '--config', '--cwd', '--help', '--version', 'SPECODE_LANG']) expect(ja).toContain(o);
  });

  it('English help is the default', () => {
    expect(usageText('en')).toMatch(/^specode — Code as Spec harness/);
  });
});

describe('detectLocale reads `language` from specode.yaml', () => {
  const withRepo = async (yaml: string | null, fn: (dir: string) => Promise<void>): Promise<void> => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-locale-'));
    try {
      if (yaml !== null) writeFileSync(join(dir, 'specode.yaml'), yaml);
      await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('config language applies when SPECODE_LANG is unset', async () => {
    await withRepo('version: 1\nlanguage: ja\n', async (dir) => {
      expect(await detectLocale({ cwd: dir, env: { LANG: 'C.UTF-8' } })).toBe('ja');
      expect(await detectLocale({ cwd: dir, env: { SPECODE_LANG: 'en' } })).toBe('en');
    });
  });

  it('honours --config relative to --cwd', async () => {
    await withRepo(null, async (dir) => {
      mkdirSync(join(dir, 'pkg'));
      writeFileSync(join(dir, 'pkg', 'specode.yaml'), 'version: 1\nlanguage: ja\n');
      expect(await detectLocale({ cwd: dir, configPath: 'pkg/specode.yaml', env: {} })).toBe('ja');
    });
  });

  it('a missing, broken or unsupported config falls back to the OS locale', async () => {
    await withRepo(null, async (dir) => expect(await detectLocale({ cwd: dir, env: { LANG: 'ja_JP.UTF-8' } })).toBe('ja'));
    await withRepo(': : :\n\t- [', async (dir) => expect(await detectLocale({ cwd: dir, env: {} })).toBe('en'));
    await withRepo('version: 1\nlanguage: fr\n', async (dir) => expect(await detectLocale({ cwd: dir, env: { LANG: 'ja_JP' } })).toBe('ja'));
  });

  it('the schema accepts `language` as an optional field', () => {
    const base = { version: 1, specPaths: ['tests/**'] };
    expect(validateConfigObject({ ...base, language: 'ja' }).ok).toBe(true);
    expect(validateConfigObject({ ...base, language: 'en' }).ok).toBe(true);
    expect(validateConfigObject({ ...base }).ok).toBe(true);
    const bad = validateConfigObject({ ...base, language: 'fr' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      const fix = bad.error.issues[0]?.fix ?? '';
      expect(fix).toContain('`language: en` or `language: ja`');
      // `language` is the output language; a programming language belongs elsewhere.
      expect(fix).toContain('escapeHatches.languages');
      expect(translateText(fix, 'ja')).toContain('escapeHatches.languages');
      expect(translateText(fix, 'ja')).toMatch(JA);
    }
  });
});

describe('Japanese command summaries match the implementation', () => {
  const guide = readFileSync(join(import.meta.dirname, '..', '..', 'docs', 'ja', 'guide.md'), 'utf8');
  const line = (text: string, re: RegExp): string => text.split('\n').find((l) => re.test(l)) ?? '';

  it('mutate: changed tier2 source files — never spec or test files', () => {
    for (const l of [line(usageText('ja'), /^\s+mutate\s/), line(guide, /^\| `specode mutate`/)]) {
      expect(l).not.toBe('');
      expect(l).toMatch(/tier2 のソースファイル/);
      expect(l).toMatch(/仕様・テストファイルは対象外/);
    }
  });

  it('ci: the job summary is the fallback when no comment is posted', () => {
    for (const l of [line(usageText('ja'), /^\s+ci\s/), line(guide, /^\| `specode ci`/)]) {
      expect(l).not.toBe('');
      expect(l).toMatch(/PR にコメント/);
      expect(l).toMatch(/コメントしないときはジョブサマリー/);
    }
  });
});
