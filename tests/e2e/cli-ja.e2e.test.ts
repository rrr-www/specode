/**
 * End-to-end: Japanese output of the bundled dist/cli.js. The language comes
 * from SPECODE_LANG, specode.yaml `language`, or the OS locale; `--json`
 * output is the same in every language.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = join(import.meta.dirname, '..', '..', 'dist', 'cli.js');
const ANY = 'an' + 'y';
let repo: string;

function git(args: readonly string[]): void {
  execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' });
}

/** process.env without specode, GitHub and locale variables, plus `env`. */
function run(args: readonly string[], env: Record<string, string> = {}): { code: number | null; stdout: string; stderr: string } {
  const base: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^(SPECODE_|GITHUB_|LC_|LANG$|CI$)/.test(k)) base[k] = v;
  }
  const r = spawnSync('node', [CLI, ...args], { cwd: repo, shell: false, encoding: 'utf8', timeout: 60_000, env: { ...base, ...env } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), 'specode-ja-e2e-'));
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@example.com']);
  git(['config', 'user.name', 't']);
  mkdirSync(join(repo, 'src'));
  mkdirSync(join(repo, 'tests'));
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'tests', 'a.spec.ts'), "import { test } from 'vitest';\ntest('a', () => {});\n");
  git(['add', '-A']);
  git(['commit', '-qm', 'init']);
  expect(run(['init', '--greenfield'], { SPECODE_LANG: 'en' }).code).toBe(0);
  git(['add', '-A']);
  git(['commit', '-qm', 'specode']);
  writeFileSync(join(repo, 'src', 'a.ts'), `export const a = 1;\nexport const b = (x: ${ANY}) => x;\n`);
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('specode check in Japanese', () => {
  it('SPECODE_LANG=ja prints Japanese labels and text', () => {
    const r = run(['check'], { SPECODE_LANG: 'ja' });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('件の違反');
    expect(r.stdout).toContain('ESCAPE_HATCH  src/a.ts:2');
    expect(r.stdout).toMatch(/検出: .*src\/a\.ts/);
    expect(r.stdout).toContain('理由: ');
    expect(r.stdout).toContain('直し方: ');
  });

  it('the OS locale (LANG=ja_JP.UTF-8) selects Japanese', () => {
    expect(run(['check'], { LANG: 'ja_JP.UTF-8' }).stdout).toContain('直し方: ');
  });

  it('English stays the default and SPECODE_LANG=en overrides the OS locale', () => {
    expect(run(['check']).stdout).toContain('  Fix: ');
    expect(run(['check'], { LANG: 'ja_JP.UTF-8', SPECODE_LANG: 'en' }).stdout).toContain('  Fix: ');
  });

  it('--json is identical in every language', () => {
    const strip = (s: string) => s.replace(/"durationMs":\s*\d+/, "");
    expect(strip(run(['check', '--json'], { SPECODE_LANG: 'ja' }).stdout)).toBe(strip(run(['check', '--json']).stdout));
  });

  it('language: ja in specode.yaml applies to the team', () => {
    const cfg = join(repo, 'specode.yaml');
    const before = readFileSync(cfg, 'utf8');
    try {
      writeFileSync(cfg, `${before}language: ja\n`);
      expect(run(['check']).stdout).toContain('直し方: ');
      expect(run(['check'], { SPECODE_LANG: 'en' }).stdout).toContain('  Fix: ');
    } finally {
      writeFileSync(cfg, before);
    }
  });
});

describe('other commands in Japanese', () => {
  it('help', () => {
    const r = run(['--help'], { SPECODE_LANG: 'ja' });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('使い方: specode <コマンド>');
  });

  it('a usage error', () => {
    const r = run([], { SPECODE_LANG: 'ja' });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('COMMAND_MISSING');
    expect(r.stderr).toContain('直し方: ');
  });

  it('a git error keeps the raw git message', () => {
    const r = run(['check', '--base', 'no-such-branch'], { SPECODE_LANG: 'ja' });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('REF_NOT_FOUND');
    expect(r.stderr).toContain('no-such-branch');
    expect(r.stderr).toMatch(/理由: .*ブランチ/);
  });

  it('card', () => {
    const r = run(['card', '--no-llm'], { SPECODE_LANG: 'ja' });
    expect(r.stdout).toContain('## 🔴 specode — 不合格');
    expect(r.stdout.split('\n')[0]).toMatch(/^<!-- specode:decision-card:v1 sha:[0-9a-f]{40} -->$/);
  });

  it('card --json renders the card in English, like every --json output', () => {
    const r = run(['card', '--no-llm', '--json'], { SPECODE_LANG: 'ja' });
    const doc = JSON.parse(r.stdout) as { markdown: string };
    expect(doc.markdown).toContain('## 🔴 specode — FAIL');
    expect(doc.markdown).not.toContain('不合格');
  });

  it('lock', () => {
    const r = run(['lock'], { SPECODE_LANG: 'ja' });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('を書き込みました');
    git(['checkout', '--', '.specode.lock.json']);
  });
});
