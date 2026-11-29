/**
 * The generated remediate workflow's push step, executed for real: the run
 * script is taken verbatim from the template and run by bash in a temp git
 * repo (origin = a local bare repo). `specode` and `gh` are fixed stub
 * scripts; every path reaches the script as cwd or an env var, never inside
 * shell code. POSIX only (bash, jq): runtime early return elsewhere.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { REMEDIATE_YML } from '../../src/templates/workflow-loops.js';

interface Workflow {
  jobs: Record<string, { steps: { name?: string; run?: string }[] }>;
}
const PUSH_SCRIPT = ((parseYaml(REMEDIATE_YML) as Workflow).jobs['remediate']?.steps ?? []).find((s) => s.name === 'push the fix')?.run ?? '';
const RUNNABLE = process.platform !== 'win32' && spawnSync('jq', ['--version']).status === 0;
const STATE = '.specode/remediate.json';
const HALT = { sha: 'a'.repeat(40), signature: 'v2:1:x', reason: 'nothing_editable', at: 't' };
const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;
const EMPTY = json({ version: 1, attempts: [] });
const HALTED = json({ version: 1, attempts: [], halt: HALT });
const NO_CHANGE = JSON.stringify({ added: [], changed: [], removed: [] });

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function put(dir: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
}

/** A PR branch `pr` pushed to a bare origin; `files` are committed on it. */
function setup(files: Record<string, string>) {
  const top = mkdtempSync(join(tmpdir(), 'specode-push-'));
  dirs.push(top);
  const [work, origin, bin] = ['work', 'origin.git', 'bin'].map((d) => join(top, d)) as [string, string, string];
  mkdirSync(work);
  mkdirSync(bin);
  const git = (cwd: string, args: readonly string[]): string => execFileSync('git', [...args], { cwd, shell: false, encoding: 'utf8' }).trim();
  git(top, ['init', '-q', '--bare', origin]);
  git(work, ['init', '-q', '-b', 'pr']);
  git(work, ['config', 'user.email', 't@t.dev']);
  git(work, ['config', 'user.name', 't']);
  git(work, ['config', 'commit.gpgsign', 'false']);
  put(work, { 'src/a.ts': 'export const a = 1;\n', ...files });
  // -f: a committed state file stays tracked even under an ignored .specode/.
  git(work, ['add', '-A', '-f']);
  git(work, ['commit', '-qm', 'base']);
  git(work, ['remote', 'add', 'origin', origin]);
  git(work, ['push', '-q', 'origin', 'HEAD:refs/heads/pr']);
  // Fixed stubs: `specode lock --json` prints RELOCK_JSON but — like the real
  // CLI since LOCK_REASON_REQUIRED — only when the script re-locks for
  // inspection with an explicit --reason; `gh auth setup-git` does nothing.
  writeFileSync(join(bin, 'specode'), '#!/bin/sh\ncase "$*" in *--reason*) printf \'%s\' "$RELOCK_JSON";; *) exit 2;; esac\n');
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'specode'), 0o755);
  chmodSync(join(bin, 'gh'), 0o755);
  const script = join(top, 'push.sh');
  writeFileSync(script, PUSH_SCRIPT);
  const remoteHead = (): string => git(origin, ['rev-parse', 'refs/heads/pr']);
  const pushedFiles = (): string[] => git(origin, ['ls-tree', '-r', '--name-only', 'refs/heads/pr']).split('\n');
  const before = remoteHead();
  /** Run the step like Actions does (`bash --noprofile --norc -eo pipefail`). */
  const run = (relock = NO_CHANGE) => {
    const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], {
      cwd: work,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}`, GH_TOKEN: 't', HEAD_REF: 'pr', RELOCK_JSON: relock },
    });
    return { status: r.status, stderr: r.stderr, pushed: remoteHead() !== before };
  };
  return { work, git: (args: readonly string[]) => git(work, args), run, pushedFiles };
}

describe('remediate push step: state-only changes', () => {
  it('the script was found in the template', () => {
    expect(PUSH_SCRIPT).toContain('git push origin');
  });

  it('a git-ignored .specode/: the first halt record is pushed (git status cannot see it)', () => {
    if (!RUNNABLE) return;
    const r = setup({ '.gitignore': '.specode/\n' });
    put(r.work, { [STATE]: HALTED });
    expect(r.git(['status', '--porcelain'])).toBe('');
    expect(r.run()).toMatchObject({ status: 0, pushed: true });
    expect(r.pushedFiles()).toContain(STATE);
  });

  it('a git-ignored .specode/: the first attempt record is pushed', () => {
    if (!RUNNABLE) return;
    const r = setup({ '.gitignore': '.specode/\n' });
    put(r.work, { [STATE]: json({ version: 1, attempts: [{ sha: HALT.sha, signature: 's', outcome: 'no_fix', at: 't' }] }) });
    expect(r.run()).toMatchObject({ status: 0, pushed: true });
  });

  it.each([
    ['empty', EMPTY],
    ['not valid JSON', '{"version": 1, "attempts": [\n'],
  ])('an untracked %s state is never pushed (ignored or not)', (_n, body) => {
    if (!RUNNABLE) return;
    for (const ignore of [{ '.gitignore': '.specode/\n' }, {}]) {
      const r = setup(ignore);
      put(r.work, { [STATE]: body });
      expect(r.run()).toMatchObject({ status: 0, pushed: false });
    }
  });

  it('no state file and nothing else changed: nothing is pushed', () => {
    if (!RUNNABLE) return;
    expect(setup({}).run()).toMatchObject({ status: 0, pushed: false });
  });

  it('a fresh empty state is pushed when a tracked codespec-era state still holds attempts', () => {
    if (!RUNNABLE) return;
    const legacy = '.codespec/remediate.json';
    const r = setup({ '.gitignore': '.specode/\n.codespec/\n', [legacy]: json({ version: 1, attempts: [{ sha: HALT.sha, signature: 's', outcome: 'stuck', at: 't' }] }) });
    put(r.work, { [STATE]: EMPTY });
    expect(r.run()).toMatchObject({ status: 0, pushed: true });
    expect(r.pushedFiles()).toContain(STATE);
  });

  it('a fresh empty state is still skipped when the tracked codespec-era state holds nothing', () => {
    if (!RUNNABLE) return;
    const r = setup({ '.gitignore': '.specode/\n.codespec/\n', '.codespec/remediate.json': EMPTY });
    put(r.work, { [STATE]: EMPTY });
    expect(r.run()).toMatchObject({ status: 0, pushed: false });
  });

  it('a fresh INVALID state is never pushed, even with codespec-era memory to override', () => {
    if (!RUNNABLE) return;
    const legacy = '.codespec/remediate.json';
    const r = setup({ '.gitignore': '.specode/\n.codespec/\n', [legacy]: json({ version: 1, attempts: [{ sha: HALT.sha, signature: 's', outcome: 'stuck', at: 't' }] }) });
    put(r.work, { [STATE]: '{"version": 1, "attempts": [\n' });
    expect(r.run()).toMatchObject({ status: 0, pushed: false });
  });

  it('a committed halt that is reset once no violation is left: the reset is pushed', () => {
    if (!RUNNABLE) return;
    const r = setup({ '.gitignore': '.specode/\n', [STATE]: HALTED });
    put(r.work, { [STATE]: EMPTY });
    expect(r.run()).toMatchObject({ status: 0, pushed: true });
    expect(r.git(['show', 'HEAD:' + STATE])).toBe(EMPTY.trim());
  });

  it('a committed state that did not change: no commit, no push', () => {
    if (!RUNNABLE) return;
    const r = setup({ [STATE]: HALTED });
    expect(r.run()).toMatchObject({ status: 0, pushed: false });
    expect(r.git(['rev-list', '--count', 'HEAD'])).toBe('1');
  });

  it('HEAD already holds a spec file the lock does not list: the halt record is still pushed', () => {
    if (!RUNNABLE) return;
    const r = setup({ '.specode.lock.json': json({ version: 1, files: {} }), 'tests/new.spec.ts': 'it("n", () => {});\n' });
    put(r.work, { [STATE]: HALTED });
    const relock = JSON.stringify({ added: ['tests/new.spec.ts'], changed: [], removed: [] });
    expect(r.run(relock)).toMatchObject({ status: 0, pushed: true });
  });

  it('a state-only push is still refused when the state path itself is an unlocked spec file', () => {
    if (!RUNNABLE) return;
    const r = setup({ '.specode.lock.json': json({ version: 1, files: {} }) });
    put(r.work, { [STATE]: HALTED });
    const out = r.run(JSON.stringify({ added: [STATE], changed: [], removed: [] }));
    expect(out).toMatchObject({ status: 1, pushed: false });
    expect(out.stderr).toContain('refusing to push changes under specPaths');
  });
});

describe('remediate push step: patches that touch other files keep every guard', () => {
  const LOCK = { '.specode.lock.json': json({ version: 1, files: { 'tests/a.spec.ts': { sha256: 'x' } } }), 'tests/a.spec.ts': 'it("a", () => {});\n' };

  it('a source fix is pushed together with the state file', () => {
    if (!RUNNABLE) return;
    const r = setup({ '.gitignore': '.specode/\n', ...LOCK });
    put(r.work, { 'src/a.ts': 'export const a = 2;\n', [STATE]: EMPTY });
    const out = r.run();
    expect(out.stderr).not.toContain('ignored');
    expect(out).toMatchObject({ status: 0, pushed: true });
    expect(r.pushedFiles()).toContain(STATE);
  });

  it('without the ignore rule only the state file of .specode/ is pushed with the fix', () => {
    if (!RUNNABLE) return;
    const r = setup(LOCK);
    put(r.work, { 'src/a.ts': 'export const a = 2;\n', [STATE]: HALTED, '.specode/audit.json': '{}\n' });
    expect(r.run()).toMatchObject({ status: 0, pushed: true });
    expect(r.pushedFiles()).toContain(STATE);
    expect(r.pushedFiles()).not.toContain('.specode/audit.json');
  });

  it.each([
    ['a governance file', { 'specode.yaml': 'version: 1\n' }, 'refusing to push changes to governance files'],
    ['a workflow', { '.github/workflows/x.yml': 'on: push\n' }, 'refusing to push changes to governance files'],
    ['a locked spec file', { 'tests/a.spec.ts': 'it("b", () => {});\n' }, 'refusing to push changes to locked spec files'],
  ])('%s is refused', (_n, files, message) => {
    if (!RUNNABLE) return;
    const r = setup(LOCK);
    put(r.work, { 'src/a.ts': 'export const a = 2;\n', ...files });
    const out = r.run();
    expect(out).toMatchObject({ status: 1, pushed: false });
    expect(out.stderr).toContain(message);
  });

  it('any unlocked spec change the re-lock reports is refused, even one already in HEAD', () => {
    if (!RUNNABLE) return;
    const r = setup(LOCK);
    put(r.work, { 'src/a.ts': 'export const a = 2;\n', [STATE]: HALTED });
    const out = r.run(JSON.stringify({ added: ['tests/new.spec.ts'], changed: [], removed: [] }));
    expect(out).toMatchObject({ status: 1, pushed: false });
    expect(out.stderr).toContain('refusing to push changes under specPaths');
  });
});
