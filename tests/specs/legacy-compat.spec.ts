/**
 * Upgrade compatibility: a repository still carrying codespec-era artifacts
 * keeps its guardrails after `specode` replaces `codespec`. The spec lock,
 * the remediation circuit breaker, posted Decision Cards, the required
 * commit check and the secret scrub all keep working from the legacy files
 * and variables — new names are written, legacy names are only ever read.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import {
  LEGACY_CONFIG_FILE,
  LEGACY_LOCK_FILE,
  LEGACY_VERIFY_STATUS_CONTEXT,
  compatEnv,
  legacyStatePath,
} from '../../src/domain/legacy.js';
import { isGovernancePath } from '../../src/domain/governance.js';
import { isOwnStateFile } from '../../src/domain/evidence-recording.js';
import { readCardState, stampCardState } from '../../src/domain/card-notify.js';
import { extractCardSha } from '../../src/domain/decision-card.js';
import { statusContexts } from '../../src/domain/verify-status.js';
import { createSpecLockManifest, serializeManifest } from '../../src/domain/spec-lock.js';
import { resolveLlmConfig } from '../../src/adapters/llm-config.js';
import { childEnv } from '../../src/adapters/runner.js';
import { readStateFileCompat } from '../../src/adapters/state-file.js';
import { scanCardComments } from '../../src/adapters/github.js';
import type { PrContext } from '../../src/adapters/github.js';
import { hasLegacyArtifacts, loadManifestState, readStateText } from '../../src/cli/pipeline-io.js';
import { loadConfigSources } from '../../src/cli/config-sources.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { cmdResolveThreads } from '../../src/cli/commands/resolve-threads.js';
import { reportErrorStatus, reportVerifyStatus } from '../../src/cli/commands/ci-publish.js';
import { Warnings } from '../../src/cli/commands/ci-env.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { toPosixPath } from '../../src/domain/types.js';
import { resolveLocale } from '../../src/domain/locale.js';
import { detectLocale } from '../../src/cli/locale-source.js';

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'specode-legacy-'));
  cleanups.push(d);
  return d;
}

function put(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

/** A committed git repo built from `files` — the commands under test list files through git. */
function gitRepo(files: Record<string, string>): string {
  const top = tmp();
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: top, shell: false });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  for (const [rel, body] of Object.entries(files)) put(top, rel, body);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return top;
}

const SHA_A = 'a'.repeat(40);
const LEGACY_MARKER = `<!-- codespec:decision-card:v1 sha:${SHA_A} -->`;

describe('legacy identifiers (domain)', () => {
  it('maps a .specode/ state path to its .codespec/ twin and refuses other paths', () => {
    expect(legacyStatePath('.specode/remediate.json')).toBe('.codespec/remediate.json');
    expect(legacyStatePath('pkg/.specode/audit.json')).toBe('pkg/.codespec/audit.json');
    expect(legacyStatePath('.specode.lock.json')).toBeNull();
    expect(legacyStatePath('src/a.ts')).toBeNull();
  });

  it('maps a state path built with the Windows separator too', () => {
    expect(legacyStatePath(win32.join('.specode', 'remediate.json'))).toBe('.codespec/remediate.json');
    expect(legacyStatePath(win32.join('pkg', '.specode', 'audit.json'))).toBe('pkg/.codespec/audit.json');
  });

  it('prefers SPECODE_*, falls back to CODESPEC_*, undefined when neither is set', () => {
    expect(compatEnv({ SPECODE_LANG: 'ja', CODESPEC_LANG: 'en' }, 'LANG')).toBe('ja');
    expect(compatEnv({ CODESPEC_LANG: 'ja' }, 'LANG')).toBe('ja');
    expect(compatEnv({}, 'LANG')).toBeUndefined();
  });

  it('protects the legacy config and lock as governance files', () => {
    for (const p of ['codespec.yaml', '.codespec.lock.json']) {
      expect(isGovernancePath(toPosixPath(p))).toBe(true);
    }
  });

  it('exempts the legacy state files from the dirty-worktree check', () => {
    expect(isOwnStateFile('.codespec/remediate.json', '')).toBe(true);
    expect(isOwnStateFile('pkg/.codespec/audit.json', 'pkg/')).toBe(true);
    expect(isOwnStateFile('.codespec/remediate.json.bak', '')).toBe(false);
  });

  it('reads the SHA and the stamped state from a codespec-era card', () => {
    expect(extractCardSha(LEGACY_MARKER)).toBe(SHA_A);
    const stamped = stampCardState(`${LEGACY_MARKER}\n## old\n`, 'needs_human');
    expect(readCardState(stamped)).toBe('needs_human');
    expect(readCardState(`<!-- codespec:decision-card:v1 sha:${SHA_A} -->\n<!-- codespec:card-state:v1 ready -->\nx`)).toBe('ready');
  });

  it('posts the legacy commit status only while legacy artifacts remain', () => {
    expect(statusContexts(false)).toEqual(['specode/verify']);
    expect(statusContexts(true)).toEqual(['specode/verify', LEGACY_VERIFY_STATUS_CONTEXT]);
  });
});

describe('legacy repository on disk', () => {
  const manifestText = () =>
    serializeManifest(
      createSpecLockManifest(
        [{ path: toPosixPath('tests/a.spec.ts'), sha256: 'f'.repeat(64), lines: 3, testCount: 1 }],
        { lockedAt: '2026-01-01T00:00:00.000Z' },
      ),
    );

  it('reads the legacy lock when .specode.lock.json is absent, prefers the new lock otherwise', async () => {
    const root = tmp();
    put(root, LEGACY_LOCK_FILE, manifestText());
    expect((await loadManifestState(root)).status).toBe('ok');
    put(root, '.specode.lock.json', '{bad json');
    expect((await loadManifestState(root)).status).toBe('invalid');
  });

  it('loads codespec.yaml when specode.yaml is absent and keeps it governance', async () => {
    const root = tmp();
    put(root, LEGACY_CONFIG_FILE, 'version: 1\nspecPaths: ["tests/**"]\n');
    const src = await loadConfigSources(root);
    expect(src.config.specPaths).toContain('tests/**');
    expect(src.governancePaths).toContain(LEGACY_CONFIG_FILE);
  });

  it('keeps failing closed when neither config exists', async () => {
    await expect(loadConfigSources(tmp())).rejects.toThrow(/specode\.yaml|codespec\.yaml/);
  });

  it('reads a codespec-era remediation state and reports the path it used', () => {
    const root = tmp();
    put(root, '.codespec/remediate.json', '{"version":1,"attempts":[]}');
    const r = readStateFileCompat(root, '.specode/remediate.json');
    expect(r.read.kind).toBe('file');
    expect(r.path).toBe('.codespec/remediate.json');
    expect(readStateText(root, '.specode/learn.json')).toBeNull();
  });

  it('fails closed on an unsafe new path instead of reaching for the legacy file', () => {
    const root = tmp();
    put(root, '.specode', 'not a directory marker');
    const r = readStateFileCompat(root, '.specode/remediate.json');
    expect(r.read.kind).toBe('unsafe');
    expect(r.path).toBe('.specode/remediate.json');
  });

  it('keeps posting the legacy status while any codespec-era file remains, including a bare state dir', () => {
    for (const f of [LEGACY_CONFIG_FILE, LEGACY_LOCK_FILE, '.codespec/remediate.json']) {
      const root = tmp();
      expect(hasLegacyArtifacts(root)).toBe(false);
      put(root, f, '{}\n');
      expect(hasLegacyArtifacts(root)).toBe(true);
    }
    const root = tmp();
    mkdirSync(join(root, '.codespec'), { recursive: true });
    expect(hasLegacyArtifacts(root)).toBe(true);
  });

  it('posts codespec/verify alongside specode/verify while only an empty .codespec/ dir remains', async () => {
    const root = tmp();
    mkdirSync(join(root, '.codespec'), { recursive: true });
    const contexts: string[] = [];
    const fetchFn = async (_url: string, init: RequestInit): Promise<Response> => {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as { context?: string }) : {};
      contexts.push(String(body.context));
      return new Response('{}', { status: 201 });
    };
    const sha = 'b'.repeat(40) as CommitSha;
    const input = { exitCode: 0 as const, certifiedSha: sha, verdict: 'pass' as const, tier: 'tier0' as const, violations: 0 };
    const r = await reportVerifyStatus(
      true,
      { owner: 'o', repo: 'r', token: 't' },
      sha,
      input,
      {},
      fetchFn,
      new Warnings({}),
      hasLegacyArtifacts(root),
    );
    expect(r).toBe('posted');
    expect(contexts).toEqual(['specode/verify', 'codespec/verify']);
  });

  it('specode lock writes .specode.lock.json even when its content matches the legacy lock', async () => {
    const root = gitRepo({ [LEGACY_CONFIG_FILE]: 'version: 1\nspecPaths: ["tests/**"]\n', 'tests/a.spec.ts': 'it("a", () => {});\n' });
    expect((await cmdLock({ cwd: root })).error).toBeUndefined();
    // Migrate sideways: the lock the next run compares against is the legacy one.
    renameSync(join(root, '.specode.lock.json'), join(root, LEGACY_LOCK_FILE));
    const second = await cmdLock({ cwd: root });
    expect(second.error).toBeUndefined();
    expect(second.result?.unchanged).toBe(true);
    expect(existsSync(join(root, '.specode.lock.json'))).toBe(true);
    expect((await loadManifestState(root)).status).toBe('ok');
  });
});

describe('legacy config in commands', () => {
  const BOT_THREAD = {
    id: 'T1',
    isResolved: false,
    isOutdated: true,
    comments: { nodes: [{ author: { __typename: 'Bot', login: 'custom-bot' } }] },
  };
  /** Threads list on the first GraphQL call, a successful resolve mutation after. */
  const graphql = () => {
    let calls = 0;
    return vi.fn(async () => {
      calls += 1;
      const body =
        calls === 1
          ? { data: { repository: { pullRequest: { reviewThreads: { nodes: [BOT_THREAD] } } } } }
          : { data: { resolveReviewThread: { thread: { id: 'T1' } } } };
      return new Response(JSON.stringify(body), { status: 200 });
    });
  };

  it('resolve-threads honors factory.botLogins from codespec.yaml', async () => {
    const root = tmp();
    put(root, LEGACY_CONFIG_FILE, 'version: 1\nspecPaths: ["tests/**"]\nfactory:\n  botLogins: ["custom-bot[bot]"]\n');
    const { result, error } = await cmdResolveThreads(
      { cwd: root, repo: 'o/r', pr: '5' },
      { fetchFn: graphql(), env: { GITHUB_TOKEN: 't' } },
    );
    expect(error).toBeUndefined();
    expect(result?.resolved).toEqual(['T1']);
  });

  it('resolve-threads defaults the bot list only when neither config exists', async () => {
    const { result } = await cmdResolveThreads(
      { cwd: tmp(), repo: 'o/r', pr: '5' },
      { fetchFn: graphql(), env: { GITHUB_TOKEN: 't' } },
    );
    expect(result?.resolved).toEqual([]);
    expect(result?.skipped).toBe(1);
  });
  it('takes the output language from codespec.yaml when specode.yaml is absent', async () => {
    const root = tmp();
    put(root, LEGACY_CONFIG_FILE, 'version: 1\nlanguage: ja\n');
    expect(await detectLocale({ cwd: root, env: { LANG: 'en_US.UTF-8' } })).toBe('ja');
    put(root, 'specode.yaml', 'version: 1\nlanguage: en\n');
    expect(await detectLocale({ cwd: root, env: { LANG: 'ja_JP.UTF-8' } })).toBe('en');
  });

  it('a failed ci run posts the legacy status when the legacy artifacts sit in the --config directory', async () => {
    const top = tmp();
    put(top, 'pkg/codespec.yaml', 'version: 1\nspecPaths: ["tests/**"]\nci:\n  commitStatus: true\n');
    const contexts: string[] = [];
    const f = vi.fn(async (_url: string, init?: RequestInit) => {
      const body: unknown = JSON.parse(String(init?.body ?? '{}'));
      if (typeof body === 'object' && body !== null && 'context' in body) contexts.push(String(body.context));
      return new Response('{}', { status: 201 });
    });
    const result = await reportErrorStatus(
      { cwd: top, configPath: 'pkg/codespec.yaml', code: 'CI_FAILED' },
      { owner: 'o', repo: 'r', token: 't' },
      SHA_A as CommitSha,
      {},
      f,
      new Warnings({}),
    );
    expect(result).toBe('posted');
    expect(contexts).toEqual(['specode/verify', LEGACY_VERIFY_STATUS_CONTEXT]);
  });
});

describe('legacy environment', () => {
  it('reads CODESPEC_LLM_* variables when the SPECODE_ names are unset', () => {
    const cfg = resolveLlmConfig({ CODESPEC_LLM_API_KEY: 'k', CODESPEC_LLM_MODEL: 'm', CODESPEC_LLM_BASE_URL: 'https://api.openai.com/v1' });
    expect(cfg).not.toBe('missing_api_key');
    if (typeof cfg !== 'string') {
      expect(cfg.apiKey).toBe('k');
      expect(cfg.model).toBe('m');
    }
  });

  it('honors CODESPEC_LANG when SPECODE_LANG is unset', () => {
    expect(resolveLocale({ CODESPEC_LANG: 'ja' })).toBe('ja');
    expect(resolveLocale({ SPECODE_LANG: 'en', CODESPEC_LANG: 'ja' })).toBe('en');
  });

  it('strips the legacy API key from a child process and honors CODESPEC_PASS_ENV', () => {
    const env = { CODESPEC_LLM_API_KEY: 'secret', CODESPEC_PASS_ENV: 'CODESPEC_LLM_API_KEY', PATH: '/bin' };
    const withPass = childEnv(env);
    expect(withPass['CODESPEC_LLM_API_KEY']).toBe('secret');
    expect(childEnv({ ...env, CODESPEC_PASS_ENV: undefined })['CODESPEC_LLM_API_KEY']).toBeUndefined();
  });
});

describe('legacy Decision Card', () => {
  const CTX: PrContext = { owner: 'o', repo: 'r', prNumber: 7, token: 'tk' };
  const BOT = { user: { login: 'github-actions[bot]' } };
  const LIST = '/repos/o/r/issues/7/comments';
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 });

  it('finds a card posted by codespec so it is updated, not duplicated', async () => {
    const f = vi.fn(async (url: string) => (url.includes(LIST) ? json([{ id: 3, body: `${LEGACY_MARKER}\n## old\n`, ...BOT }]) : json({})));
    const scan = await scanCardComments(CTX, f);
    expect(scan.candidates).toHaveLength(1);
    expect(scan.candidates[0]?.sha).toBe(SHA_A);
  });
});
