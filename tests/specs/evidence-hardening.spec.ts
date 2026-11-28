/**
 * Evidence gate hardening:
 *  - a kind named like an Object.prototype member never resolves to an inherited "command";
 *  - `check` reports malformed records (EVIDENCE_INVALID) and still judges the valid ones;
 *  - listing, recording and `check` all judge records against `evidence.commands`;
 *  - a symlinked evidence file is refused before anything runs, and its target is untouched;
 *  - every suggested `specode evidence` command puts the child command after `--` and parses.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evaluateEvidence,
  evaluateEvidenceGate,
  evidenceCommandHint,
  expectedCommandFor,
  parseEvidenceFileDetailed,
  rejectedEvidenceViolations,
} from '../../src/domain/evidence.js';
import type { EvidenceRecord } from '../../src/domain/evidence.js';
import { checkEvidenceRequest } from '../../src/domain/evidence-recording.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { CommitSha } from '../../src/domain/sha-discipline.js';
import { parseCli } from '../../src/cli/args.js';
import { cmdEvidence } from '../../src/cli/commands/evidence.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import type { RunResult, runCommand } from '../../src/adapters/runner.js';

const SHA = 'a'.repeat(40) as CommitSha;
const OTHER = 'b'.repeat(40) as CommitSha;
const PROTO_KINDS = ['constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__'];

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function rec(over: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return { version: 1, kind: 'tests', sha: SHA, recordedAt: 't', command: ['npm', 'test'], exitCode: 0, durationMs: 1, ...over };
}

function ok(): RunResult {
  return { exitCode: 0, timedOut: false, durationMs: 1, stdout: '', stderr: '', termination: 'exit', signal: null };
}

function counting(): { runner: typeof runCommand; calls: () => number } {
  let n = 0;
  return {
    runner: async () => {
      n += 1;
      return ok();
    },
    calls: () => n,
  };
}

/** Committed repo with `specode.yaml` = `yaml`; returns its dir and HEAD. */
function repo(yaml: string): { dir: string; head: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'specode-evh-')));
  dirs.push(dir);
  const git = (args: readonly string[]) => execFileSync('git', [...args], { cwd: dir, shell: false, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 't@t.dev']);
  git(['config', 'user.name', 't']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(dir, 'specode.yaml'), yaml);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { dir, head: git(['rev-parse', 'HEAD']) };
}

function writeEvidence(dir: string, records: readonly unknown[]): string {
  mkdirSync(join(dir, '.specode'), { recursive: true });
  const text = JSON.stringify({ version: 1, records }, null, 2);
  writeFileSync(join(dir, '.specode', 'evidence.json'), text);
  return text;
}

/** POSIX shell words: bare words, '…' quoting and backslash escapes (what shellQuote emits). */
function shellWords(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inWord = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      cur += s.slice(i + 1, end);
      i = end;
      inWord = true;
    } else if (c === '\\') {
      cur += s.charAt(i + 1);
      i += 1;
      inWord = true;
    } else if (c === ' ') {
      if (inWord) out.push(cur);
      cur = '';
      inWord = false;
    } else {
      cur += c;
      inWord = true;
    }
  }
  if (inWord) out.push(cur);
  return out;
}

/** The `specode evidence …` command quoted in a Fix, parsed the way the CLI parses argv. */
function parseHint(fix: string): ReturnType<typeof parseCli> {
  const m = /`(specode evidence [^`]*)`/.exec(fix);
  expect(m, fix).not.toBeNull();
  const words = shellWords(m![1]!);
  expect(words[0]).toBe('specode');
  return parseCli(words.slice(1));
}

describe('B1: kinds named like Object.prototype members', () => {
  it.each(PROTO_KINDS)('%s never resolves to an inherited command', (kind) => {
    expect(expectedCommandFor({ tests: ['npm', 'test'] }, kind)).toBeUndefined();
    const f = { version: 1 as const, records: [rec({ kind })] };
    expect(evaluateEvidence(f, SHA, [kind], { tests: ['npm', 'test'] })).toEqual([]);
    expect(evaluateEvidence(f, SHA, [kind])).toEqual([]);
    expect(checkEvidenceRequest({ kind, argv: ['true'], existing: f, expected: expectedCommandFor({}, kind) })).toBeNull();
  });

  it('an own key is still honoured', () => {
    expect(expectedCommandFor({ constructor: ['make'] }, 'constructor')).toEqual(['make']);
  });

  it('records and lists a `constructor` kind instead of crashing', async () => {
    const { dir } = repo('version: 1\nspecPaths: ["tests/**"]\nevidence:\n  required: ["constructor"]\n  commands:\n    tests: ["npm", "test"]\n');
    const { runner, calls } = counting();
    const recorded = await cmdEvidence({ cwd: dir, kind: 'constructor' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(recorded.error).toBeUndefined();
    expect(recorded.result?.exitCode).toBe(0);
    expect(calls()).toBe(1);
    const listed = await cmdEvidence({ cwd: dir }, []);
    expect(listed.result?.exitCode).toBe(0);
    expect(listed.result?.violations).toEqual([]);
  });
});

describe('B2: check reports malformed records and still judges the valid ones', () => {
  it('evaluateEvidenceGate: rejected records become EVIDENCE_INVALID next to the verdict on the valid ones', () => {
    const text = JSON.stringify({ version: 1, records: [rec({ kind: 'smoke' }), { kind: 'bad', version: 1 }] }, null, 2);
    const parsed = parseEvidenceFileDetailed(text);
    const v = evaluateEvidenceGate(parsed, SHA, { required: ['smoke'] });
    expect(v.map((x) => x.code)).toEqual(['EVIDENCE_INVALID']);
    expect(v[0]!.file).toBe('.specode/evidence.json');
    expect(text.split('\n')[v[0]!.line! - 1]).toContain('"kind": "bad"');
    // The valid record is still evaluated: a stale one is reported too.
    const stale = evaluateEvidenceGate(parsed, OTHER, { required: ['smoke'] });
    expect(stale.map((x) => x.code)).toEqual(['EVIDENCE_INVALID', 'EVIDENCE_STALE']);
    // No gate configured: the file is informational only.
    expect(evaluateEvidenceGate(parsed, SHA, { required: [] })).toEqual([]);
    expect(evaluateEvidenceGate(null, SHA, { required: ['smoke'] }).map((x) => x.code)).toEqual(['EVIDENCE_MISSING']);
  });

  it('PBT: the gate never reports fewer violations than rejected records', () => {
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.constant<unknown>(5), fc.constant<unknown>({ kind: 1 }), fc.constant<unknown>(rec({ kind: 'smoke' }))), { maxLength: 8 }), (records) => {
        const parsed = parseEvidenceFileDetailed(JSON.stringify({ version: 1, records }));
        const v = evaluateEvidenceGate(parsed, SHA, { required: ['smoke'] });
        return v.filter((x) => x.code === 'EVIDENCE_INVALID').length === parsed.rejected.length;
      }),
    );
  });

  it('`check` on a mixed file fails with EVIDENCE_INVALID at the bad record', async () => {
    const { dir, head } = repo('version: 1\nmode: enforce\nspecPaths: ["tests/**"]\nevidence:\n  required: ["smoke"]\n');
    const text = writeEvidence(dir, [rec({ kind: 'smoke', sha: head as CommitSha, command: ['node'] }), { version: 1, kind: 'broken' }]);
    const res = await cmdCheck({ cwd: dir });
    expect(res.error).toBeUndefined();
    const ev = res.result!.pipeline.violations.filter((v) => v.code.startsWith('EVIDENCE'));
    expect(ev.map((v) => v.code)).toEqual(['EVIDENCE_INVALID']);
    expect(ev[0]!.file).toBe('.specode/evidence.json');
    expect(text.split('\n')[ev[0]!.line! - 1]).toContain('"kind": "broken"');
    expect(res.result!.exitCode).toBe(1);
    expect(res.result!.pipeline.evidence?.records.map((r) => r.kind)).toEqual(['smoke']);
  });
});

describe('B3: every path judges records against evidence.commands', () => {
  const YAML = 'version: 1\nmode: enforce\nspecPaths: ["tests/**"]\nevidence:\n  required: ["smoke"]\n  commands:\n    smoke: ["node", "-e", "0"]\n';

  it('an existing passing record of another command fails listing and `check` alike', async () => {
    const { dir, head } = repo(YAML);
    writeEvidence(dir, [rec({ kind: 'smoke', sha: head as CommitSha, command: ['true'] })]);
    const listed = await cmdEvidence({ cwd: dir }, []);
    expect(listed.result?.exitCode).toBe(1);
    expect(listed.result?.violations.map((v) => v.code)).toEqual(['EVIDENCE_COMMAND_MISMATCH']);
    const checked = await cmdCheck({ cwd: dir });
    expect(checked.result!.pipeline.violations.map((v) => v.code)).toContain('EVIDENCE_COMMAND_MISMATCH');
    expect(checked.result!.exitCode).toBe(1);
  });

  it('a mismatched recording runs nothing and leaves the valid record in place', async () => {
    const { dir } = repo(YAML);
    const { runner, calls } = counting();
    expect((await cmdEvidence({ cwd: dir, kind: 'smoke' }, ['node', '-e', '0'], { runCommandImpl: runner })).result?.exitCode).toBe(0);
    const before = readFileSync(join(dir, '.specode', 'evidence.json'), 'utf8');
    const res = await cmdEvidence({ cwd: dir, kind: 'smoke' }, ['true'], { runCommandImpl: runner });
    expect(res.code).toBe('EVIDENCE_COMMAND_MISMATCH');
    expect(calls()).toBe(1);
    expect(readFileSync(join(dir, '.specode', 'evidence.json'), 'utf8')).toBe(before);
    expect((await cmdCheck({ cwd: dir })).result!.pipeline.violations.filter((v) => v.code.startsWith('EVIDENCE'))).toEqual([]);
  });
});

describe('B4: a symlinked evidence file is refused before anything runs', () => {
  it.each(['file', 'directory'])('linked %s: STATE_FILE_UNSAFE, no run, link target unchanged', async (what) => {
    const { dir } = repo('version: 1\nspecPaths: ["tests/**"]\n');
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'specode-evh-target-')));
    dirs.push(outside);
    const victim = join(outside, 'evidence.json');
    const original = '{"version":1,"records":[]}\n// not specode state\n';
    writeFileSync(victim, original);
    if (what === 'file') {
      mkdirSync(join(dir, '.specode'));
      symlinkSync(victim, join(dir, '.specode', 'evidence.json'));
    } else {
      symlinkSync(outside, join(dir, '.specode'));
    }
    const { runner, calls } = counting();
    const res = await cmdEvidence({ cwd: dir, kind: 'smoke' }, ['node', '-e', '0'], { runCommandImpl: runner });
    expect(res.code).toBe('STATE_FILE_UNSAFE');
    expect(res.result).toBeUndefined();
    expect(calls()).toBe(0);
    expect(readFileSync(victim, 'utf8')).toBe(original);
  });
});

describe('B5: suggested `specode evidence` commands parse, with the child command after `--`', () => {
  const cmd = ['sh', '-c', "echo 'it''s ok' && exit 0", '--flag', ''];

  it('Fix hints of the gate, the pre-checks and rejected records', () => {
    const f = { version: 1 as const, records: [rec({ kind: 'failed', exitCode: 1, command: cmd }), rec({ kind: 'stale', sha: OTHER, command: cmd }), rec({ kind: 'wrong', command: ['true'] })] };
    const commands = { missing: cmd, failed: cmd, stale: cmd, wrong: cmd };
    const gate = evaluateEvidence(f, SHA, ['missing', 'failed', 'stale', 'wrong'], commands);
    expect(gate.map((v) => v.code)).toEqual(['EVIDENCE_MISSING', 'EVIDENCE_FAILED', 'EVIDENCE_STALE', 'EVIDENCE_COMMAND_MISMATCH']);
    for (const [i, kind] of ['missing', 'failed', 'stale', 'wrong'].entries()) {
      const parsed = parseHint(gate[i]!.fix);
      expect(parsed.command).toBe('evidence');
      expect(parsed.options['kind']).toBe(kind);
      expect(parsed.positionals).toEqual(cmd);
    }
    const unconfigured = parseHint(evaluateEvidence(null, SHA, ['tests'])[0]!.fix);
    expect(unconfigured.options['kind']).toBe('tests');
    expect(unconfigured.positionals).toEqual(['<command...>']);

    const refusal = checkEvidenceRequest({ kind: 'wrong', argv: ['true'], existing: null, expected: cmd });
    expect(parseHint(refusal!.fix).positionals).toEqual(cmd);

    const rejected = rejectedEvidenceViolations([{ index: 0, kind: '-dash', line: 1, reason: 'x' }, { index: 1, kind: null, line: 1, reason: 'y' }], toPosixPath('.specode/evidence.json'));
    expect(parseHint(rejected[0]!.fix).options['kind']).toBe('-dash');
    expect(parseHint(rejected[1]!.fix).options['kind']).toBe('<kind>');
    expect(parseHint(rejected[1]!.fix).positionals).toEqual(['<command...>']);
  });

  it('half requests of the CLI', async () => {
    const noKind = await cmdEvidence({ cwd: tmpdir() }, ['npm', 'run', 'it works']);
    expect(noKind.failure?.code).toBe('EVIDENCE_KIND_MISSING');
    expect(parseHint(noKind.failure!.fix).positionals).toEqual(['npm', 'run', 'it works']);
    const noCmd = await cmdEvidence({ cwd: tmpdir(), kind: 'tests' }, []);
    expect(parseHint(noCmd.failure!.fix).options['kind']).toBe('tests');
  });

  it('PBT: any kind and argv round-trip through the hint and the CLI parser', () => {
    const word = fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !s.includes('\0'));
    fc.assert(
      fc.property(word, fc.array(fc.string({ maxLength: 12 }), { minLength: 1, maxLength: 6 }), (kind, argv) => {
        const parsed = parseCli(shellWords(evidenceCommandHint(kind, argv)).slice(1));
        expect(parsed.command).toBe('evidence');
        expect(parsed.options['kind']).toBe(kind);
        expect(parsed.positionals).toEqual(argv);
      }),
    );
  });
});
