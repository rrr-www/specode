/**
 * Spec: zod → JSON Schema conversion (src/domain/zod-json-schema.ts).
 * - the converter covers exactly the zod subset specode's own schemas use:
 *   bounded numbers, enums, literals, unions, nullable, unknown, defaults
 * - non-inclusive bounds map to exclusiveMinimum/exclusiveMaximum
 * - nullable becomes anyOf with a null type arm; unknown becomes the empty schema
 * - serializable defaults land in `default`; non-serializable defaults are
 *   omitted (the key is already optional, so the schema stays correct)
 * - unsupported types throw — adding a zod feature to a published schema
 *   without extending the converter fails loudly, never silently
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod/v3';
import { toJsonSchemaDocument } from '../../src/domain/zod-json-schema.js';
import type { JsonSchema } from '../../src/domain/zod-json-schema.js';

const convert = (schema: z.ZodType): JsonSchema => toJsonSchemaDocument(schema, 'test');

describe('zod-json-schema — number bounds', () => {
  it('inclusive bounds use minimum/maximum, non-inclusive use exclusiveMinimum/exclusiveMaximum', () => {
    const doc = convert(z.number().gt(0).lt(10));
    expect(doc.exclusiveMinimum).toBe(0);
    expect(doc.exclusiveMaximum).toBe(10);
    expect(doc.minimum).toBeUndefined();
    expect(doc.maximum).toBeUndefined();
    const inclusive = convert(z.number().gte(0).lte(10));
    expect(inclusive.minimum).toBe(0);
    expect(inclusive.maximum).toBe(10);
  });

  it('int yields the integer type and string checks map to their JSON Schema keywords', () => {
    expect(convert(z.number().int()).type).toBe('integer');
    const s = convert(z.string().min(2).max(5).regex(/^a+$/));
    expect(s.minLength).toBe(2);
    expect(s.maxLength).toBe(5);
    expect(s.pattern).toBe('^a+$');
  });
});

describe('zod-json-schema — composite types', () => {
  it('nullable becomes anyOf with a null type arm', () => {
    const doc = convert(z.string().nullable());
    expect(doc.anyOf).toEqual([{ type: 'string' }, { type: 'null' }]);
  });

  it('unknown becomes the empty schema (anything validates)', () => {
    const doc = convert(z.unknown());
    expect(doc.type).toBeUndefined();
    expect(Object.keys(doc)).toEqual(['$schema', 'title']);
  });

  it('arrays carry min/max items when bounded', () => {
    const doc = convert(z.array(z.string()).min(1).max(3));
    expect(doc.minItems).toBe(1);
    expect(doc.maxItems).toBe(3);
  });
});

describe('zod-json-schema — defaults', () => {
  it('serializable defaults land in default', () => {
    expect(convert(z.string().default('x')).default).toBe('x');
    expect(convert(z.number().default(0)).default).toBe(0);
  });

  it('non-serializable defaults are omitted — the key is already optional', () => {
    const doc = convert(z.unknown().default(Symbol('unserializable')));
    expect('default' in doc).toBe(false);
  });
});

describe('zod-json-schema — unsupported types fail loudly', () => {
  it('a zod type outside the subset throws naming the type', () => {
    expect(() => convert(z.date())).toThrow(/unsupported type/i);
    expect(() => convert(z.date())).toThrow(/extend src\/domain\/zod-json-schema\.ts/);
  });
});
