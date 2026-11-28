/**
 * Seams between adapters and commands:
 *  - the audit review reports which files it actually sent, and `audit`
 *    grounds LLM findings on those only;
 *  - review-thread GraphQL calls classify a header-less secondary rate limit
 *    (403) as rate_limited, like the REST calls;
 *  - every reader of `.specode/*.json` (`check` / `card` / `ci` pipeline
 *    data, the remediation state, `gc`) refuses symlinks and special files,
 *    fails closed and says so with STATE_FILE_UNSAFE.
 * Temp repos and stubbed fetch only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { generateAuditReview } from '../../src/adapters/llm-remediation.js';
import type { LlmAuditResult } from '../../src/adapters/llm-remediation.js';
import { LlmBudget } from '../../src/adapters/llm-transport.js';
import { DEFAULT_LLM_LIMITS } from '../../src/domain/llm-budget.js';
import { GithubApiError } from '../../src/adapters/github-http.js';
import { resolveReviewThread, scanReviewThreads } from '../../src/adapters/github-threads.js';
import { cmdAudit } from '../../src/cli/commands/audit.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdCi } from '../../src/cli/commands/ci.js';
import { cmdGc } from '../../src/cli/commands/gc.js';
import { cmdResolveThreads } from '../../src/cli/commands/resolve-threads.js';
import { loadRemediationState } from '../../src/cli/commands/card.js';
import { toFailure } from '../../src/cli/errors.js';
import { loadEvidence, loadMutationReport, runPipeline } from '../../src/cli/pipeline.js';
import type { UnsafeStateFile } from '../../src/cli/pipeline.js';
import { verifyReportSources } from '../../src/cli/pipeline-io.js';
import { sha256Hex } from '../../src/adapters/fs.js';

const cleanups: string[] = [];
afterEach(() => {
  for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CONFIG = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n';
const HATCH = (name: string): string => `export const ${name}: an${'y'} = 1;\n`;

interface Repo {
  readonly dir: string;
  readonly base: string;
  readonly head: string;
}

/** A repo with a base commit (config) and a head commit (`files`). */
function makeRepo(files: Record<string, string>, config = CONFIG): Repo {
  const dir = mkdtempSync(join(tmpdir(), 'specode-io-handoff-'));
  cleanups.push(dir);
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'specode.yaml'), config);
  writeFileSync(join(dir, '.gitignore'), '.specode/\nstash/\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  const base = git(['rev-parse', 'HEAD']);
  put(dir, files);
  git(['add', '-A']);
  git(['commit', '-qm', 'head']);
  return { dir, base, head: git(['rev-parse', 'HEAD']) };
}

function put(dir: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
}

/** `<dir>/.specode/<name>` as a symlink to a real file inside the root holding `content`. */
function linkState(dir: string, name: string, content: string): void {
  put(dir, { [`stash/${name}`]: content });
  mkdirSync(join(dir, '.specode'), { recursive: true });
  symlinkSync(join(dir, 'stash', name), join(dir, '.specode', name));
}

async function quiet<T>(fn: () => Promise<T>): Promise<{ value: T; stderr: string }> {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const value = await fn();
    return { value, stderr: spy.mock.calls.map((c) => String(c[0])).join('') };
  } finally {
    spy.mockRestore();
  }
}

// ---------- audit: grounded on the files actually sent ----------

describe('generateAuditReview reports the files it sent', () => {
  const ENV = { SPECODE_LLM_API_KEY: 'sk-test', SPECODE_LLM_MODEL: 'gpt-4o-mini', SPECODE_LLM_BASE_URL: 'https://llm.example.test/v1' };
  const reply = (content: string) => async (): Promise<Response> =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  const file = (path: string, chars: number) => ({ path, content: `// ${path}\n${'q'.repeat(chars)}` });
  const v = (f: string) => ({ code: 'ESCAPE_HATCH', file: f, line: 1, message: `bad ${f}` });

  it('lists exactly the files that fit the input cap, in priority order', async () => {
    const files = [file('src/a.ts', 6_000), file('src/big.ts', 6_000), file('src/c.ts', 300)];
    const budget = new LlmBudget({ ...DEFAULT_LLM_LIMITS, maxInputTokensPerCall: 3_000 });
    const r = await generateAuditReview({ violations: files.map((f) => v(f.path)), files }, ENV, { fetchFn: reply('{"findings":[]}'), budget });
    expect(r).toEqual({ status: 'ok', findings: [], sentFiles: ['src/a.ts', 'src/c.ts'] });
  });

  it('lists every file when all of them fit', async () => {
    const files = [file('src/a.ts', 100), file('src/b.ts', 100)];
    const r = await generateAuditReview({ violations: [v('src/b.ts')], files }, ENV, { fetchFn: reply('{"findings":[]}') });
    expect(r).toMatchObject({ status: 'ok', sentFiles: ['src/b.ts', 'src/a.ts'] });
  });
});

describe('specode audit grounds LLM findings on the files that were sent', () => {
  const finding = (f: string, message: string) => ({ file: f, line: 1, severity: 'warn' as const, message, suggestion: '' });
  const review = (sentFiles?: readonly string[]) => async (): Promise<LlmAuditResult> => ({
    status: 'ok',
    findings: [finding('src/a.ts', 'about a'), finding('src/b.ts', 'about b')],
    ...(sentFiles !== undefined ? { sentFiles } : {}),
  });
  const messages = async (repo: Repo, sentFiles?: readonly string[]): Promise<string[]> => {
    const { result } = await cmdAudit({ cwd: repo.dir, base: repo.base }, { auditImpl: review(sentFiles), env: {} });
    return (result?.findings ?? []).map((f) => f.message).filter((m) => m.startsWith('about'));
  };

  it('a finding on a file left out of the prompt is dropped; one on a sent file stays', async () => {
    const repo = makeRepo({ 'src/a.ts': HATCH('a'), 'src/b.ts': HATCH('b') });
    expect(await messages(repo, ['src/a.ts'])).toEqual(['about a']);
    expect(await messages(repo, ['src/b.ts'])).toEqual(['about b']);
    expect(await messages(repo, [])).toEqual([]);
  });

  it('a sent file that was never offered grounds nothing; a reviewer that reports no list keeps every offered file', async () => {
    const repo = makeRepo({ 'src/a.ts': HATCH('a'), 'src/b.ts': HATCH('b') });
    expect(await messages(repo, ['src/a.ts', 'src/ghost.ts', 'specode.yaml'])).toEqual(['about a']);
    expect(await messages(repo)).toEqual(['about a', 'about b']);
  });
});

// ---------- review threads: secondary rate limit without headers ----------

describe('review-thread calls classify a 403 by its body', () => {
  const CTX = { owner: 'o', repo: 'r', prNumber: 5, token: 't' };
  const refuse = (message: string) => async (): Promise<Response> =>
    new Response(JSON.stringify({ message, documentation_url: 'https://docs.github.com/' }), { status: 403 });
  const SECONDARY = 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.';
  const FORK = 'Resource not accessible by integration';
  const caught = async (p: Promise<unknown>): Promise<GithubApiError> => {
    const e: unknown = await p.then(
      () => null,
      (x: unknown) => x,
    );
    if (!(e instanceof GithubApiError)) throw new Error(`expected a GithubApiError, got ${String(e)}`);
    return e;
  };

  it('a header-less secondary rate limit is rate_limited for the scan and for resolve', async () => {
    const scan = await caught(scanReviewThreads(CTX, refuse(SECONDARY)));
    expect(scan).toMatchObject({ kind: 'rate_limited', status: 403 });
    expect(scan.message).toBe('graphql threads failed: HTTP 403 (rate limited)');
    expect(await caught(resolveReviewThread(CTX, 'T1', refuse(SECONDARY)))).toMatchObject({ kind: 'rate_limited', status: 403 });
  });

  it('the fork-PR refusal and a non-JSON body stay forbidden', async () => {
    expect((await caught(scanReviewThreads(CTX, refuse(FORK)))).kind).toBe('forbidden');
    expect((await caught(scanReviewThreads(CTX, async () => new Response('<html>rate limit</html>', { status: 403 })))).kind).toBe('forbidden');
  });

  it('resolve-threads reports it as GITHUB_RATE_LIMITED, not GITHUB_FORBIDDEN', async () => {
    const run = (fetchFn: () => Promise<Response>) =>
      cmdResolveThreads({ cwd: '/nonexistent-specode-dir', repo: 'o/r', pr: '5' }, { fetchFn, env: { GITHUB_TOKEN: 't' } });
    expect(toFailure('resolve-threads', await run(refuse(SECONDARY))).code).toBe('GITHUB_RATE_LIMITED');
    expect(toFailure('resolve-threads', await run(refuse(FORK))).code).toBe('GITHUB_FORBIDDEN');
  });
});

// ---------- state files: read without following links ----------

const evidenceJson = (sha: string): string =>
  JSON.stringify({
    version: 1,
    records: [{ version: 1, kind: 'test', sha, recordedAt: '2026-01-01T00:00:00Z', command: ['npm', 'test'], exitCode: 0, durationMs: 1 }],
  });
const mutationJson = (sha: string): string =>
  JSON.stringify({ version: 1, sha, recordedAt: '2026-01-01T00:00:00Z', score: 1, killed: 0, survived: 0, timeouts: 0, survivors: [] });
const remediateJson = (sha: string): string =>
  JSON.stringify({ version: 1, attempts: [{ sha, signature: 's1', outcome: 'applied', at: 't' }] });
const EVIDENCE = '.specode/evidence.json';
const NEEDS_EVIDENCE = `${CONFIG}evidence:\n  required: [test]\n`;

describe('pipeline state readers never follow a symlink', () => {
  it('a regular evidence file is read; the same content behind a link is not, and is reported', async () => {
    const repo = makeRepo({ 'src/a.ts': 'export const a = 1;\n' });
    put(repo.dir, { [EVIDENCE]: evidenceJson(repo.head) });
    const seen: UnsafeStateFile[] = [];
    expect((await loadEvidence(repo.dir, seen))?.records.map((r) => r.kind)).toEqual(['test']);
    expect(seen).toEqual([]);

    const linked = makeRepo({ 'src/a.ts': 'export const a = 1;\n' });
    linkState(linked.dir, 'evidence.json', evidenceJson(linked.head));
    expect(await loadEvidence(linked.dir, seen)).toBeNull();
    expect(seen).toEqual([{ path: EVIDENCE, reason: `${EVIDENCE} is a symbolic link` }]);
    expect(await loadEvidence(linked.dir)).toBeNull();
  });

  it('a symlinked .specode directory, a directory in place of the file and a missing file', async () => {
    const repo = makeRepo({ 'src/a.ts': 'export const a = 1;\n' });
    const seen: UnsafeStateFile[] = [];
    expect(await loadEvidence(repo.dir, seen)).toBeNull();
    expect(await loadMutationReport(repo.dir, seen)).toBeNull();
    expect(seen).toEqual([]); // absent is not unsafe

    put(repo.dir, { 'stash/evidence.json': evidenceJson(repo.head) });
    symlinkSync(join(repo.dir, 'stash'), join(repo.dir, '.specode'));
    expect(await loadEvidence(repo.dir, seen)).toBeNull();
    expect(seen).toEqual([{ path: EVIDENCE, reason: '.specode is a symbolic link' }]);

    const dirRepo = makeRepo({ 'src/a.ts': 'export const a = 1;\n' });
    mkdirSync(join(dirRepo.dir, '.specode', 'mutation.json'), { recursive: true });
    const seen2: UnsafeStateFile[] = [];
    expect(await loadMutationReport(dirRepo.dir, seen2)).toBeNull();
    expect(seen2).toEqual([{ path: '.specode/mutation.json', reason: '.specode/mutation.json is not a regular file' }]);
  });

  it('a linked mutation report is not read', async () => {
    const repo = makeRepo({ 'src/a.ts': 'export const a = 1;\n' });
    linkState(repo.dir, 'mutation.json', mutationJson(repo.head));
    const seen: UnsafeStateFile[] = [];
    expect(await loadMutationReport(repo.dir, seen)).toBeNull();
    expect(seen.map((u) => u.path)).toEqual(['.specode/mutation.json']);
  });

  it('required evidence behind a link counts as missing (fail closed) and the pipeline names the file', async () => {
    const good = makeRepo({ 'src/a.ts': 'export const a = 1;\n' }, NEEDS_EVIDENCE);
    put(good.dir, { [EVIDENCE]: evidenceJson(good.head) });
    const ok = await runPipeline({ cwd: good.dir, baseRef: good.base });
    expect(ok.evidenceViolations).toEqual([]);
    expect(ok.unsafeStateFiles).toEqual([]);

    const repo = makeRepo({ 'src/a.ts': 'export const a = 1;\n' }, NEEDS_EVIDENCE);
    linkState(repo.dir, 'evidence.json', evidenceJson(repo.head));
    const p = await runPipeline({ cwd: repo.dir, baseRef: repo.base });
    expect(p.evidence).toBeNull();
    expect(p.evidenceViolations.map((x) => x.code)).toEqual(['EVIDENCE_MISSING']);
    expect(p.unsafeStateFiles).toEqual([{ path: EVIDENCE, reason: `${EVIDENCE} is a symbolic link` }]);
  });

  it('check fails on the missing evidence and warns with STATE_FILE_UNSAFE, a Why-free one-line Fix on stderr', async () => {
    const repo = makeRepo({ 'src/a.ts': 'export const a = 1;\n' }, NEEDS_EVIDENCE);
    linkState(repo.dir, 'evidence.json', evidenceJson(repo.head));
    const { value, stderr } = await quiet(() => cmdCheck({ cwd: repo.dir, base: repo.base }));
    expect(value.result?.exitCode).toBe(1);
    expect(value.result?.pipeline.violations.map((x) => x.code)).toEqual(['EVIDENCE_MISSING']);
    expect(stderr).toContain(`warning: STATE_FILE_UNSAFE: ${EVIDENCE} was not read (${EVIDENCE} is a symbolic link)`);
    expect(stderr).toContain(`Fix: Delete ${EVIDENCE}`);
  });

  it('check without required evidence does not look at the state files at all', async () => {
    const repo = makeRepo({ 'src/a.ts': 'export const a = 1;\n' });
    linkState(repo.dir, 'evidence.json', evidenceJson(repo.head));
    linkState(repo.dir, 'mutation.json', mutationJson(repo.head));
    const { value, stderr } = await quiet(() => cmdCheck({ cwd: repo.dir, base: repo.base }));
    expect(value.result?.exitCode).toBe(0);
    expect(value.result?.pipeline.unsafeStateFiles).toEqual([]);
    expect(stderr).not.toContain('STATE_FILE_UNSAFE');
  });
});

describe('remediation state readers never follow a symlink', () => {
  const AUTO = `${CONFIG}remediation:\n  auto: true\n`;

  it('loadRemediationState: absent is empty, a link is corrupt with the reason and none of its attempts', async () => {
    const repo = makeRepo({ 'src/a.ts': HATCH('a') });
    expect(await loadRemediationState(repo.dir)).toEqual({ attempts: [], corrupt: false });
    put(repo.dir, { '.specode/remediate.json': remediateJson(repo.head) });
    expect(await loadRemediationState(repo.dir)).toMatchObject({ corrupt: false, attempts: [{ signature: 's1', outcome: 'applied' }] });

    const linked = makeRepo({ 'src/a.ts': HATCH('a') });
    linkState(linked.dir, 'remediate.json', remediateJson(linked.head));
    expect(await loadRemediationState(linked.dir)).toEqual({
      attempts: [],
      corrupt: true,
      unsafe: '.specode/remediate.json is a symbolic link',
    });
  });

  it('ci: a linked state file cannot keep a failing card silent — it notifies and warns', async () => {
    const repo = makeRepo({ 'f.ts': HATCH('f') }, AUTO);
    const eventPath = `${repo.dir}-ev.json`;
    cleanups.push(eventPath);
    writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: repo.base }, head: { sha: repo.head } } }));
    const fetchFn = async (url: string, init: RequestInit): Promise<Response> => {
      const path = new URL(url).pathname;
      if ((init.method ?? 'GET') === 'GET') return new Response(path.endsWith('/labels') ? '[]' : '[]');
      return new Response(JSON.stringify({ id: 50, user: { login: 'github-actions[bot]' } }), { status: 201 });
    };
    const env = { GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't' };
    const run = async () => (await quiet(() => cmdCi({ cwd: repo.dir }, { env, fetchFn }))).value.result;

    // Control: with a real state file holding an attempt for this commit the loop is in progress.
    put(repo.dir, { '.specode/remediate.json': remediateJson(repo.head) });
    expect(await run()).toMatchObject({ cardState: 'in_progress', warnings: [] });

    rmSync(join(repo.dir, '.specode'), { recursive: true });
    linkState(repo.dir, 'remediate.json', remediateJson(repo.head));
    const r = await run();
    expect(r).toMatchObject({ cardState: 'needs_human', comment: 'created' });
    expect(r?.warnings.map((w) => w.code)).toEqual(['STATE_FILE_UNSAFE', 'REMEDIATION_STATE_INVALID']);
    expect(r?.warnings[0]?.message).toBe('.specode/remediate.json was not read (.specode/remediate.json is a symbolic link)');
    expect(r?.warnings[0]?.fix).toContain('Delete .specode/remediate.json');
  });

  it('ci: linked evidence / mutation reports are reported too, without changing a passing verdict', async () => {
    const repo = makeRepo({ 'f.ts': 'export const f = 1;\n' });
    const eventPath = `${repo.dir}-ev.json`;
    cleanups.push(eventPath);
    writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: repo.base }, head: { sha: repo.head } } }));
    linkState(repo.dir, 'evidence.json', evidenceJson(repo.head));
    linkState(repo.dir, 'mutation.json', mutationJson(repo.head));
    const env = { GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: 'o/r', SPECODE_CI_COMMENT: 'off' };
    const { value } = await quiet(() => cmdCi({ cwd: repo.dir }, { env }));
    expect(value.result).toMatchObject({ verdict: 'pass', exitCode: 0 });
    const unsafe = (value.result?.warnings ?? []).filter((w) => w.code === 'STATE_FILE_UNSAFE').map((w) => w.message);
    expect(unsafe).toEqual([
      '.specode/mutation.json was not read (.specode/mutation.json is a symbolic link)',
      '.specode/evidence.json was not read (.specode/evidence.json is a symbolic link)',
    ]);
  });
});

describe('specode gc never follows a symlinked state file', () => {
  it('reports each linked state file as a stale_state finding and reads none of them', async () => {
    const repo = makeRepo({ 'tests/a.spec.ts': 'it("a", () => {});\n' });
    const other = 'b'.repeat(40);
    linkState(repo.dir, 'remediate.json', remediateJson(other));
    linkState(repo.dir, 'audit.json', JSON.stringify({ version: 1, sha: other, source: 'deterministic', findings: [] }));
    linkState(repo.dir, 'evidence.json', evidenceJson(other).replace('"test"', '"orphan"'));
    linkState(repo.dir, 'mutation.json', mutationJson(other));
    linkState(repo.dir, 'learn.json', '{}');
    const { result, error } = await cmdGc({ cwd: repo.dir });
    expect(error).toBeUndefined();
    const state = (result?.findings ?? []).filter((f) => f.subject.startsWith('.specode/'));
    expect(state.map((f) => [f.code, f.kind, f.subject, f.file])).toEqual(
      ['audit', 'evidence', 'learn', 'mutation', 'remediate'].map((n) => ['GC_ENTROPY', 'stale_state', `.specode/${n}.json`, `.specode/${n}.json`]),
    );
    for (const f of state) {
      expect(f.message).toBe(`${f.subject} was not read (${f.subject} is a symbolic link)`);
      expect(f.why).toContain('symlink');
      expect(f.fix).toBe(`Delete ${f.subject} (and make sure .specode is a real directory, not a link).`);
    }
    // Nothing behind the links was parsed: no attempt count, no stale sha, no orphan record.
    expect(JSON.stringify(result?.findings)).not.toMatch(/attempt\(s\)|certif|orphan/);
    expect(result?.exitCode).toBe(1);
  });

  it('regular state files are still read and judged as before', async () => {
    const repo = makeRepo({ 'tests/a.spec.ts': 'it("a", () => {});\n' });
    put(repo.dir, { '.specode/remediate.json': remediateJson(repo.head) });
    const { result } = await cmdGc({ cwd: repo.dir });
    const rem = (result?.findings ?? []).filter((f) => f.subject === '.specode/remediate.json');
    expect(rem.map((f) => f.message)).toEqual(['1 remediation attempt(s) left unfinished']);
  });
});

// ---------- mutation report `sources`: byte-exact verification ----------

describe('verifyReportSources hashes the raw bytes, like mutate recorded them', () => {
  it('a CRLF source still matches; an edited one drops out', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'specode-verify-'));
    cleanups.push(dir);
    put(dir, { 'src/price.ts': 'export const a = 1;\r\nexport const b = 2;\r\n' });
    const hash = sha256Hex('export const a = 1;\r\nexport const b = 2;\r\n');
    await expect(verifyReportSources(dir, { 'src/price.ts': hash })).resolves.toEqual(new Set(['src/price.ts']));
    put(dir, { 'src/price.ts': 'export const a = 1;\r\nexport const b = 3;\r\n' });
    await expect(verifyReportSources(dir, { 'src/price.ts': hash })).resolves.toEqual(new Set());
  });
});
