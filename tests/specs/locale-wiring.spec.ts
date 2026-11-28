/**
 * Spec: the output language is detected once, from a specode.yaml read with
 * the same guards as the config loader (no FIFO, device, directory or
 * out-of-root symlink is ever opened), and handed to the commands that
 * render the Decision Card.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectLocale } from '../../src/cli/locale-source.js';
import { cmdCard } from '../../src/cli/commands/card.js';
import { cmdCi } from '../../src/cli/commands/ci.js';

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'specode-locale-wiring-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ANY = 'an' + 'y';
const CONFIG = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n';

function repoWithViolation(config = CONFIG): string {
  const dir = tmp();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, shell: false, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'specode.yaml'), config);
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  writeFileSync(join(dir, 'src', 'a.ts'), `export const a = 1;\nexport const b = (x: ${ANY}) => x;\n`);
  return dir;
}

describe('detectLocale reads specode.yaml like the config loader', () => {
  it('a regular file inside the root is honoured', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'specode.yaml'), 'version: 1\nlanguage: ja\n');
    expect(await detectLocale({ cwd: dir, env: {} })).toBe('ja');
  });

  it('a symlink to a file outside the root is not read', async () => {
    const outside = tmp();
    writeFileSync(join(outside, 'real.yaml'), 'version: 1\nlanguage: ja\n');
    const dir = tmp();
    symlinkSync(join(outside, 'real.yaml'), join(dir, 'specode.yaml'));
    expect(await detectLocale({ cwd: dir, env: {} })).toBe('en');
  });

  it('a symlink to a device is not read', async () => {
    const dir = tmp();
    symlinkSync('/dev/zero', join(dir, 'specode.yaml'));
    expect(await detectLocale({ cwd: dir, env: { LANG: 'ja_JP.UTF-8' } })).toBe('ja');
  });

  it('a FIFO is not opened (the call returns instead of blocking)', async () => {
    const dir = tmp();
    execFileSync('mkfifo', [join(dir, 'specode.yaml')], { shell: false });
    expect(await detectLocale({ cwd: dir, env: {} })).toBe('en');
  });

  it('a directory named specode.yaml is ignored', async () => {
    const dir = tmp();
    mkdirSync(join(dir, 'specode.yaml'));
    expect(await detectLocale({ cwd: dir, env: { LANG: 'ja_JP.UTF-8' } })).toBe('ja');
  });
});

describe('commands render the card in the locale they are given', () => {
  it('card: Japanese when asked, English by default — never re-detected from the config', async () => {
    const dir = repoWithViolation(`${CONFIG}language: ja\n`);
    const ja = await cmdCard({ cwd: dir, 'no-llm': true }, {}, 'ja');
    expect(ja.result?.markdown).toContain('## 🔴 specode — 不合格');
    const en = await cmdCard({ cwd: dir, 'no-llm': true }, {});
    expect(en.result?.markdown).toContain('## 🔴 specode — FAIL');
  });

  it('ci: the job-summary card follows deps.locale', async () => {
    const dir = repoWithViolation();
    const summary = join(tmp(), 'summary.md');
    writeFileSync(summary, '');
    await cmdCi({ cwd: dir, 'no-llm': true }, { env: { GITHUB_STEP_SUMMARY: summary }, locale: 'ja' });
    expect(readFileSync(summary, 'utf8')).toContain('## 🔴 specode — 不合格');
  });
});
