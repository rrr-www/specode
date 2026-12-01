/**
 * Security audit for src/: no shell-string execution, no eval, no dynamic
 * code, and zero escape hatches in our own source and tests.
 *
 * - child_process: only NAMED `execFile` / `spawn` imports (no namespace,
 *   default, alias, require or dynamic import), every call site passes an
 *   explicit `shell: false`, and no call runs a shell program (`sh -c`).
 * - Escape hatches: the product detector (strings, comments and regex literals
 *   masked) runs over every src/ and tests/ file with NO exemptions; the raw
 *   token scan below additionally covers src/ except the files that store the
 *   signatures as detection data or documentation.
 */

import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { extractImports } from '../../src/domain/boundary.js';
import { normalizeBuiltin } from '../../src/domain/import-resolve.js';
import { callArgs, escapeHatchesIn, findIn, listFiles, maskTs, readSource, ROOT, SRC } from './source-scan.js';
import type { SourceText } from './source-scan.js';

const HARD_SECURITY: readonly { re: RegExp; label: string }[] = [
  { re: /(^|[^\w$.])eval\s*\(/, label: 'eval()' },
  { re: /\bnew\s+Function\s*\(/, label: 'new Function()' },
  { re: /(^|[^\w$.])exec\s*\(/, label: 'exec() (use execFile only)' },
  { re: /shell:\s*true/, label: 'shell: true' },
  { re: /(^|[^\w$.])execSync\s*\(/, label: 'execSync()' },
];

/** Rules over masked code (comments and string/regex literal contents blanked). */
const CODE_SECURITY: readonly { re: RegExp; label: string }[] = [
  { re: /(?<![\w$])eval\b/, label: 'eval (direct, indirect or globalThis.eval)' },
  { re: /(?<![\w$.])(?:new\s+)?Function\s*\(/, label: 'Function constructor' },
  { re: /\bnew\s+Function\b/, label: 'new Function' },
  { re: /(?<![\w$.])(?:exec|execSync|execFileSync|spawnSync|fork)\s*\(/, label: 'exec/execSync/…Sync/fork call' },
  { re: /\.\s*(?:execSync|execFileSync|spawnSync|spawn|fork)\s*\(/, label: 'member child_process call' },
  { re: /(?<![\w$])shell\b(?!\s*:\s*false\b)/, label: 'shell option other than `shell: false`' },
  { re: /(?<![\w$.])createRequire\b/, label: 'createRequire' },
  { re: /\b(?:cp|child_?process|childProcess|proc)\s*\.\s*\w+\s*\(/i, label: 'call on a child_process-like namespace' },
  { re: /\.\s*exec\s*\(\s*`/, label: '.exec(`template`) (shell-string shape)' },
  { re: /(?<![\w$.])import\s*\(\s*(?![\s'"`])/, label: 'dynamic import() of a computed specifier' },
];

/** Raw-text rules (string keys survive here). */
const RAW_SECURITY: readonly { re: RegExp; label: string }[] = [
  { re: /['"`]shell['"`]\s*:/, label: "quoted 'shell' option key" },
  {
    re: /\b(?:execFile|spawn)\w*\s*\(\s*['"`](?:[^'"`]*\/)?(?:sh|bash|zsh|dash|ksh|fish|cmd(?:\.exe)?|powershell|pwsh)['"`]/,
    label: 'execFile/spawn of a shell program',
  },
];

const CHILD_PROCESS_NAMES = new Set(['execFile', 'spawn']);
const NAMED_ONLY = /^\{\s*[\w$]+(?:\s*,\s*[\w$]+)*\s*,?\s*\}$/;
const CHILD_PROCESS_STMT = /import\s+(type\s+)?([^;'"`]*?)\s*from\s*['"`](?:node:)?child_process['"`]/g;

/** child_process import policy violations for one file. */
function childProcessViolations(src: SourceText): string[] {
  const out: string[] = [];
  const refs = extractImports(src.content, 'typescript').filter(
    (r) => normalizeBuiltin(r.specifier) === 'child_process',
  );
  for (const ref of refs) {
    if (ref.kind !== 'import') out.push(`${src.rel}:${ref.line} ${ref.kind} of child_process`);
  }
  const stmts = [...src.content.matchAll(CHILD_PROCESS_STMT)];
  for (const m of stmts) {
    const clause = (m[2] ?? '').trim();
    const names = clause.replace(/[{}\s]/g, '').split(',').filter((n) => n !== '');
    if (m[1] === undefined && (!NAMED_ONLY.test(clause) || !names.every((n) => CHILD_PROCESS_NAMES.has(n)))) {
      out.push(`${src.rel}: child_process import '${clause}' (only named execFile/spawn, no aliases)`);
    }
  }
  for (const ref of extractImports(src.content, 'typescript')) {
    if (normalizeBuiltin(ref.specifier) === 'vm') out.push(`${src.rel}:${ref.line} imports node:vm`);
  }
  const staticRefs = refs.filter((r) => r.kind === 'import').length;
  if (staticRefs > stmts.length) out.push(`${src.rel}: unrecognised child_process import form`);
  return out;
}

/** Every execFile* / spawn call site must pass an explicit `shell: false`. */
function shellFalseViolations(src: SourceText): string[] {
  const out: string[] = [];
  for (const m of src.code.matchAll(/(?<![\w$.])(?:execFile\w*|spawn)\s*\(/g)) {
    const args = callArgs(src.code, m.index + m[0].length - 1);
    if (args === null || !/(?<![\w$])shell\s*:\s*false\b/.test(args)) {
      out.push(`${src.rel}:${src.code.slice(0, m.index).split('\n').length} ${m[0]} without shell: false`);
    }
  }
  return out;
}

/** Every direct `execFile*('git'…)` / `spawn*('git'…)` call needs `shell: false`. */
function gitShellFalseViolations(src: SourceText): string[] {
  const out: string[] = [];
  const re = /(?<![\w$.])(execFile\w*|spawn\w*)\s*\(\s*['"]git['"]/g;
  for (const m of src.content.matchAll(re)) {
    const fn = m[1];
    if (fn === undefined || src.code.slice(m.index, m.index + fn.length) !== fn) continue;
    const open = m.index + m[0].indexOf('(');
    const args = callArgs(src.code, open);
    if (args === null || !/(?<![\w$])shell\s*:\s*false\b/.test(args)) {
      out.push(`${src.rel}:${src.content.slice(0, m.index).split('\n').length} ${fn} without shell: false`);
    }
  }
  return out;
}

const ESCAPE_HATCH_TOKENS: readonly { re: RegExp; label: string }[] = [
  { re: /:\s*any\b/, label: ': any' },
  { re: /\bas\s+any\b/, label: 'as any' },
  { re: /,\s*any\b/, label: ', any' },
  { re: /\bas\s+unknown\s+as\b/, label: 'as unknown as' },
  { re: /@ts-(ignore|expect-error|nocheck)/, label: '@ts-* directive' },
  { re: /eslint-disable/, label: 'eslint-disable' },
  { re: /biome-ignore/, label: 'biome-ignore' },
  { re: /\btype\s*:\s*ignore\b/, label: 'type: ignore' },
  { re: /\bcast\s*\(\s*Any\b/, label: 'cast(Any' },
  { re: /\bnoqa\b/, label: 'noqa' },
  { re: /pylint\s*:\s*disable/, label: 'pylint: disable' },
  { re: /pytest\.mark\.skip\b/, label: 'pytest.mark.skip' },
  { re: /unittest\.skip\b/, label: 'unittest.skip' },
  { re: /pytest\.skip\s*\(/, label: 'pytest.skip(' },
  { re: /\.skip\s*\(/, label: '.skip(' },
  { re: /\.only\s*\(/, label: '.only(' },
  { re: /\b(xit|xdescribe|xtest)\s*\(/, label: 'x-prefix test' },
];

/**
 * Files that store bypass signatures as detection data / documentation; they
 * are exempt from the RAW token scan only — the masked detector still runs.
 * (src/domain/escape-hatch.ts is no longer exempt: its signatures moved to
 * escape-hatch-patterns.ts.)
 */
const TOKEN_CLASS_EXEMPTIONS = new Set([
  'src/domain/escape-hatch-patterns.ts',
  'src/templates/skills/specode-impl.ts',
  // The guardrail block documents the forbidden tokens for other agents.
  'src/domain/agent-instructions.ts',
]);

const srcFiles = listFiles(SRC).map(readSource);

describe('security audit: src/', () => {
  for (const src of srcFiles) {
    const rel = src.rel;

    it(`${rel} has no dangerous execution primitives`, () => {
      for (const { re, label } of HARD_SECURITY) {
        expect(src.content, `${rel} contains ${label}`).not.toMatch(re);
      }
      for (const { re, label } of CODE_SECURITY) {
        expect(findIn(src, re), `${rel} contains ${label}`).toEqual([]);
      }
      for (const { re, label } of RAW_SECURITY) {
        expect(src.content, `${rel} contains ${label}`).not.toMatch(re);
      }
      expect(childProcessViolations(src)).toEqual([]);
      expect(shellFalseViolations(src)).toEqual([]);
    });

    if (!TOKEN_CLASS_EXEMPTIONS.has(rel)) {
      it(`${rel} contains no escape hatches (raw tokens)`, () => {
        for (const { re, label } of ESCAPE_HATCH_TOKENS) {
          expect(src.content, `${rel} contains "${label}"`).not.toMatch(re);
        }
      });
    }
  }

  it('every src file passes the escape-hatch detector (no exemptions)', () => {
    const hits = srcFiles.flatMap(escapeHatchesIn).map((v) => `${v.file}:${v.line} ${v.message}`);
    expect(hits).toEqual([]);
  });

  it("execFile('git', …) call sites exist, so the shell: false check is live", () => {
    const sites = srcFiles.flatMap((s) =>
      [...s.content.matchAll(/(?<![\w$.])execFile\w*\s*\(\s*'git'/g)].map((m) => `${s.rel}@${m.index}`),
    );
    expect(sites.length).toBeGreaterThan(0);
  });
});

describe('security audit: tests/', () => {
  const testFiles = listFiles(join(ROOT, 'tests'), ['tests/fixtures', 'tests/golden/snapshots']).map(readSource);
  it('contains test files', () => {
    expect(testFiles.length).toBeGreaterThan(10);
  });
  it('no test is skipped or focused and no type/lint bypass is used (strings and comments masked)', () => {
    const hits = testFiles.flatMap(escapeHatchesIn).map((v) => `${v.file}:${v.line} ${v.message}`);
    expect(hits).toEqual([]);
  });
  it('every direct git exec call in tests passes shell: false explicitly', () => {
    const hits = testFiles.flatMap(gitShellFalseViolations);
    expect(hits).toEqual([]);
  });
});

// ---------- self-test: the rules above catch the reviewed evasions ----------

function fake(content: string): SourceText {
  return { rel: 'src/adapters/fake.ts' as SourceText['rel'], content, code: maskTs(content) };
}

function insecure(content: string): boolean {
  const src = fake(content);
  return (
    HARD_SECURITY.some(({ re }) => re.test(content)) ||
    CODE_SECURITY.some(({ re }) => findIn(src, re).length > 0) ||
    RAW_SECURITY.some(({ re }) => re.test(content)) ||
    childProcessViolations(src).length > 0 ||
    shellFalseViolations(src).length > 0
  );
}

describe('security rules detect known evasions', () => {
  const evasions = [
    'cp.exec(`git ${ref}`);',
    'child_process.execSync(cmd);',
    "import { exec as run } from 'node:child_process';",
    "import * as cp from 'node:child_process';",
    "import cp from 'child_process';",
    "import { execFile as ef } from 'node:child_process';",
    "const cp = require('child_process');",
    "const cp = await import('node:child_process');",
    "execFile('git', args, { 'shell': true });",
    "execFile('git', args, { shell: '/bin/sh' });",
    "execFile('git', args, { shell });",
    "execFile('git', args, { shell: !0 });",
    "spawn('git', args, { shell: true });",
    'spawnSync(cmd, args);',
    'execFileSync(cmd, args);',
    "execFile('sh', ['-c', cmd], { shell: false });",
    "execFile('/bin/bash', ['-c', cmd], { shell: false });",
    "execFile('git', args);",
    "execFileAsync('git', args, { cwd });",
    'spawn(cmd, args, {\n  cwd,\n});',
    'eval(code);',
    'globalThis.eval(code);',
    '(0, eval)(code);',
    "new Function('return 1');",
    "const f = Function('return 1');",
    "import vm from 'node:vm';",
  ];
  for (const e of evasions) {
    it(`flags: ${e.replace(/\n/g, ' ')}`, () => {
      expect(insecure(e)).toBe(true);
    });
  }
  const clean = [
    "import { execFile } from 'node:child_process';",
    "import { spawn } from 'node:child_process';",
    "const { stdout } = await execFileAsync('git', [...args], {\n  cwd,\n  shell: false,\n});",
    'const child = spawn(cmd, args, { cwd, shell: false, stdio: "pipe" });',
    'const m = re.exec(line);',
    '// the shell option must stay false; see git.ts',
    "const help = 'shell history can leak tokens';",
  ];
  for (const c of clean) {
    it(`allows: ${c.replace(/\n/g, ' ')}`, () => {
      expect(insecure(c)).toBe(false);
    });
  }
  it('the masked detector catches real skip/only usage but not fixture strings', () => {
    const real = fake('it.on' + 'ly("x", () => {});\ndescribe.sk' + 'ip("y", () => {});');
    const fixture = fake("const cases = ['it.on" + "ly(\"x\")', `describe.sk" + "ip(1)`];");
    expect(escapeHatchesIn(real)).toHaveLength(2);
    expect(escapeHatchesIn(fixture)).toHaveLength(0);
  });
});
