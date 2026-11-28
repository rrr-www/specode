/**
 * When the checked commit is not the PR head, the Decision Card certifies
 * nothing (`Certified SHA | unverified`), and the SHA_MISMATCH text must say
 * the same thing — never that the card certifies some commit.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cmdCi } from '../../src/cli/commands/ci.js';
import type { FetchFn } from '../../src/adapters/github.js';

const CONFIG = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\ndecisionCard:\n  llm: false\n';

let root: string;
let repo: string;
let base: string;
let head: string;
const git = (args: string[]) => execFileSync('git', args, { cwd: repo, shell: false, encoding: 'utf8' }).trim();

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'specode-sha-card-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(repo, 'specode.yaml'), CONFIG);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  base = git(['rev-parse', 'HEAD']);
  writeFileSync(join(repo, 'f.ts'), 'export const f = 1;\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'f']);
  head = git(['rev-parse', 'HEAD']);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function stub(): { fetchFn: FetchFn; comments: string[] } {
  const comments: string[] = [];
  const fetchFn: FetchFn = async (_url, init) => {
    if (init.method === 'POST') {
      comments.push(String((JSON.parse(String(init.body)) as { body?: unknown }).body));
      return new Response('{"id":1}', { status: 201 });
    }
    return new Response('[]');
  };
  return { fetchFn, comments };
}

describe('cmdCi: SHA_MISMATCH and the posted card agree', () => {
  it('a moved PR head: the card shows the head unverified and the message says nothing is certified', async () => {
    // The checkout is `head`, but the event says the PR head is `base`.
    const ev = join(root, 'ev.json');
    writeFileSync(ev, JSON.stringify({ pull_request: { number: 4, base: { sha: base }, head: { sha: base } } }));
    const { fetchFn, comments } = stub();
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const env = { GITHUB_EVENT_PATH: ev, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't' };
    const { result } = await cmdCi({ cwd: repo, base }, { env, fetchFn }).finally(() => spy.mockRestore());
    expect(result?.certifiedSha).toBeNull();
    const mismatch = result?.violations.find((v) => v.code === 'SHA_MISMATCH');
    expect(mismatch?.message).toBe(
      `Checked commit ${head.slice(0, 7)} is not the commit under review (${base.slice(0, 7)}); nothing is certified`,
    );
    expect(comments).toHaveLength(1);
    const card = comments[0] ?? '';
    expect(card).toContain('| Certified SHA | unverified |');
    expect(card).toContain('| SHA discipline | mismatch');
    expect(card).toContain(mismatch?.message ?? '<missing>');
    expect(card).not.toContain('the card certifies');
  });
});
