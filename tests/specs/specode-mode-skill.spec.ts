/**
 * `specode-mode` skill template — the playbook router shipped by
 * `init --with-skills`: it maps a task kind to the specode commands and the
 * other specode skills, so an agent follows the harness's process instead of
 * improvising it. The template must stay internally consistent: every skill
 * it routes to exists, and every command it names is a real specode command.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skillTemplates } from '../../src/templates/skills/index.js';
import { cmdInit } from '../../src/cli/commands/init.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function bareRepo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'specode-mode-')));
  dirs.push(dir);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, shell: false });
  return dir;
}

describe('specode-mode skill template', () => {
  const skill = skillTemplates()['specode-mode'] ?? '';

  it('is registered with valid frontmatter', () => {
    expect(skill).not.toBe('');
    expect(skill).toMatch(/^---\nname: specode-mode\ndescription: .+\n---/m);
    const desc = /^description: (.+)$/m.exec(skill)?.[1] ?? '';
    expect(desc.length).toBeGreaterThan(20);
    expect(desc).not.toContain('\n');
  });

  it('routes only to skills that actually ship', () => {
    const routed = [...skill.matchAll(/specode-(frame|spec|impl|audit|mode)/g)].map((m) => m[0]);
    for (const name of new Set(routed)) {
      expect(Object.keys(skillTemplates()), `dangling route to ${name}`).toContain(name);
    }
    // It must reference the existing pipeline skills — that is the routing.
    for (const name of ['specode-frame', 'specode-spec', 'specode-impl', 'specode-audit']) {
      expect(skill, `router never mentions ${name}`).toContain(name);
    }
  });

  it('names only real specode commands in its playbooks', () => {
    const known = ['init', 'lock', 'check', 'mutate', 'evidence', 'audit', 'remediate', 'card', 'ci', 'learn', 'describe', 'gc', 'stats', 'hook', 'help', 'resolve-threads', 'impact'];
    const named = [...skill.matchAll(/specode ([a-z-]+)/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(3);
    for (const cmd of new Set(named)) {
      expect(known, `unknown command "specode ${cmd}"`).toContain(cmd);
    }
    // The router must reach beyond the happy path: deep-path commands exist.
    for (const cmd of ['mutate', 'audit', 'evidence']) {
      expect(named, `no playbook routes to specode ${cmd}`).toContain(cmd);
    }
  });

  it('keeps the spec-first rule: specs before implementation, lock before check', () => {
    const specIdx = skill.indexOf('specode-spec');
    const implIdx = skill.indexOf('specode-impl');
    expect(specIdx).toBeGreaterThan(-1);
    expect(implIdx).toBeGreaterThan(specIdx);
    expect(skill).toContain('specode lock');
    expect(skill).toContain('specode check');
  });
});

describe('init --with-skills deploys specode-mode', () => {
  it('writes .agents/skills/specode-mode/SKILL.md', async () => {
    const dir = bareRepo();
    const { result, error } = await cmdInit({ cwd: dir, greenfield: true });
    expect(error).toBeUndefined();
    expect(result).toBeDefined();
    expect(existsSync(join(dir, '.agents', 'skills', 'specode-mode', 'SKILL.md'))).toBe(true);
  });
});

describe('init --no-skills opts out of skill installation', () => {
  it('greenfield --no-skills writes the config but no .agents/skills', async () => {
    const dir = bareRepo();
    const { error } = await cmdInit({ cwd: dir, greenfield: true, 'no-skills': true });
    expect(error).toBeUndefined();
    expect(existsSync(join(dir, '.agents', 'skills', 'specode-mode', 'SKILL.md'))).toBe(false);
    expect(existsSync(join(dir, '.agents'))).toBe(false);
  });

  it('--no-skills overrides an explicit --with-skills', async () => {
    const dir = bareRepo();
    const { error } = await cmdInit({ cwd: dir, 'with-skills': true, 'no-skills': true });
    expect(error).toBeUndefined();
    expect(existsSync(join(dir, '.agents'))).toBe(false);
  });
});
