/**
 * Small fixes from the detection review: Python backslash continuations in
 * imports, and the YAML scalar that `learn` proposes for a glob.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { parse as parseYaml } from 'yaml';
import { checkBoundaries, extractImports } from '../../src/domain/boundary.js';
import { analyzeGaps } from '../../src/domain/learn.js';
import type { Incident } from '../../src/domain/learn.js';
import { parseConfig } from '../../src/domain/config.js';
import { toPosixPath } from '../../src/domain/types.js';

describe('python imports: backslash continuation', () => {
  const rule = [{ name: 'domain-pure', from: ['src/domain/**'], forbidImports: ['src/adapters/**'] }];
  const check = (content: string) => checkBoundaries([{ path: toPosixPath('src/domain/x.py'), content }], rule);

  it('sees the members named after a continuation', () => {
    const v = check('from src import \\\n    adapters\n');
    expect(v).toHaveLength(1);
    expect(v[0]?.line).toBe(1);
  });
  it('sees members continued over several lines', () => {
    expect(check('import os\nfrom src import domain, \\\n    utils, \\\n    adapters\n')).toHaveLength(1);
    expect(check('from src \\\n    import adapters\n')).toHaveLength(1);
  });
  it('keeps the line numbers of the imports that follow', () => {
    const refs = extractImports('from a import \\\n    b\nimport c, \\\n    d\nimport e\n', 'python');
    expect(refs.map((r) => [r.specifier, r.line])).toEqual([['a', 1], ['c', 3], ['d', 3], ['e', 5]]);
  });
  it('does not join lines without a continuation, or inside a comment or string', () => {
    expect(check('from src import utils\nadapters = 1\n')).toHaveLength(0);
    expect(check('from src import utils  # \\\nadapters = 1\n')).toHaveLength(0);
    expect(check("x = 'from src import \\\n    adapters'\n")).toHaveLength(0);
  });
});

describe('learn: the proposed YAML scalar reads back as the glob', () => {
  const parsed = parseConfig('version: 1\nspecPaths: ["tests/**"]\n');
  if (!parsed.ok) throw new Error(`config failed: ${parsed.error.message}`);
  const cfg = parsed.value;
  const proposal = (file: string) => {
    const incident: Incident = { kind: 'revert', sha: 'a'.repeat(40), subject: 'Revert "x"', files: [toPosixPath(file)] };
    return analyzeGaps([incident], cfg)[0];
  };
  const scalarOf = (fix: string): string => fix.slice('Add '.length, fix.lastIndexOf(' to riskTiers.tier2'));

  it('quotes a path that carries a double quote', () => {
    const p = proposal('a"b/x.ts');
    expect(p?.fix).toContain(`'a"b/**'`);
    expect(parseYaml(scalarOf(p?.fix ?? ''))).toBe(p?.glob);
  });
  it('handles quotes of both kinds, glob escapes and control characters', () => {
    for (const file of [`a"b'c/x.ts`, "it's/x.ts", 'src/[id]/page.tsx', `"q"/[x]/'y'/z.ts`, 'a\tb/x.ts', 'a\nb/x.ts', '#x/y.ts', ' lead/x.ts', 'a: b/x.ts']) {
      const p = proposal(file);
      expect(parseYaml(scalarOf(p?.fix ?? '')), file).toBe(p?.glob);
    }
  });
  it('PBT: for any path, parsing the proposed scalar as YAML gives back the glob', () => {
    const segment = fc.oneof(fc.string({ minLength: 1, maxLength: 8 }), fc.string({ unit: 'grapheme', minLength: 1, maxLength: 6 }), fc.constantFrom('"', "'", '\\', '[id]', '#', ': ', '{a,b}', '!x', ' ', '\u0085', '﻿', '*'));
    const path = fc.array(segment, { minLength: 1, maxLength: 4 }).map((parts) => parts.join('/'));
    fc.assert(
      fc.property(path, (file) => {
        const p = proposal(file);
        if (p === undefined || p.kind !== 'promote_tier2' || p.fix === undefined) return true;
        return parseYaml(scalarOf(p.fix)) === p.glob;
      }),
      { numRuns: 500 },
    );
  });
});
