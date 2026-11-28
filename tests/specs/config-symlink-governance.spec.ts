/**
 * A config or preset file read through an in-root symlink is governed at
 * BOTH ends: the link path and the file it resolves to. Otherwise a PR that
 * edits only the target file changes the rules without the
 * `spec-change-approved` gate. Symlink creation needs privileges on Windows,
 * so these cases run on POSIX only (runtime early return).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { symlinkHops } from '../../src/adapters/fs.js';
import { loadConfigSources } from '../../src/cli/config-sources.js';
import { runPipeline } from '../../src/cli/pipeline.js';

const POSIX = process.platform !== 'win32';
const CONFIG = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\n';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>, links: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'specode-cfg-link-'));
  dirs.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  for (const [link, target] of Object.entries(links)) symlinkSync(target, join(dir, link));
  return dir;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' });
}

describe('loadConfigSources: symlinked config / presets', () => {
  it('a symlinked specode.yaml governs the in-root file it resolves to', async () => {
    if (!POSIX) return;
    const dir = repo({ 'rules/main.yaml': CONFIG }, { 'specode.yaml': 'rules/main.yaml' });
    const { governancePaths } = await loadConfigSources(dir);
    expect(governancePaths).toEqual(['specode.yaml', 'rules/main.yaml']);
  });

  it('a symlinked preset file and a preset under a symlinked directory govern their targets', async () => {
    if (!POSIX) return;
    const preset = 'specPaths: ["tests/**"]\n';
    const dir = repo(
      {
        'specode.yaml': `${CONFIG}presets: ["./team.yaml", "./shared/org.yaml"]\n`,
        'vendor/team.yaml': preset,
        'real-shared/org.yaml': preset,
      },
      { 'team.yaml': 'vendor/team.yaml', shared: 'real-shared' },
    );
    const { governancePaths } = await loadConfigSources(dir);
    expect([...governancePaths].sort()).toEqual(
      ['specode.yaml', 'real-shared/org.yaml', 'shared', 'shared/org.yaml', 'team.yaml', 'vendor/team.yaml'].sort(),
    );
  });

  it('a chain of links governs every in-root hop, not just both ends', async () => {
    if (!POSIX) return;
    const dir = repo(
      { 'rules/v1/main.yaml': CONFIG },
      { 'specode.yaml': 'link1.yaml', 'link1.yaml': 'cfg/link2.yaml', cfg: 'rules', 'rules/link2.yaml': 'cur/main.yaml', 'rules/cur': 'v1' },
    );
    const { governancePaths } = await loadConfigSources(dir);
    expect([...governancePaths].sort()).toEqual(
      ['cfg', 'specode.yaml', 'link1.yaml', 'rules/cur', 'rules/link2.yaml', 'rules/v1/main.yaml'].sort(),
    );
  });

  it('symlinkHops: a chain leaving the root keeps only its in-root hops; a cycle terminates', async () => {
    if (!POSIX) return;
    const outside = mkdtempSync(join(tmpdir(), 'specode-cfg-out-'));
    dirs.push(outside);
    writeFileSync(join(outside, 'main.yaml'), CONFIG);
    const dir = repo({}, { 'specode.yaml': 'link1.yaml', 'link1.yaml': join(outside, 'main.yaml'), a: 'b', b: 'a' });
    expect(await symlinkHops(join(dir, 'specode.yaml'), dir)).toEqual(['specode.yaml', 'link1.yaml']);
    const cycle = await symlinkHops(join(dir, 'a'), dir);
    expect(cycle.length).toBeGreaterThan(0);
    expect(new Set(cycle)).toEqual(new Set(['a', 'b']));
    expect(await symlinkHops(join(dir, 'missing.yaml'), dir)).toEqual([]);
  });

  it('without symlinks nothing extra is governed', async () => {
    const dir = repo({ 'specode.yaml': `${CONFIG}presets: ["./team.yaml"]\n`, 'team.yaml': 'specPaths: ["tests/**"]\n' });
    const { governancePaths } = await loadConfigSources(dir);
    expect(governancePaths).toEqual(['specode.yaml', 'team.yaml']);
  });
});

describe('a PR that edits only the symlink target', () => {
  it('is a governance violation, acknowledged only with --allow-spec-change', async () => {
    if (!POSIX) return;
    const dir = repo({ 'rules/main.yaml': CONFIG, 'tests/a.spec.ts': 'it("a", () => {});\n' }, { 'specode.yaml': 'rules/main.yaml' });
    git(dir, ['init', '-q', '-b', 'main']);
    git(dir, ['config', 'user.email', 't@t.dev']);
    git(dir, ['config', 'user.name', 't']);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-qm', 'base']);
    writeFileSync(join(dir, 'rules/main.yaml'), 'version: 1\nmode: observe\nspecPaths: ["tests/**"]\n');
    git(dir, ['commit', '-qam', 'weaken the rules through the link target']);

    const r = await runPipeline({ cwd: dir, baseRef: 'HEAD~1' });
    const gov = r.violations.filter((v) => v.file === 'rules/main.yaml');
    expect(gov).toHaveLength(1);
    expect(gov[0]?.acknowledged).not.toBe(true);

    const acked = await runPipeline({ cwd: dir, baseRef: 'HEAD~1', allowSpecChange: true });
    expect(acked.violations.filter((v) => v.file === 'rules/main.yaml')[0]?.acknowledged).toBe(true);
  });

  it('re-pointing only an intermediate link of the chain is a governance violation', async () => {
    if (!POSIX) return;
    const weak = 'version: 1\nmode: observe\nspecPaths: ["tests/**"]\n';
    const dir = repo(
      { 'rules/strict.yaml': CONFIG, 'rules/weak.yaml': weak, 'tests/a.spec.ts': 'it("a", () => {});\n' },
      { 'specode.yaml': 'link1.yaml', 'link1.yaml': 'rules/link2.yaml', 'rules/link2.yaml': 'strict.yaml' },
    );
    git(dir, ['init', '-q', '-b', 'main']);
    git(dir, ['config', 'user.email', 't@t.dev']);
    git(dir, ['config', 'user.name', 't']);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-qm', 'base']);
    rmSync(join(dir, 'rules/link2.yaml'));
    symlinkSync('weak.yaml', join(dir, 'rules/link2.yaml'));
    git(dir, ['commit', '-qam', 'swap the rules through the middle link']);

    const r = await runPipeline({ cwd: dir, baseRef: 'HEAD~1' });
    const gov = r.violations.filter((v) => v.file === 'rules/link2.yaml');
    expect(gov).toHaveLength(1);
    expect(gov[0]?.acknowledged).not.toBe(true);
  });
});
