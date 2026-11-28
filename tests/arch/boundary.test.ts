/**
 * Architecture boundary enforcement.
 * src/domain/** must stay pure: no adapters/cli imports, no Node builtins,
 * no I/O primitives, no nondeterminism (Date.now, Math.random, …).
 *
 * Import checks use the domain's own import extractor (multi-line statements,
 * side-effect / dynamic / require / template specifiers) plus an allow-list,
 * and keep the legacy text regexes as a second net. Call checks run on code
 * with comments and string/regex literals masked.
 */

import { describe, expect, it } from 'vitest';
import { join, relative } from 'node:path';
import { extractImports, resolveImport } from '../../src/domain/boundary.js';
import { isNodeBuiltin } from '../../src/domain/import-resolve.js';
import { findIn, listFiles, maskTs, readSource, SRC } from './source-scan.js';
import type { SourceText } from './source-scan.js';

const DOMAIN = join(SRC, 'domain');

/** Runtime packages the domain may import (charter: zod, yaml, picomatch). */
const DOMAIN_PACKAGES = new Set(['zod', 'yaml', 'picomatch']);

const FORBIDDEN_IMPORTS = [
  /from\s+['"][^'"]*adapters[^'"]*['"]/,
  /from\s+['"][^'"]*cli[^'"]*['"]/,
  /from\s+['"]node:(fs|child_process|http|https|net|process|os|util|crypto|path|worker_threads)['"]/,
  /from\s+['"](fs|child_process|http|https|net|os|util|crypto|path)['"]/,
  /import\s*\(\s*['"]node:/,
  /require\s*\(\s*['"](node:)?(fs|child_process|http|https|net|os|util|crypto|path)['"]/,
];

const FORBIDDEN_CALLS = [
  { re: /\bDate\.now\s*\(/, label: 'Date.now()' },
  { re: /\bnew\s+Date\s*\(/, label: 'new Date()' },
  { re: /\bMath\.random\s*\(/, label: 'Math.random()' },
  { re: /\bprocess\.(env|cwd|exit|argv)\b/, label: 'process.*' },
  { re: /\bfetch\s*\(/, label: 'fetch()' },
];

/**
 * Masked-code rules (comments, strings, regex literals blanked). Decisions:
 * any reference to `process`, `console`, `globalThis`, `performance` or
 * `crypto` is forbidden in the domain — env, stdout and clocks are I/O and
 * must be injected by the adapters/cli layer.
 */
const FORBIDDEN_CODE: readonly { re: RegExp; label: string }[] = [
  { re: /\bDate\s*\.\s*now\b/, label: 'Date.now (call or reference)' },
  { re: /\bDate\s*\[/, label: "Date['…'] computed access" },
  { re: /\bnew\s+Date\b/, label: 'new Date' },
  { re: /\bMath\s*(?:\.\s*random\b|\[)/, label: 'Math.random / Math[…]' },
  { re: /(?<![\w$.])performance\b/, label: 'performance.*' },
  { re: /(?<![\w$.])crypto\b/, label: 'crypto.* (randomUUID, getRandomValues)' },
  { re: /(?<![\w$.])process\b/, label: 'process.* (env, hrtime, stdout, …)' },
  { re: /(?<![\w$.])console\b/, label: 'console.*' },
  { re: /(?<![\w$.])globalThis\b/, label: 'globalThis' },
  { re: /(?<![\w$.])set(?:Timeout|Interval|Immediate)\b/, label: 'timers' },
  { re: /(?<![\w$.])fetch\b/, label: 'fetch' },
  { re: /(?<![\w$.])require\b/, label: 'require' },
  { re: /(?<![\w$.])import\s*\(/, label: 'dynamic import()' },
  { re: /(?<![\w$.])import\s*\.\s*meta\b/, label: 'import.meta' },
];

function importViolations(src: SourceText): string[] {
  const out: string[] = [];
  for (const ref of extractImports(src.content, 'typescript')) {
    const where = `${src.rel}:${ref.line} '${ref.specifier}'`;
    if (ref.kind === 'dynamic' || ref.kind === 'require') {
      out.push(`${where} (${ref.kind} import)`);
    } else if (ref.specifier.startsWith('.')) {
      const target = resolveImport(src.rel, ref.specifier, 'typescript').repoPath ?? '';
      if (!target.startsWith('src/domain/')) out.push(`${where} (leaves src/domain)`);
    } else if (isNodeBuiltin(ref.specifier)) {
      out.push(`${where} (Node builtin)`);
    } else if (!DOMAIN_PACKAGES.has(ref.specifier.split('/')[0] ?? '')) {
      out.push(`${where} (package outside ${[...DOMAIN_PACKAGES].join(', ')})`);
    }
  }
  return out;
}

/** Import rules of one domain file: the legacy raw-text net plus the extractor-based check. */
function importRuleViolations(src: SourceText): string[] {
  return [
    ...FORBIDDEN_IMPORTS.filter((re) => re.test(src.content)).map((re) => `${src.rel} must not match ${re}`),
    ...importViolations(src),
  ];
}

/** Call rules of one domain file: the legacy raw-text net plus the masked-code rules. */
function callRuleViolations(src: SourceText): string[] {
  return [
    ...FORBIDDEN_CALLS.filter(({ re }) => re.test(src.content)).map(({ label }) => `${src.rel} must not call ${label}`),
    ...FORBIDDEN_CODE.flatMap(({ re, label }) => findIn(src, re).map((m) => `${m} (${label})`)),
  ];
}

const domainFiles = listFiles(DOMAIN);

describe('architecture boundaries', () => {
  it('domain layer contains source files', () => {
    expect(domainFiles.length).toBeGreaterThanOrEqual(3);
  });

  it('declaration files (.d.ts) are scanned like any other source', () => {
    expect(listFiles(SRC).map((f) => relative(SRC, f).split('\\').join('/'))).toContain('types/picomatch.d.ts');
  });

  for (const file of domainFiles) {
    const rel = relative(SRC, file);
    const src = readSource(file);

    it(`${rel} imports nothing forbidden`, () => {
      expect(importRuleViolations(src)).toEqual([]);
    });

    it(`${rel} performs no I/O or nondeterministic calls`, () => {
      expect(callRuleViolations(src)).toEqual([]);
    });
  }

  it('adapters never import cli layer', () => {
    for (const file of listFiles(join(SRC, 'adapters'))) {
      const src = readSource(file);
      expect(src.content, `${src.rel} must not import cli`).not.toMatch(/from\s+['"][^'"]*cli[^'"]*['"]/);
      const cli = extractImports(src.content, 'typescript').filter((r) =>
        (resolveImport(src.rel, r.specifier, 'typescript').repoPath ?? '').startsWith('src/cli/'),
      );
      expect(cli.map((r) => `${src.rel}:${r.line} ${r.specifier}`)).toEqual([]);
    }
  });
});

// ---------- self-test: the rules above catch the reviewed evasions ----------

function fake(content: string, rel = 'src/domain/fake.ts'): SourceText {
  return { rel: rel as SourceText['rel'], content, code: maskTs(content) };
}

/** The exact predicate the per-file tests above assert on. */
const dirty = (content: string) => {
  const src = fake(content);
  return importRuleViolations(src).length + callRuleViolations(src).length;
};

describe('domain purity rules detect known evasions', () => {
  const evasions = [
    "import { readFile } from 'node:fs/promises';",
    "import { readFile } from 'fs/promises';",
    "import 'node:fs';",
    "import {\n  x,\n} from\n  'node:net';",
    "const m = await import('../adapters/x.js');",
    'const m = await import(`node:fs`);',
    "const cp = require('node:child_process');",
    ...['child_process', 'net', 'http', 'https', 'dns', 'readline', 'worker_threads', 'os'].flatMap((m) => [
      `import x from 'node:${m}';`,
      `import x from '${m}';`,
    ]),
    "import { g } from '../adapters/git.js';",
    "import { c } from '../cli/args.js';",
    "import { o } from 'octokit';",
    "const n = Date['now']();",
    'const n = Date.now;',
    'const d = new Date();',
    'const d = new Date;',
    'const t = performance.now();',
    'const u = crypto.randomUUID();',
    'crypto.getRandomValues(buf);',
    'const h = process.hrtime();',
    'process.stdout.write(s);',
    'const e = process.env.X;',
    'console.log(x);',
    'const r = Math["random"]();',
    'setTimeout(f, 1);',
    'const u = import.meta.url;',
  ];
  for (const e of evasions) {
    it(`flags: ${e.replace(/\n/g, ' ')}`, () => {
      expect(dirty(e)).toBeGreaterThan(0);
    });
  }
  const clean = [
    "import { z } from 'zod/v3';",
    "import { parseDocument } from 'yaml';",
    "import picomatch from 'picomatch';",
    "import { at } from './types.js';",
    'const d = parseDate(s); // the clock is forbidden here',
    "const msg = 'console.log is banned';",
    'const re = /process\\.env/;',
    'const processed = inputs.map(processOne);',
  ];
  for (const c of clean) {
    it(`allows: ${c}`, () => {
      expect(dirty(c)).toBe(0);
    });
  }
  // The raw-text second net also reads comments and strings: a call spelled
  // out there is rejected by the real check, so the self-test says so too.
  const rawNet = [
    'const d = parseDate(s); // Date.now() is forbidden here',
    "const msg = 'console.log and process.env are banned';",
  ];
  for (const c of rawNet) {
    it(`flags (raw-text net): ${c}`, () => {
      expect(dirty(c)).toBeGreaterThan(0);
    });
  }
});

// The raw-text net alone would make the cases above pass; the masked rules
// must themselves skip comments and string literals (and still see code).
const maskedHits = (content: string): number => {
  const src = fake(content);
  return FORBIDDEN_CODE.flatMap(({ re }) => findIn(src, re)).length;
};

describe('masked-code rules read code only', () => {
  it('ignore Date.now() inside a comment', () => {
    expect(maskedHits('const d = parseDate(s); // Date.now() is forbidden here')).toBe(0);
    expect(maskedHits('/* Date.now() */ const d = parseDate(s);')).toBe(0);
  });

  it('ignore process.env inside a string literal', () => {
    expect(maskedHits("const msg = 'console.log and process.env are banned';")).toBe(0);
    expect(maskedHits('const msg = `process.env`;')).toBe(0);
  });

  it('still flag the same text as code', () => {
    expect(maskedHits('const d = Date.now();')).toBeGreaterThan(0);
    expect(maskedHits('const e = process.env.X;')).toBeGreaterThan(0);
  });
});
