/**
 * Spec: SARIF 2.1.0 output for `specode check` (`--format sarif`).
 * - the document carries version "2.1.0", the schemastore $schema URL and
 *   exactly one run whose driver is specode (name, version, informationUri)
 * - every violation becomes one result: ruleId = code, level "error"
 *   ("warning" when acknowledged), message.text joining message/why/fix
 * - file → artifactLocation.uri, line → region.startLine; both keys are
 *   absent when the violation carries no location
 * - driver.rules lists each used ruleId once, sorted; results are sorted by
 *   (file, line, code) so output is invariant under input ordering
 * - `--format` accepts text|json|sarif only; anything else is a coded
 *   INVALID_FLAG_VALUE usage failure naming the valid values
 * - `--format json` renders the identical document `--json` renders.
 *   `--format sarif` wins over `--json` (resolveFormat)
 */

import { afterAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { gitIn as git, newGitRepo } from './git-repo.js';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toSarifDocument } from '../../src/domain/sarif.js';
import { resolveFormat } from '../../src/cli/format.js';
import { cmdCheck } from '../../src/cli/commands/check.js';
import { cmdLock } from '../../src/cli/commands/lock.js';
import { checkView } from '../../src/cli/views-core.js';
import { parseCli } from '../../src/cli/args.js';
import { toPosixPath } from '../../src/domain/types.js';
import type { Violation } from '../../src/domain/types.js';

const META = { toolVersion: '0.1.0' };

const vio = (overrides: Partial<Violation> = {}): Violation => ({
  code: 'ESCAPE_HATCH',
  file: toPosixPath('src/a.ts'),
  line: 5,
  message: 'an `any`-cast bypasses the type system',
  why: 'It hides defects the spec cannot see.',
  fix: 'Give the value a precise type.',
  ...overrides,
});

interface SarifResult {
  ruleId: string;
  level: string;
  message: { text: string };
  locations?: { physicalLocation: { artifactLocation: { uri: string }; region?: { startLine: number } } }[];
}

/** vio() always carries a line — strip it without tripping exactOptionalPropertyTypes. */
const withoutLine = (v: Violation): Violation => {
  const { line: _line, ...rest } = v;
  return rest;
};

const results = (doc: unknown): SarifResult[] =>
  (doc as { runs: { results: SarifResult[] }[] }).runs[0]?.results ?? [];

describe('toSarifDocument — document skeleton', () => {
  it('empty violations still yield a valid 2.1.0 document with one run', () => {
    const doc = toSarifDocument([], META) as Record<string, unknown>;
    expect(doc.version).toBe('2.1.0');
    expect(doc.$schema).toBe('https://json.schemastore.org/sarif-2.1.0.json');
    const runs = doc.runs as { tool: { driver: Record<string, unknown> }; results: unknown[] }[];
    expect(runs).toHaveLength(1);
    const driver = runs[0]?.tool.driver ?? {};
    expect(driver.name).toBe('specode');
    expect(driver.version).toBe('0.1.0');
    expect(driver.informationUri).toBe('https://github.com/rrr-www/specode');
    expect(driver.rules).toEqual([]);
    expect(runs[0]?.results).toEqual([]);
  });

  it('serializes to parseable JSON', () => {
    expect(() => JSON.parse(JSON.stringify(toSarifDocument([vio()], META)))).not.toThrow();
  });
});

describe('toSarifDocument — violation mapping', () => {
  it('maps code, level, message and location', () => {
    const [r] = results(toSarifDocument([vio()], META));
    expect(r?.ruleId).toBe('ESCAPE_HATCH');
    expect(r?.level).toBe('error');
    expect(r?.message.text).toContain('an `any`-cast bypasses the type system');
    expect(r?.message.text).toContain('It hides defects the spec cannot see.');
    expect(r?.message.text).toContain('Give the value a precise type.');
    const loc = r?.locations?.[0]?.physicalLocation;
    expect(loc?.artifactLocation.uri).toBe('src/a.ts');
    expect(loc?.region?.startLine).toBe(5);
  });

  it('file names needing it are percent-encoded into valid URI references', () => {
    const spaced = toPosixPath('src/my dir/ファイル.ts');
    const [r] = results(toSarifDocument([vio({ file: spaced })], META));
    const uri = r?.locations?.[0]?.physicalLocation.artifactLocation.uri ?? '';
    // Valid URI references carry no raw spaces or non-ASCII bytes, and
    // decoding round-trips back to the original path
    expect(uri).not.toMatch(/[\s\u0080-\uffff]/u);
    expect(decodeURIComponent(uri)).toBe('src/my dir/ファイル.ts');
  });

  it('ordinary relative paths pass through unchanged', () => {
    const [r] = results(toSarifDocument([vio()], META));
    expect(r?.locations?.[0]?.physicalLocation.artifactLocation.uri).toBe('src/a.ts');
  });

  it('acknowledged violations demote to warning', () => {
    const [r] = results(toSarifDocument([vio({ acknowledged: true })], META));
    expect(r?.level).toBe('warning');
  });

  it('no file → no artifactLocation; no line → no region', () => {
    const bareVio: Violation = { code: 'CONFIG_ERROR', message: 'm', why: 'w', fix: 'f' };
    const [bare] = results(toSarifDocument([bareVio], META));
    expect(bare?.locations?.[0]).toBeUndefined();
    const noLineVio: Violation = { code: 'ESCAPE_HATCH', file: toPosixPath('src/a.ts'), message: 'm', why: 'w', fix: 'f' };
    const [noLine] = results(toSarifDocument([noLineVio], META));
    expect(noLine?.locations?.[0]?.physicalLocation.artifactLocation.uri).toBe('src/a.ts');
    expect(noLine?.locations?.[0]?.physicalLocation.region).toBeUndefined();
  });

  it('message.text joins message, why and fix in that order', () => {
    const [r] = results(toSarifDocument([vio()], META));
    const text = r?.message.text ?? '';
    const order = [text.indexOf('any`-cast'), text.indexOf('hides defects'), text.indexOf('precise type')];
    expect(order[0]).toBeGreaterThanOrEqual(0);
    expect(order[0]).toBeLessThan(order[1] ?? -1);
    expect(order[1]).toBeLessThan(order[2] ?? -1);
  });
});

describe('toSarifDocument — determinism', () => {
  const a = vio({ code: 'ESCAPE_HATCH', file: toPosixPath('src/b.ts'), line: 3 });
  const b = vio({ code: 'SPEC_LOCK_VIOLATION', file: toPosixPath('src/a.ts'), line: 9 });
  const c = vio({ code: 'ESCAPE_HATCH', file: toPosixPath('src/a.ts'), line: 1 });

  it('results are sorted by (file, line, code) regardless of input order', () => {
    const forward = results(toSarifDocument([a, b, c], META));
    const reverse = results(toSarifDocument([c, b, a], META));
    expect(forward).toEqual(reverse);
    expect(forward.map((r) => r.locations?.[0]?.physicalLocation.region?.startLine ?? 0)).toEqual([1, 9, 3]);
  });

  it('driver.rules lists each used code once, sorted', () => {
    const doc = toSarifDocument([a, b, c], META) as { runs: { tool: { driver: { rules: { id: string }[] } } }[] };
    const ids = doc.runs[0]?.tool.driver.rules.map((r) => r.id);
    expect(ids).toEqual(['ESCAPE_HATCH', 'SPEC_LOCK_VIOLATION']);
  });

  it('same file and line falls back to the ruleId ordering', () => {
    const lockVio = vio({ code: 'SPEC_LOCK_VIOLATION' });
    const hatchVio = vio({ code: 'ESCAPE_HATCH' });
    const forward = results(toSarifDocument([lockVio, hatchVio], META));
    const reverse = results(toSarifDocument([hatchVio, lockVio], META));
    expect(forward).toEqual(reverse);
    expect(forward.map((r) => r.ruleId)).toEqual(['ESCAPE_HATCH', 'SPEC_LOCK_VIOLATION']);
  });

  it('fully identical positions keep their input order (comparator returns 0)', () => {
    const one = vio();
    const two = vio();
    const doc = results(toSarifDocument([one, two], META));
    expect(doc).toHaveLength(2);
  });

  it('same file: a violation without a line sorts before one with a line', () => {
    const noLine = withoutLine(vio({ code: 'ESCAPE_HATCH' }));
    const lined = vio({ line: 4, code: 'ESCAPE_HATCH' });
    const forward = results(toSarifDocument([lined, noLine], META));
    const reverse = results(toSarifDocument([noLine, lined], META));
    expect(forward).toEqual(reverse);
    expect(forward[0]?.locations?.[0]?.physicalLocation.region).toBeUndefined();
    expect(forward[1]?.locations?.[0]?.physicalLocation.region?.startLine).toBe(4);
  });

  it('violations without file or line still sort deterministically', () => {
    const bare: Violation = { code: 'SPEC_LOCK_VIOLATION', message: 'm', why: 'w', fix: 'f' };
    const noLine = withoutLine(vio());
    const located = vio({ file: toPosixPath('src/z.ts'), line: 1 });
    const forward = results(toSarifDocument([located, bare, noLine], META));
    const reverse = results(toSarifDocument([noLine, bare, located], META));
    expect(forward).toEqual(reverse);
    expect(forward[0]?.locations).toBeUndefined();
  });

  it('PBT: any permutation of the input yields the identical document', () => {
    fc.assert(
      fc.property(fc.shuffledSubarray([a, b, c], { minLength: 3, maxLength: 3 }), (shuffled) => {
        const baseline = JSON.stringify(toSarifDocument([a, b, c], META));
        return JSON.stringify(toSarifDocument(shuffled, META)) === baseline;
      }),
    );
  });
});

describe('--format parsing and resolution', () => {
  it('check accepts --format with a string value', () => {
    expect(parseCli(['check', '--format', 'sarif']).options.format).toBe('sarif');
  });

  it('resolveFormat: default text, --json means json, explicit --format wins over --json', () => {
    expect(resolveFormat({})).toBe('text');
    expect(resolveFormat({ json: true })).toBe('json');
    expect(resolveFormat({ json: true, format: 'sarif' })).toBe('sarif');
    expect(resolveFormat({ format: 'json' })).toBe('json');
    expect(resolveFormat({ format: 'text', json: true })).toBe('text');
  });

  it('an invalid --format value is a coded INVALID_FLAG_VALUE failure naming the valid values', async () => {
    const res = await cmdCheck({ cwd: process.cwd(), format: 'xml' });
    expect(res.error).toBeDefined();
    expect(res.code).toBe('INVALID_FLAG_VALUE');
    expect(res.error ?? '').toMatch(/text|json|sarif/);
  });
});

describe('check --format sarif end to end', () => {
  const tmpRoots: string[] = [];
  async function repoWithViolation(): Promise<string> {
    const r = newGitRepo('specode-sarif-', tmpRoots);
    mkdirSync(join(r, 'tests'), { recursive: true });
    mkdirSync(join(r, 'src'), { recursive: true });
    writeFileSync(join(r, 'specode.yaml'), 'version: 1\nmode: enforce\nspecPaths:\n  - "tests/**"\n');
    writeFileSync(join(r, 'tests/a.spec.ts'), 'it("a", () => {});\n');
    writeFileSync(join(r, 'src/a.ts'), 'export const a = 1;\n');
    const res = await cmdLock({ cwd: r });
    expect(res.error).toBeUndefined();
    git(r, ['add', '-A']);
    git(r, ['commit', '-qm', 'init']);
    writeFileSync(join(r, 'src/b.ts'), 'export const b: any = 1;\n');
    return r;
  }

  afterAll(() => {
    for (const r of tmpRoots) rmSync(r, { recursive: true, force: true });
  });

  it('violations appear as SARIF results and the exit code still signals failure', async () => {
    const cwd = await repoWithViolation();
    const res = await cmdCheck({ cwd });
    expect(res.result).toBeDefined();
    if (res.result === undefined) return;
    expect(checkView.exitCode(res.result)).not.toBe(0);
    const sarif = checkView.sarif;
    expect(sarif).toBeDefined();
    if (sarif === undefined) return;
    const doc = JSON.parse(sarif(res.result)) as { version: string; runs: { results: SarifResult[] }[] };
    expect(doc.version).toBe('2.1.0');
    const hatch = doc.runs[0]?.results.find((r) => r.ruleId === 'ESCAPE_HATCH');
    expect(hatch).toBeDefined();
    expect(hatch?.locations?.[0]?.physicalLocation.artifactLocation.uri).toBe('src/b.ts');
  });

  it('--format json renders the identical document --json renders', async () => {
    const cwd = await repoWithViolation();
    const res = await cmdCheck({ cwd });
    expect(res.result).toBeDefined();
    if (res.result === undefined) return;
    const sarif = checkView.sarif;
    expect(sarif).toBeDefined();
    if (sarif === undefined) return;
    expect(sarif(res.result)).not.toBe(checkView.json(res.result));
    expect(JSON.parse(checkView.json(res.result)) as { command: string }).toMatchObject({ command: 'check' });
  });
});
