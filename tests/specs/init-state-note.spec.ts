/**
 * `specode init` tells the user up front that `.specode/*.json` state files
 * belong in git: the CI Decision Card reads them from the checkout, so a
 * gitignored or uncommitted state file means deep-path results never reach
 * the card. The note is part of the init text output, in both locales.
 */

import { describe, expect, it } from 'vitest';
import { initView } from '../../src/cli/views-core.js';
import type { InitResult } from '../../src/cli/commands/init.js';

const result: InitResult = {
  mode: 'greenfield',
  configPath: 'specode.yaml',
  written: ['specode.yaml', '.specode.lock.json'],
  skipped: [],
  languages: [],
  specPaths: ['tests/**'],
  warnings: [],
};

describe('init output — .specode state files policy', () => {
  it('English text says to commit .specode/*.json for the CI Decision Card', () => {
    const out = initView.text(result, false, 'en').stdout ?? '';
    expect(out).toContain('.specode/*.json');
    expect(out).toMatch(/commit/i);
    expect(out).toContain('Decision Card');
  });

  it('Japanese text carries the same guidance', () => {
    const out = initView.text(result, false, 'ja').stdout ?? '';
    expect(out).toContain('.specode');
    expect(out).toContain('コミット');
  });
});
