import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/domain/config.js';
import { parseConfigWithPresets } from '../../src/domain/presets.js';

const BASE = 'version: 1\nspecPaths: ["tests/**"]\n';

describe('slop config: defaults (Additive-Only)', () => {
  it('absent slop section defaults to auto languages and no rules', () => {
    const res = parseConfig(BASE);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.slop).toEqual({ languages: 'auto', rules: [] });
  });
  it('accepts the documented rules', () => {
    const res = parseConfig(
      `${BASE}slop:\n  rules: [debug_leftover, commented_out_code, swallowed_error, duplicate_added_block]\n`,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.slop.rules).toEqual([
      'debug_leftover',
      'commented_out_code',
      'swallowed_error',
      'duplicate_added_block',
    ]);
  });
  it('accepts a language restriction', () => {
    const res = parseConfig(`${BASE}slop:\n  languages: [python]\n  rules: [debug_leftover]\n`);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.slop.languages).toEqual(['python']);
  });
});

describe('slop config: validation errors carry a slop fix hint', () => {
  it('rejects an unknown rule', () => {
    const res = parseConfig(`${BASE}slop:\n  rules: [bogus_rule]\n`);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.issues.some((i) => i.path.startsWith('slop') && i.fix.includes('slop'))).toBe(true);
  });
  it('rejects an unknown key inside slop (strict)', () => {
    const res = parseConfig(`${BASE}slop:\n  bogus: 1\n`);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.issues.some((i) => i.fix.includes('slop'))).toBe(true);
  });
});

describe('slop config: presets may carry slop', () => {
  it('a file preset may set slop rules; user rules union with preset rules', () => {
    const res = parseConfigWithPresets(
      `${BASE}presets: ["./team.yaml"]\nslop:\n  rules: [swallowed_error]\n`,
      { './team.yaml': 'slop:\n  rules: [debug_leftover]\n' },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.slop.rules).toEqual(['debug_leftover', 'swallowed_error']);
  });
});
