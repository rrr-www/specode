/**
 * `diff --git a/X b/Y` path resolution for file blocks without ---/+++ lines
 * (mode-only changes, empty files, binary blobs): a path that itself
 * contains ` b/` must not be cut short, or the file leaves governance checks.
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { parseUnifiedDiff } from '../../src/domain/diff-parser.js';
import { checkGovernanceChanges } from '../../src/domain/governance.js';

const WF = '.github/workflows/x b/y.yml';

function only(diff: string) {
  const files = parseUnifiedDiff(diff).files;
  expect(files).toHaveLength(1);
  return files[0];
}

describe('diff --git line: same path on both sides', () => {
  it('resolves a mode-only change whose path contains " b/"', () => {
    const f = only(`diff --git a/${WF} b/${WF}\nold mode 100644\nnew mode 100755\n`);
    expect(f?.path).toBe(WF);
    expect(f?.status).toBe('modified');
    expect(checkGovernanceChanges([f!.path])).toHaveLength(1);
  });

  it('resolves an added empty file whose path contains " b/"', () => {
    const f = only(`diff --git a/${WF} b/${WF}\nnew file mode 100644\nindex 0000000..e69de29\n`);
    expect(f?.path).toBe(WF);
    expect(f?.status).toBe('added');
  });

  it('resolves a deleted empty file whose path contains " b/"', () => {
    const f = only(`diff --git a/${WF} b/${WF}\ndeleted file mode 100644\nindex e69de29..0000000\n`);
    expect(f?.path).toBe(WF);
    expect(f?.status).toBe('deleted');
  });

  it('resolves paths that repeat " b/" several times', () => {
    const p = 'q b/q b/q';
    expect(only(`diff --git a/${p} b/${p}\nold mode 100644\nnew mode 100755\n`)?.path).toBe(p);
  });

  it('resolves git-quoted paths containing " b/"', () => {
    const f = only('diff --git "a/d/x\\ty b/z.yml" "b/d/x\\ty b/z.yml"\nold mode 100644\nnew mode 100755\n');
    expect(f?.path).toBe('d/x\ty b/z.yml');
  });

  it('prefers the exact git-line path over an ambiguous "Binary files" line', () => {
    const p = 'img and b/q.png';
    const f = only(`diff --git a/${p} b/${p}\nindex 1..2 100644\nBinary files a/${p} and b/${p} differ\n`);
    expect(f?.path).toBe(p);
    expect(f?.isBinary).toBe(true);
  });

  it('PBT: any unquoted path survives a mode-only block unchanged', () => {
    const seg = fc.string({ unit: fc.constantFrom('a', 'b', 'x', ' ', '.', '-'), minLength: 1, maxLength: 6 });
    const path = fc
      .array(seg, { minLength: 1, maxLength: 4 })
      .map((s) => s.join('/'))
      .filter((p) => !p.startsWith('./') && !p.startsWith('"'));
    fc.assert(
      fc.property(path, (p) => {
        const files = parseUnifiedDiff(`diff --git a/${p} b/${p}\nold mode 100644\nnew mode 100755\n`).files;
        return files.length === 1 && files[0]?.path === p;
      }),
    );
  });
});

describe('diff --git line: differing sides', () => {
  it('keeps using the b/ side for a plain differing pair', () => {
    expect(only('diff --git a/old.ts b/new.ts\nindex 1..2 100644\n')?.path).toBe('new.ts');
  });

  it('lets rename lines override whatever the git line suggests', () => {
    const f = only(
      `diff --git a/old b/x.ts b/${WF}\nsimilarity index 100%\nrename from old b/x.ts\nrename to ${WF}\n`,
    );
    expect(f?.status).toBe('renamed');
    expect(f?.path).toBe(WF);
    expect(f?.oldPath).toBe('old b/x.ts');
  });

  it('uses the "copy to" line as the path of a pure copy', () => {
    const f = only(`diff --git a/src b/a.ts b/${WF}\nsimilarity index 100%\ncopy from src b/a.ts\ncopy to ${WF}\n`);
    expect(f?.path).toBe(WF);
  });

  it('fails toward governance when an ambiguous differing pair has a governance candidate', () => {
    // Either (a=x, b=".github/workflows/ci.yml b/y") or (a="x b/.github/workflows/ci.yml", b=y).
    const f = only('diff --git a/x b/.github/workflows/ci.yml b/y\nindex 1..2 100644\n');
    expect(f?.path).toBe('.github/workflows/ci.yml b/y');
    expect(only('diff --git a/x b/specode.yaml\nindex 1..2 100644\n')?.path).toBe('specode.yaml');
    expect(only('diff --git a/x b/y b/specode.yaml\nindex 1..2 100644\n')?.path).toBe('specode.yaml');
  });

  it('still drops a git line without a/ b/ prefixes', () => {
    expect(parseUnifiedDiff('diff --git not-a-path also-not\nindex 1..2 100644\n').files).toHaveLength(0);
  });
});
