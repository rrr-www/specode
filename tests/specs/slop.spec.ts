import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseUnifiedDiff } from '../../src/domain/diff-parser.js';
import { detectSlop } from '../../src/domain/slop.js';
import type { SlopOptions } from '../../src/domain/slop.js';
import type { SlopRule } from '../../src/domain/config.js';

const ALL_RULES: readonly SlopRule[] = [
  'debug_leftover',
  'commented_out_code',
  'swallowed_error',
  'duplicate_added_block',
];

const OPTS: SlopOptions = { languages: 'auto', rules: ALL_RULES };

function diffOf(path: string, added: readonly string[], startLine = 1): string {
  const body = added.map((l) => `+${l}`).join('\n');
  return `diff --git a/${path} b/${path}
index 1..2 100644
--- a/${path}
+++ b/${path}
@@ -0,0 +${startLine},${added.length} @@
${body}
`;
}

function diffMulti(files: readonly (readonly [string, readonly string[]])[]): string {
  return files.map(([path, added]) => diffOf(path, added)).join('');
}

function scan(path: string, added: readonly string[], opts = OPTS) {
  return detectSlop(parseUnifiedDiff(diffOf(path, added)), opts);
}

function scanMulti(files: readonly (readonly [string, readonly string[]])[], opts = OPTS) {
  return detectSlop(parseUnifiedDiff(diffMulti(files)), opts);
}

describe('slop: debug_leftover (typescript)', () => {
  it('detects a debugger statement', () => {
    expect(scan('src/a.ts', ['debugger;'])).toHaveLength(1);
  });
  it('detects console.log/debug/trace but not error/warn/info', () => {
    const v = scan('src/a.ts', [
      'console.log("x");',
      'console.debug(y);',
      'console.trace();',
      'console.error("boom");',
      'console.warn("w");',
      'console.info("i");',
    ]);
    expect(v).toHaveLength(3);
    expect(v.every((x) => x.code === 'SLOP')).toBe(true);
  });
  it('does not flag a member named debugger or the text in a string', () => {
    expect(scan('src/a.ts', ['opts.debugger = true;', 'const s = "console.log(1)";'])).toHaveLength(0);
  });
  it('does not flag debug calls inside comments', () => {
    expect(scan('src/a.ts', ['// console.log(x) used to be here'])).toHaveLength(0);
  });
});

describe('slop: debug_leftover (python)', () => {
  it('detects breakpoint, pdb and print', () => {
    const v = scan('pkg/a.py', [
      'breakpoint()',
      'pdb.set_trace()',
      'import pdb',
      'from pdb import set_trace',
      'print("debug", x)',
    ]);
    expect(v).toHaveLength(5);
  });
  it('does not flag pprint, print in comments or strings', () => {
    expect(scan('pkg/a.py', ['x = pprint.pprint(y)', '# print(x) was here', 's = "print(1)"'])).toHaveLength(0);
  });
});

describe('slop: swallowed_error (typescript)', () => {
  it('detects an empty catch block on one line', () => {
    expect(scan('src/a.ts', ['try { go(); } catch (e) {}'])).toHaveLength(1);
    expect(scan('src/a.ts', ['} catch {}'])).toHaveLength(1);
  });
  it('detects a catch whose body closes on the next added line', () => {
    const v = scan('src/a.ts', ['try {', '  go();', '} catch (e) {', '}']);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(3);
  });
  it('detects a catch whose only content is a comment', () => {
    expect(scan('src/a.ts', ['catch (e) { /* nothing to do */ }'])).toHaveLength(1);
  });
  it('detects an empty promise .catch handler', () => {
    expect(scan('src/a.ts', ['p.catch(() => {});', 'p.catch(e => { });'])).toHaveLength(2);
  });
  it('does not flag a catch that handles the error', () => {
    expect(scan('src/a.ts', ['catch (e) { log(e); }', 'catch (e) { throw wrap(e); }'])).toHaveLength(0);
  });
  it('does not flag a non-empty .catch handler', () => {
    expect(scan('src/a.ts', ['p.catch(() => undefined);', 'p.catch((e) => log(e));'])).toHaveLength(0);
  });
});

describe('slop: swallowed_error (python)', () => {
  it('detects except: pass on one line', () => {
    const v = scan('pkg/a.py', ['except: pass', 'except Exception: pass', 'except E: ...']);
    expect(v).toHaveLength(3);
  });
  it('detects except followed by pass on the next added line', () => {
    const v = scan('pkg/a.py', ['try:', '    work()', 'except E:', '    pass']);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(3);
  });
  it('does not flag an except that handles or re-raises', () => {
    const v = scan('pkg/a.py', ['except E: return default', 'except E:', '    raise']);
    expect(v).toHaveLength(0);
  });
});

describe('slop: commented_out_code (typescript)', () => {
  it('detects a single comment line ending in a code delimiter', () => {
    expect(scan('src/a.ts', ['// const x = compute(y);'])).toHaveLength(1);
    expect(scan('src/a.ts', ['// }'])).toHaveLength(1);
    expect(scan('src/a.ts', ['/* const y = 2; */'])).toHaveLength(1);
  });
  it('detects a run of two or more code-like comment lines as one violation', () => {
    const v = scan('src/a.ts', ['// foo(a, b)', '// return result']);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(1);
  });
  it('detects code-like lines inside an added block comment', () => {
    const v = scan('src/a.ts', ['/*', ' * const a = 1;', ' * const b = 2;', ' */']);
    expect(v).toHaveLength(1);
  });
  it('does not flag a single weakly code-like comment', () => {
    expect(scan('src/a.ts', ['// return value'])).toHaveLength(0);
    expect(scan('src/a.ts', ['// x = compute(y)'])).toHaveLength(0);
  });
  it('does not flag prose comments that mention code', () => {
    const v = scan('src/a.ts', [
      '// note: call foo() before returning',
      '// TODO: implement retry(x) later',
      '// returns the computed value',
    ]);
    expect(v).toHaveLength(0);
  });
  it('does not flag a trailing comment on a code line', () => {
    expect(scan('src/a.ts', ['const x = 1; // const y = 2;'])).toHaveLength(0);
  });
  it('does not flag doc comment prose', () => {
    const v = scan('src/a.ts', ['/**', ' * Scans added lines for noise.', ' */']);
    expect(v).toHaveLength(0);
  });
});

describe('slop: commented_out_code (python)', () => {
  it('detects a suite-ending keyword comment and assignment runs', () => {
    expect(scan('pkg/a.py', ['# def helper():'])).toHaveLength(1);
    const v = scan('pkg/a.py', ['# x = compute(y)', '# return x']);
    expect(v).toHaveLength(1);
  });
  it('does not flag a single weak comment or prose', () => {
    expect(scan('pkg/a.py', ['# return the value'])).toHaveLength(0);
    expect(scan('pkg/a.py', ['# note: see compute(y)'])).toHaveLength(0);
  });
});

describe('slop: duplicate_added_block', () => {
  const BLOCK = [
    '  const names = items.map((it) => it.name);',
    '  const tags = names.map((n) => n + "-a");',
    '  const flat = tags.join(",");',
    '  const count = flat.length;',
    '  const half = count / 2;',
    '  return { flat, count, half };',
  ];
  it('detects the same 6+ line block added twice in one file', () => {
    const added = [...BLOCK, '  const x = 1;', ...BLOCK];
    const v = scan('src/a.ts', added);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(8);
    expect(v[0]?.message).toContain('times');
  });
  it('detects a block duplicated across two files', () => {
    const v = scanMulti([
      ['src/a.ts', BLOCK],
      ['src/b.ts', BLOCK],
    ]);
    expect(v).toHaveLength(1);
    expect(v[0]?.file).toBe('src/b.ts');
    expect(v[0]?.line).toBe(1);
  });
  it('reports every later copy when a block is added three times', () => {
    const added = [...BLOCK, '  const y = 2;', ...BLOCK, '  const z = 3;', ...BLOCK];
    const v = scan('src/a.ts', added);
    expect(v.map((x) => x.line)).toEqual([8, 15]);
    expect(v[0]?.message).toContain('3 times');
  });
  it('reports one copy of a longer block even when its windows overlap', () => {
    const longer = [...BLOCK, '  const last = half + 1;'];
    const v = scan('src/a.ts', [...longer, ...longer]);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(8);
  });
  it('does not flag a block shorter than six lines', () => {
    const short = BLOCK.slice(0, 5);
    expect(scan('src/a.ts', [...short, ...short])).toHaveLength(0);
  });
  it('does not flag blocks that differ by one line', () => {
    const other = [...BLOCK.slice(0, 3), '      const tag = it.name + "-a" + i;', ...BLOCK.slice(4)];
    expect(scan('src/a.ts', [...BLOCK, ...other])).toHaveLength(0);
  });
  it('matches blocks whose string literal contents differ', () => {
    const lit = BLOCK.map((l) => l.replace('"-a"', '"-b"'));
    expect(scan('src/a.ts', [...BLOCK, ...lit])).toHaveLength(1);
  });
  it('does not flag blocks whose code differs', () => {
    const variant = BLOCK.map((l) => l.replace('it.name', 'it.title'));
    expect(scan('src/a.ts', [...BLOCK, ...variant])).toHaveLength(0);
  });
  it('does not flag punctuation-only repeats', () => {
    const parens = ['    });', '    });', '    });', '    });', '    });', '    });'];
    expect(scan('src/a.ts', [...parens, ...parens])).toHaveLength(0);
  });
});

describe('slop: swallowed_error tolerates non-code body lines', () => {
  it('detects an empty catch whose only added content is a comment', () => {
    const v = scan('src/a.ts', ['catch (e) {', '  // TODO: handle this later', '}']);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(1);
  });
  it('detects an empty catch across a blank added line', () => {
    expect(scan('src/a.ts', ['catch (e) {', '', '}'])).toHaveLength(1);
  });
  it('detects an except whose only added content is a comment before pass', () => {
    const v = scan('pkg/a.py', ['except E:', '    # TODO: handle', '    pass']);
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(1);
  });
  it('does not flag a handler whose real statement follows a comment', () => {
    expect(scan('src/a.ts', ['catch (e) {', '  // first log, then rethrow', '  log(e);', '  throw e;', '}'])).toHaveLength(0);
    expect(scan('pkg/a.py', ['except E:', '    # fall back', '    return default'])).toHaveLength(0);
  });
});

describe('slop: options & output shape', () => {
  it('produces nothing when the ruleset is empty', () => {
    expect(scan('src/a.ts', ['debugger;'], { ...OPTS, rules: [] })).toHaveLength(0);
  });
  it('respects per-rule filtering', () => {
    const dbgOnly: SlopOptions = { languages: 'auto', rules: ['debug_leftover'] };
    expect(scan('src/a.ts', ['// const x = 1;'], dbgOnly)).toHaveLength(0);
    expect(scan('src/a.ts', ['debugger;'], dbgOnly)).toHaveLength(1);
  });
  it('respects the language filter', () => {
    const tsOnly: SlopOptions = { languages: ['typescript'], rules: ALL_RULES };
    expect(scan('pkg/a.py', ['breakpoint()'], tsOnly)).toHaveLength(0);
    expect(scan('src/a.ts', ['debugger;'], tsOnly)).toHaveLength(1);
  });
  it('skips unsupported extensions and removed lines', () => {
    expect(scan('README.md', ['debugger;'])).toHaveLength(0);
    const d = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,1 +1,0 @@
-debugger;
`;
    expect(detectSlop(parseUnifiedDiff(d), OPTS)).toHaveLength(0);
  });
  it('includes file/line/snippet/why/fix in every violation', () => {
    const v = scan('src/a.ts', ['debugger;']);
    const one = v[0];
    expect(one?.file).toBe('src/a.ts');
    expect(one?.line).toBe(1);
    expect(one?.snippet).toContain('debugger');
    expect(one?.why.length).toBeGreaterThan(0);
    expect(one?.fix.length).toBeGreaterThan(0);
  });
  it('sorts violations by file then line', () => {
    const v = scan('src/a.ts', ['// }', 'const ok = 1;', 'debugger;']);
    expect(v.map((x) => x.line)).toEqual([1, 3]);
  });
  it('a commented-out-code violation names the offending line in its snippet', () => {
    const v = scan('src/a.ts', ['// const x = compute(y);']);
    expect(v[0]?.snippet).toContain('const x = compute(y)');
  });
});

describe('slop: detector invariants (PBT)', () => {
  const line = fc.string({ minLength: 0, maxLength: 80 }).map((s) => s.replace(/[\r\n]/g, ' '));

  it('never throws and returns only SLOP violations with positive lines', () => {
    fc.assert(
      fc.property(fc.array(line, { maxLength: 40 }), fc.constantFrom('src/a.ts', 'src/b.tsx', 'pkg/c.py'), (lines, path) => {
        const out = scan(path, lines);
        expect(out.every((v) => v.code === 'SLOP' && typeof v.line === 'number' && v.line > 0)).toBe(true);
      }),
      { numRuns: 50 },
    );
  });
  it('is deterministic: the same diff yields byte-identical violations', () => {
    fc.assert(
      fc.property(fc.array(line, { maxLength: 40 }), (lines) => {
        const d = parseUnifiedDiff(diffOf('src/a.ts', lines));
        expect(detectSlop(d, OPTS)).toEqual(detectSlop(d, OPTS));
      }),
      { numRuns: 50 },
    );
  });
});

describe('slop: lexer-uncertain lines are run boundaries', () => {
  // A JSX line with more readings than the lexer follows is `uncertain`;
  // slop checks must not judge it, and it splits surrounding runs.
  const UNCERTAIN = '} <a> '.repeat(12).trimEnd();

  it('produces no violation on an uncertain line', () => {
    expect(scan('src/a.tsx', [UNCERTAIN])).toHaveLength(0);
  });
  it('splits a code-like comment run at an uncertain line', () => {
    const v = scan('src/a.tsx', ['// foo(a)', UNCERTAIN, '// bar(b)']);
    expect(v).toHaveLength(0);
  });
  it('splits a duplicate-block run at an uncertain line', () => {
    const BLOCK = [
      '  const names = items.map((it) => it.name);',
      '  const tags = names.map((n) => n + "-a");',
      '  const flat = tags.join(",");',
      '  const count = flat.length;',
      '  const half = count / 2;',
      '  return { flat, count, half };',
    ];
    const v = scan('src/a.tsx', [...BLOCK.slice(0, 3), UNCERTAIN, ...BLOCK.slice(3), ...BLOCK]);
    expect(v).toHaveLength(0);
  });
});
