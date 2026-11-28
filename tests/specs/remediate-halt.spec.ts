/**
 * The auto-remediation loop can end without a single LLM call: every
 * remaining violation sits on a file it may never edit (a locked spec, the
 * config, a workflow). That used to leave no trace, so with
 * `remediation.auto: true` a PR without a card stayed "in progress" forever
 * and nobody was told to step in. The loop now writes a halt record bound to
 * the commit and the violation signature (never an attempt: the breaker does
 * not count it), and `specode ci` reads it as "needs a human".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { haltCoversSignature, haltFor, remediationHaltSchema } from '../../src/domain/remediation-halt.js';
import type { RemediationHalt } from '../../src/domain/remediation-halt.js';
import { decideNext, parseRemediationState, violationSignature } from '../../src/domain/remediation.js';
import type { RemediationAttempt } from '../../src/domain/remediation.js';
import { classifyCardState, loopStatus } from '../../src/domain/card-notify.js';
import type { LoopContext } from '../../src/domain/card-notify.js';
import { parseCommitSha } from '../../src/domain/sha-discipline.js';
import { cmdRemediate } from '../../src/cli/commands/remediate.js';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { CiResult } from '../../src/cli/commands/ci.js';
import { haltApplies } from '../../src/cli/commands/remediate-state.js';
import { isAncestorOfHead } from '../../src/adapters/git-merge-base.js';
import type { FetchFn } from '../../src/adapters/github.js';
import type { LlmFixResult } from '../../src/adapters/llm-remediation.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const halt = (over: Partial<RemediationHalt> = {}): RemediationHalt => ({ sha: A, signature: 'sig', reason: 'nothing_editable', at: 't0', ...over });

describe('halt record (domain)', () => {
  it('haltFor keeps the record of the same commit and signature, and replaces any other', () => {
    const first = haltFor(undefined, A, 'sig', 't0');
    expect(first).toEqual(halt());
    expect(haltFor(first, A, 'sig', 't1')).toBe(first);
    expect(haltFor(first, B, 'sig', 't1')).toEqual(halt({ sha: B, at: 't1' }));
    expect(haltFor(first, A, 'other', 't1')).toEqual(halt({ signature: 'other', at: 't1' }));
  });

  it('haltFor keeps a record whose commit HEAD descends from (the pushed state file), never one of another reason', () => {
    const first = haltFor(undefined, A, 'sig', 't0');
    expect(haltFor(first, B, 'sig', 't1', { previousOnHistory: true })).toBe(first);
    expect(haltFor(first, B, 'other', 't1', { previousOnHistory: true })).toEqual(halt({ sha: B, signature: 'other', at: 't1' }));
    const budget = haltFor(first, A, 'sig', 't1', { reason: 'budget_exhausted' });
    expect(budget).toEqual(halt({ reason: 'budget_exhausted', at: 't1' }));
    expect(haltFor(budget, B, 'sig', 't2', { reason: 'budget_exhausted', previousOnHistory: true })).toBe(budget);
  });

  it('PBT: haltFor reuses the previous record exactly when signature and reason match and its commit is HEAD or on its history', () => {
    const reason = fc.constantFrom<RemediationHalt['reason']>('nothing_editable', 'budget_exhausted');
    const prevArb = fc.option(fc.record({ sha: fc.constantFrom(A, B), signature: fc.constantFrom('s1', 's2'), reason, at: fc.constant('t0') }), { nil: undefined });
    fc.assert(
      fc.property(prevArb, fc.constantFrom(A, B), fc.constantFrom('s1', 's2'), reason, fc.boolean(), (prev, sha, sig, r, onHistory) => {
        const next = haltFor(prev, sha, sig, 't1', { reason: r, previousOnHistory: onHistory });
        const reuse = prev !== undefined && prev.signature === sig && prev.reason === r && (prev.sha === sha || onHistory);
        expect(next === prev).toBe(reuse);
        if (!reuse) expect(next).toEqual({ sha, signature: sig, reason: r, at: 't1' });
        expect(remediationHaltSchema.safeParse(next).success).toBe(true);
      }),
    );
  });

  it('haltCoversSignature: only the signature the loop stopped on', () => {
    expect(haltCoversSignature(halt(), 'sig')).toBe(true);
    expect(haltCoversSignature(halt(), 'changed')).toBe(false);
    expect(haltCoversSignature(undefined, 'sig')).toBe(false);
  });

  it('the state file accepts an optional halt and stays valid without one (additive)', () => {
    expect(parseRemediationState(JSON.stringify({ version: 1, attempts: [] }))).toEqual({ version: 1, attempts: [] });
    expect(parseRemediationState(JSON.stringify({ version: 1, attempts: [], halt: halt() }))?.halt).toEqual(halt());
    const budget = halt({ reason: 'budget_exhausted' });
    expect(parseRemediationState(JSON.stringify({ version: 1, attempts: [], halt: budget }))?.halt).toEqual(budget);
  });

  it('a malformed halt makes the state invalid (fail closed), never "no halt"', () => {
    for (const bad of [{ ...halt(), reason: 'gave_up' }, { ...halt(), sha: 'HEAD' }, { ...halt(), signature: '' }, { ...halt(), extra: 1 }, 'yes']) {
      expect(parseRemediationState(JSON.stringify({ version: 1, attempts: [], halt: bad }))).toBeNull();
    }
    expect(remediationHaltSchema.safeParse(halt({ sha: 'c'.repeat(64) })).success).toBe(true);
  });
});

const shaOf = (s: string) => {
  const sha = parseCommitSha(s);
  if (sha === null) throw new Error('bad sha');
  return sha;
};
const attempt = (outcome: RemediationAttempt['outcome'], signature = 'old'): RemediationAttempt => ({ sha: A, signature, outcome, at: 't' });
const ctx = (over: Partial<LoopContext>): LoopContext => ({
  auto: true,
  attempts: [],
  shas: [shaOf(A)],
  currentSignature: 'now',
  maxAttempts: 3,
  stateCorrupt: false,
  previousFailedSameCommit: false,
  ...over,
});

describe('loopStatus with a halt record', () => {
  it('auto: true — a card-less PR whose loop halted is no longer in progress', () => {
    expect(loopStatus(ctx({}))).toBe('in_progress');
    expect(loopStatus(ctx({ halted: true }))).toBe('halted');
    expect(classifyCardState('fail', loopStatus(ctx({ halted: true })) === 'in_progress')).toBe('needs_human');
  });

  it('auto: false — a fix was applied, then nothing editable was left: not in progress', () => {
    const attempts = [attempt('applied')];
    expect(loopStatus(ctx({ auto: false, attempts }))).toBe('in_progress');
    expect(loopStatus(ctx({ auto: false, attempts, halted: true }))).toBe('idle');
  });

  it('a corrupt state file still wins: it cannot be trusted to carry a halt', () => {
    expect(loopStatus(ctx({ stateCorrupt: true, halted: true }))).toBe('corrupt');
  });

  it('PBT: halted is never in_progress, and never changes what the breaker decides', () => {
    const outcome = fc.constantFrom<RemediationAttempt['outcome']>('applied', 'no_fix', 'stuck', 'rejected', 'not_applied');
    const attempts = fc.array(fc.record({ sha: fc.constantFrom(A, B), signature: fc.constantFrom('s1', 'now'), outcome, at: fc.constant('t') }), { maxLength: 5 });
    fc.assert(
      fc.property(fc.boolean(), attempts, fc.boolean(), fc.boolean(), fc.integer({ min: 1, max: 4 }), (auto, list, corrupt, prevFailed, max) => {
        const base = ctx({ auto, attempts: list, stateCorrupt: corrupt, previousFailedSameCommit: prevFailed, maxAttempts: max });
        expect(loopStatus({ ...base, halted: true })).not.toBe('in_progress');
        // `halted: false` and an absent field are the same thing.
        expect(loopStatus({ ...base, halted: false })).toBe(loopStatus(base));
      }),
    );
  });

  it('PBT: a state file with a halt reads as the same attempts and breaker decision as one without', () => {
    const outcome = fc.constantFrom<RemediationAttempt['outcome']>('applied', 'no_fix', 'stuck', 'rejected', 'not_applied');
    const attempts = fc.array(fc.record({ sha: fc.constantFrom(A, B), signature: fc.constantFrom('s1', 'now'), outcome, at: fc.constant('t') }), { maxLength: 6 });
    const haltArb = fc.record({
      sha: fc.constantFrom(A, B),
      signature: fc.constantFrom('s1', 'now'),
      reason: fc.constantFrom<RemediationHalt['reason']>('nothing_editable', 'budget_exhausted'),
      at: fc.constant('t'),
    });
    fc.assert(
      fc.property(attempts, haltArb, fc.constantFrom('s1', 'now', 'other'), fc.integer({ min: 1, max: 4 }), (list, h, sig, max) => {
        const without = parseRemediationState(JSON.stringify({ version: 1, attempts: list }));
        const withHalt = parseRemediationState(JSON.stringify({ version: 1, attempts: list, halt: h }));
        expect(without).not.toBeNull();
        expect(withHalt?.halt).toEqual(h);
        // The record is not an attempt: the breaker's input and decision are untouched by it.
        expect(withHalt?.attempts).toEqual(without?.attempts);
        expect(decideNext(withHalt?.attempts ?? [], sig, max)).toBe(decideNext(without?.attempts ?? [], sig, max));
      }),
    );
  });
});

// ---------- end to end: first failure → the loop halts → re-verification ----------

const CONFIG =
  'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\nremediation:\n  auto: true\ndecisionCard:\n  llm: false\n';
const HATCH = `it("a", () => { const v = 1 as an${'y'}; });\n`;

describe('ci → remediate (nothing editable) → ci, on a PR without a card', () => {
  const cleanups: string[] = [];
  afterEach(() => {
    for (const d of cleanups.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  /** A PR whose only violation is inside a spec file: the loop may neither show nor edit it. */
  function makePr() {
    const repo = mkdtempSync(join(tmpdir(), 'specode-halt-'));
    const eventPath = `${repo}-ev.json`;
    cleanups.push(repo, eventPath);
    const git = (args: readonly string[]): string => execFileSync('git', [...args], { cwd: repo, shell: false, encoding: 'utf8' }).trim();
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.email', 't@t.dev']);
    git(['config', 'user.name', 't']);
    git(['config', 'commit.gpgsign', 'false']);
    mkdirSync(join(repo, 'tests'));
    writeFileSync(join(repo, 'specode.yaml'), CONFIG);
    writeFileSync(join(repo, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    const base = git(['rev-parse', 'HEAD']);
    git(['checkout', '-q', '-b', 'pr']);
    writeFileSync(join(repo, 'tests', 'a.spec.ts'), HATCH);
    git(['add', '-A']);
    git(['commit', '-qm', 'feat: change the spec']);
    const head = git(['rev-parse', 'HEAD']);
    const statePath = join(repo, '.specode', 'remediate.json');
    const readState = () => parseRemediationState(readFileSync(statePath, 'utf8'));
    let llmCalls = 0;
    const fixer = async (): Promise<LlmFixResult> => ((llmCalls += 1), { status: 'ok', edits: [] });
    const remediate = () => cmdRemediate({ cwd: repo, base }, { generateFixesImpl: fixer });

    /** `specode ci` on a PR with no Decision Card; counts the comments the run creates. */
    async function ci(headSha: string): Promise<{ result: CiResult; created: number }> {
      writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: headSha } } }));
      let created = 0;
      const fetchFn: FetchFn = async (url, init) => {
        if ((init.method ?? 'GET') === 'POST' && url.includes('/comments')) {
          created += 1;
          return new Response('{"id":1}', { status: 201 });
        }
        return new Response('[]');
      };
      const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        const { result } = await cmdCi({ cwd: repo }, { env: { GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't' }, fetchFn });
        if (result === undefined) throw new Error('no result');
        return { result, created };
      } finally {
        spy.mockRestore();
      }
    }
    /** What the workflow's push step does when only the state file changed. */
    const pushState = (): string => {
      git(['add', '-f', '.specode/remediate.json']);
      git(['commit', '-qm', 'fix: apply specode remediate patch']);
      return git(['rev-parse', 'HEAD']);
    };
    return { repo, git, base, head, statePath, readState, remediate, ci, pushState, llmCalls: () => llmCalls };
  }

  it('first failure is withheld, the loop halts, re-verification notifies, also after the record is pushed', async () => {
    const pr = makePr();
    // 1. First failure: the card is withheld for the loop.
    const first = await pr.ci(pr.head);
    expect(first.result).toMatchObject({ exitCode: 1, cardState: 'in_progress', commentAction: 'suppressed' });
    expect(first.created).toBe(0);

    // 2. The loop halts without an LLM call or an attempt, and records why.
    const { result } = await pr.remediate();
    expect(result).toMatchObject({ status: 'stuck', exitCode: 1, attempts: [] });
    expect(pr.llmCalls()).toBe(0);
    const state = pr.readState();
    expect(state?.attempts).toEqual([]);
    const active = result?.violations.filter((v) => v.code !== 'REMEDIATION_STUCK') ?? [];
    expect(state?.halt).toMatchObject({ sha: pr.head, reason: 'nothing_editable', signature: violationSignature(active) });

    // 3. Re-verification in the same work tree posts the needs-human card.
    const again = await pr.ci(pr.head);
    expect(again.result).toMatchObject({ exitCode: 1, cardState: 'needs_human', commentAction: 'created' });
    expect(again.created).toBe(1);

    // 4. The state file committed on top (the workflow push) still reads as halted.
    const pushed = pr.pushState();
    expect(await isAncestorOfHead(pr.repo, pr.head)).toBe(true);
    const posted = await pr.ci(pushed);
    expect(posted.result).toMatchObject({ cardState: 'needs_human', commentAction: 'created' });
    expect(posted.created).toBe(1);
  });

  it('a second halt on the same commit keeps the record and still grants no LLM call', async () => {
    const pr = makePr();
    await pr.remediate();
    const before = readFileSync(pr.statePath, 'utf8');
    await pr.remediate();
    expect(readFileSync(pr.statePath, 'utf8')).toBe(before);
    expect(pr.llmCalls()).toBe(0);
  });

  it('a re-run on the pushed halt record keeps it, so the workflow has nothing to push (no push loop)', async () => {
    const pr = makePr();
    await pr.remediate();
    pr.pushState();
    // `synchronize` re-runs the loop on the pushed commit: the record stays bound to the commit it was written for.
    const rerun = await pr.remediate();
    expect(rerun.result).toMatchObject({ status: 'stuck', attempts: [] });
    expect(pr.git(['status', '--porcelain', '--ignored', '--', '.specode'])).toBe('');
    expect(pr.git(['status', '--porcelain'])).toBe('');
    expect(pr.readState()?.halt?.sha).toBe(pr.head);
    expect(pr.llmCalls()).toBe(0);
  });

  it('a halt for other violations, or for a commit HEAD does not descend from, is ignored', async () => {
    const pr = makePr();
    await pr.remediate();
    const now = pr.pushState();
    const good = pr.readState()?.halt;
    expect(good).toBeDefined();
    if (good === undefined) return;
    expect(await haltApplies(pr.repo, good, [now], good.signature)).toBe(true);
    expect(await haltApplies(pr.repo, good, [now], 'v2:9:changed')).toBe(false);
    expect(await haltApplies(pr.repo, { ...good, sha: B }, [now], good.signature)).toBe(false);
    expect(await haltApplies(pr.repo, { ...good, sha: B }, [B], good.signature)).toBe(true);
    expect(await haltApplies(pr.repo, undefined, [now], good.signature)).toBe(false);
    expect(await isAncestorOfHead(pr.repo, 'HEAD')).toBe(false);

    // In `ci`: a record from an unrelated commit leaves the card withheld for the loop.
    writeFileSync(pr.statePath, `${JSON.stringify({ version: 1, attempts: [], halt: { ...good, sha: B } }, null, 2)}\n`);
    const { result, created } = await pr.ci(now);
    expect(result).toMatchObject({ cardState: 'in_progress', commentAction: 'suppressed' });
    expect(created).toBe(0);

    // In `remediate`: such a record is replaced by one bound to HEAD.
    await pr.remediate();
    expect(pr.readState()?.halt).toMatchObject({ sha: now, signature: good.signature, reason: 'nothing_editable' });
  });

  it('once the violations are gone the state (and the halt) is reset', async () => {
    const pr = makePr();
    await pr.remediate();
    expect(pr.readState()?.halt).toBeDefined();
    writeFileSync(join(pr.repo, 'tests', 'a.spec.ts'), 'it("a", () => {});\n');
    const { result } = await pr.remediate();
    expect(result?.status).toBe('clean');
    expect(pr.readState()).toEqual({ version: 1, attempts: [] });
  });
});
