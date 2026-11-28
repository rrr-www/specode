/**
 * Live test counting: tests disabled through the options-object form
 * (`{ skip: … }` / `{ todo: … }`) are not live. Modifier tokens are spelled
 * split so the repo's own scans never trip on this file.
 */
import { describe, expect, it } from 'vitest';
import { countLiveTests } from '../../src/domain/test-count.js';

const SKIP = 'sk' + 'ip';
const count = (...lines: string[]): number => countLiveTests(lines.join('\n'), 'typescript');

describe('countLiveTests: options-object skips', () => {
  it('does not count a test skipped through its options object', () => {
    expect(count(`it('a', { ${SKIP}: true }, () => {});`, "it('b', () => {});")).toBe(1);
    expect(count(`test('a', { timeout: 5, ${SKIP}: 'flaky' }, () => {});`)).toBe(0);
    expect(count(`it('a', { ${SKIP} }, () => {});`)).toBe(0);
    expect(count("it('a', { todo: true }, () => {});")).toBe(0);
  });
  it('handles an options object spread over several lines', () => {
    expect(count("it('a', {", `  ${SKIP}: true,`, '}, () => {});')).toBe(0);
  });
  it('does not count tests inside a suite skipped through its options object', () => {
    expect(
      count(`describe('s', { ${SKIP}: true }, () => {`, "  it('a', () => {});", "  it('b', () => {});", '});', "it('c', () => {});"),
    ).toBe(1);
  });
  it('still counts tests whose options do not disable them', () => {
    expect(count(`it('a', { ${SKIP}: false }, () => {});`)).toBe(1);
    expect(count("it('a', { timeout: 5000, retry: 2 }, () => {});")).toBe(1);
    expect(count("it('a', { only: true }, () => {});")).toBe(1);
  });
  it('still counts tests that merely mention a skip option in their body or title', () => {
    expect(count(`it('a', () => { run({ ${SKIP}: true }); });`)).toBe(1);
    expect(count(`it('uses { ${SKIP}: true }', () => {});`)).toBe(1);
    expect(count(`const opts = { ${SKIP}: true };`, "it('a', () => {});")).toBe(1);
  });
  it('does not count modifier-call variants as live tests', () => {
    expect(count(`it.${SKIP}.call(null, 'a', () => {});`)).toBe(0);
    expect(count(`(it.${SKIP})('a', () => {});`)).toBe(0);
    expect(count(`it.${SKIP}?.('a', () => {});`)).toBe(0);
  });
});
