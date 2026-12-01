/**
 * Spec: `forge` — which code forge `specode ci` publishes to.
 *
 * `forge: github` (the default, and the only remote today) keeps every
 * existing behaviour; `forge: none` runs the same pipeline but publishes
 * nothing: no GitHub env is required, no API call is made, the Decision
 * Card goes to stdout so any CI (GitLab, Bitbucket, Jenkins, …) can gate on
 * the exit code and show the card in the job log.
 *
 * SPECODE_FORGE overrides the config; an unknown value warns and falls back.
 * Commands that only make sense against GitHub (`learn --open-issues`,
 * `resolve-threads`) refuse clearly under a non-GitHub forge.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../../src/domain/config.js';
import { forgeFromEnv, resolveForge } from '../../src/domain/forge.js';
import { cmdCi } from '../../src/cli/commands/ci.js';
import { ciView } from '../../src/cli/views-core.js';
import { cmdLearn } from '../../src/cli/commands/learn.js';
import { cmdResolveThreads } from '../../src/cli/commands/resolve-threads.js';
import { CliError } from '../../src/cli/errors.js';
import type { FetchFn } from '../../src/adapters/github.js';

describe('parseConfig: forge', () => {
  it('absent → github (Additive-Only: the v0.1 minimal config keeps working)', () => {
    const res = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.forge).toBe('github');
  });

  it('forge: none parses', () => {
    const res = parseConfig('version: 1\nforge: none\nspecPaths: ["tests/**"]\n');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.forge).toBe('none');
  });

  it('an unknown forge is a config error, not a silent fallback', () => {
    expect(parseConfig('version: 1\nforge: svn\nspecPaths: ["tests/**"]\n').ok).toBe(false);
  });
});

describe('forgeFromEnv / resolveForge', () => {
  it('SPECODE_FORGE wins; the legacy CODESPEC_FORGE alias still applies', () => {
    expect(forgeFromEnv({ SPECODE_FORGE: 'none', CODESPEC_FORGE: 'github' })).toBe('none');
    expect(forgeFromEnv({ CODESPEC_FORGE: 'none' })).toBe('none');
    expect(forgeFromEnv({})).toBeUndefined();
  });

  it('the env value overrides the config; absent env keeps the config', () => {
    expect(resolveForge('github', 'none').forge).toBe('none');
    expect(resolveForge('none', 'github').forge).toBe('github');
    expect(resolveForge('github', undefined).forge).toBe('github');
    expect(resolveForge('none', undefined).forge).toBe('none');
  });

  it('an unknown env value warns with a coded fix and keeps the config', () => {
    const r = resolveForge('none', 'gitlab');
    expect(r.forge).toBe('none');
    expect(r.warning?.code).toBe('FORGE_ENV_INVALID');
    expect(r.warning?.fix).toContain('SPECODE_FORGE');
  });
});

describe('cmdCi with forge none', () => {
  let root: string;
  let repo: string;
  let base: string;
  const git = (args: string[]) => execFileSync('git', args, { cwd: repo, shell: false, encoding: 'utf8' }).trim();
  const noFetch: FetchFn = () => {
    throw new Error('forge=none must not call any remote API');
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'specode-forge-'));
    repo = join(root, 'repo');
    mkdirSync(repo);
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t']);
    git(['config', 'user.name', 't']);
    writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nmode: enforce\nforge: none\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n');
    mkdirSync(join(repo, 'tests'));
    writeFileSync(join(repo, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    base = git(['rev-parse', 'HEAD']);
    writeFileSync(join(repo, 'f.ts'), 'export const f = 1;\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'f']);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const quiet = <T>(f: () => Promise<T>): Promise<T> => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    return f().finally(() => spy.mockRestore());
  };

  it('runs the full pipeline without any GitHub env or API call', async () => {
    // No GITHUB_TOKEN, no event payload, no repository: nothing is needed.
    const { result, error } = await quiet(() => cmdCi({ cwd: repo }, { env: {}, fetchFn: noFetch }));
    expect(error).toBeUndefined();
    expect(result?.verdict).toBe('pass');
    expect(result?.exitCode).toBe(0);
    expect(result?.comment).toBe('skipped');
    expect(result?.commitStatus).toBe('skipped');
    expect(result?.warnings.filter((w) => w.code === 'COMMENT_SKIPPED')).toEqual([]);
  });

  it('prints the Decision Card to stdout: the card travels with the job log', async () => {
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: {}, fetchFn: noFetch }));
    expect(result?.markdown).toContain('<!-- specode:decision-card:v1');
    const text = ciView.text(result!, false, 'en');
    expect(text.stdout).toContain('<!-- specode:decision-card:v1');
    const json = JSON.parse(ciView.json(result!)) as { markdown?: string };
    expect(json.markdown).toContain('<!-- specode:decision-card:v1');
  });

  it('--base still scopes the diff when no forge event names one', async () => {
    const { result } = await quiet(() => cmdCi({ cwd: repo, base }, { env: {}, fetchFn: noFetch }));
    expect(result?.baseRef).toBe(base);
  });

  it('violations still fail the gate — the exit code is the contract', async () => {
    writeFileSync(join(repo, 'g.ts'), 'export const g: any = 2;\n');
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: {}, fetchFn: noFetch }));
    expect(result?.exitCode).toBe(1);
    expect(result?.violations.length).toBeGreaterThan(0);
    execFileSync('git', ['clean', '-f', 'g.ts'], { cwd: repo, shell: false });
  });

  it('SPECODE_FORGE=none selects it even when the config says github', async () => {
    writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n');
    git(['add', 'specode.yaml']);
    git(['commit', '-qm', 'config without forge']);
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: { SPECODE_FORGE: 'none' }, fetchFn: noFetch }));
    expect(result?.comment).toBe('skipped');
    expect(result?.markdown).toContain('<!-- specode:decision-card:v1');
  });

  it('SPECODE_FORGE=none still skips the GitHub wiring when the config cannot load', async () => {
    // A broken config is reported by the pipeline itself; the env's forge
    // intent must hold either way — no event read, no API call.
    writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nspecPaths: [broken\n');
    writeFileSync(
      join(repo, 'event.json'),
      JSON.stringify({ pull_request: { number: 1, base: { sha: 'a'.repeat(40) }, head: { sha: 'b'.repeat(40) } } }),
    );
    let fetches = 0;
    const counting: FetchFn = (() => {
      fetches += 1;
      throw new Error('must not fetch');
    }) as FetchFn;
    let thrown: unknown;
    try {
      await quiet(() =>
        cmdCi(
          { cwd: repo },
          {
            env: {
              SPECODE_FORGE: 'none',
              GITHUB_TOKEN: 'leak-check',
              GITHUB_REPOSITORY: 'o/r',
              GITHUB_EVENT_PATH: join(repo, 'event.json'),
            },
            fetchFn: counting,
          },
        ),
      );
    } catch (e) {
      thrown = e;
    }
    expect(fetches).toBe(0);
    expect(thrown).toBeInstanceOf(CliError);
    git(['checkout', '--', 'specode.yaml']);
  });

  it('SPECODE_FORGE=none keeps GitHub credentials unused', async () => {
    // Even with a token in env, forge none makes no remote call.
    const { result } = await quiet(() => cmdCi({ cwd: repo }, { env: { SPECODE_FORGE: 'none', GITHUB_TOKEN: 'leak-check' }, fetchFn: noFetch }));
    expect(result?.exitCode).toBe(0);
  });

  it('on GitHub Actions, config forge none still uses the event SHAs but writes no summary or step outputs', async () => {
    // Publishing is disabled, but the event's base SHA is a security input:
    // a PR-controlled `forge: none` must never make the diff empty. No API
    // call is needed for that — the payload already carries both SHAs.
    const trustedBase = git(['rev-parse', 'HEAD']);
    writeFileSync(join(repo, 'specode.yaml'), 'version: 1\nmode: enforce\nforge: none\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n');
    git(['add', 'specode.yaml']);
    git(['commit', '-qm', 'pr-controlled forge config']);
    const head = git(['rev-parse', 'HEAD']);
    writeFileSync(
      join(repo, 'event.json'),
      JSON.stringify({ pull_request: { number: 1, base: { sha: trustedBase }, head: { sha: head } } }),
    );
    const output = join(repo, 'github-output');
    const summary = join(repo, 'github-summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const { result, error } = await quiet(() =>
      cmdCi(
        { cwd: repo },
        {
          env: {
            GITHUB_ACTIONS: 'true',
            GITHUB_EVENT_PATH: join(repo, 'event.json'),
            GITHUB_OUTPUT: output,
            GITHUB_STEP_SUMMARY: summary,
            GITHUB_TOKEN: 'leak-check',
            GITHUB_REPOSITORY: 'o/r',
          },
          fetchFn: noFetch,
        },
      ),
    );
    expect(error).toBeUndefined();
    expect(result?.baseRef).toBe(trustedBase);
    expect(result?.certifiedSha).toBe(head);
    expect(result?.exitCode).toBe(1);
    expect(result?.violations.some((v) => v.file === 'specode.yaml' && 'kind' in v && v.kind === 'governance')).toBe(true);
    expect(result?.comment).toBe('skipped');
    expect(result?.commitStatus).toBe('skipped');
    expect(readFileSync(output, 'utf8')).toBe('');
    expect(readFileSync(summary, 'utf8')).toBe('');
  });
});

describe('forge none refuses GitHub-only commands clearly', () => {
  it('resolve-threads stops before any network use', async () => {
    const noFetch: FetchFn = () => {
      throw new Error('must not fetch');
    };
    const { error, failure } = await cmdResolveThreads({ repo: 'o/r', pr: '1' }, { env: { SPECODE_FORGE: 'none', GITHUB_TOKEN: 't' }, fetchFn: noFetch });
    expect(error).toContain('forge');
    expect(failure?.code).toBe('FORGE_UNSUPPORTED');
  });

  it('learn --open-issues fails with a coded FORGE_UNSUPPORTED failure', async () => {
    const d = mkdtempSync(join(tmpdir(), 'specode-forge-learn-'));
    writeFileSync(join(d, 'specode.yaml'), 'version: 1\nmode: enforce\nforge: none\nspecPaths: ["tests/**"]\n');
    execFileSync('git', ['init', '-q'], { cwd: d, shell: false });
    const r = await cmdLearn({ cwd: d, 'open-issues': true }, { env: {} });
    expect(r.failure?.code ?? r.code).toBe('FORGE_UNSUPPORTED');
    expect(r.failure?.fix ?? r.error ?? '').toMatch(/github/i);
    rmSync(d, { recursive: true, force: true });
  });
});
