/**
 * Japanese catalog for the violations `specode check` reports. Keys are
 * the exact English texts the detectors produce; when one of them changes,
 * tests/specs/i18n-ja.spec.ts fails until the entry here is updated.
 * Pure module. The tables themselves live in i18n-ja-exact.ts and
 * i18n-ja-templates.ts.
 */

import type { Catalog } from './i18n.js';
import { JA_CONFIG_EXACT, JA_CONFIG_TEMPLATES } from './i18n-ja-config.js';
import { JA_DOMAIN_EXACT } from './i18n-ja-exact.js';
import { JA_DOMAIN_TEMPLATES } from './i18n-ja-templates.js';

export const JA_DOMAIN_CATALOG: Catalog = {
  exact: new Map([...JA_DOMAIN_EXACT, ...JA_CONFIG_EXACT]),
  templates: [...JA_DOMAIN_TEMPLATES, ...JA_CONFIG_TEMPLATES],
};
