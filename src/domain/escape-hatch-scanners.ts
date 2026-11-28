/**
 * Line masking for escape-hatch detection, import extraction and mutation:
 * separates code regions from string/regex literals and comments so patterns
 * never fire inside literals. Comment text is returned per segment (without
 * markers) so directive patterns can be anchored to comment start.
 * Barrel over the per-language maskers. Pure module.
 */

export type { LineParts } from './scan-text.js';
export { scanTsLine } from './ts-scanner.js';
export type { TsState } from './ts-scanner.js';
export { scanPyLine } from './py-scanner.js';
export type { PyState } from './py-scanner.js';
