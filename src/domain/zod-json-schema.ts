/**
 * zod → JSON Schema (draft 2020-12) conversion for exactly the zod subset
 * specode's own schemas use. The zod schemas stay the single source of
 * truth — the published JSON Schemas are generated, so they cannot drift.
 * Unsupported types throw; adding a zod feature to a published schema
 * without extending this converter fails loudly, never silently. One deliberate
 * exception: a non-JSON-serializable `default` is dropped quietly because
 * `default` is annotation-only in JSON Schema — omitting it cannot change
 * what validates. Pure module.
 */

import { z } from 'zod/v3';

export type JsonSchema = Record<string, unknown>;

export const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

function unsupported(schema: z.ZodType): never {
  const typeName = (schema._def as { typeName?: string }).typeName ?? 'unknown';
  throw new Error(`zod-to-json-schema: unsupported type ${typeName} — extend src/domain/zod-json-schema.ts`);
}

function stringChecks(schema: z.ZodString, out: JsonSchema): void {
  for (const check of schema._def.checks) {
    if (check.kind === 'min') out.minLength = check.value;
    else if (check.kind === 'max') out.maxLength = check.value;
    else if (check.kind === 'regex') out.pattern = check.regex.source;
  }
}

function numberChecks(schema: z.ZodNumber, out: JsonSchema): void {
  for (const check of schema._def.checks) {
    if (check.kind === 'int') out.type = 'integer';
    else if (check.kind === 'min') {
      if (check.inclusive) out.minimum = check.value;
      else out.exclusiveMinimum = check.value;
    } else if (check.kind === 'max') {
      if (check.inclusive) out.maximum = check.value;
      else out.exclusiveMaximum = check.value;
    }
  }
}

/** True when the key may be absent from the input document (optional or defaulted). */
function isOptionalInput(schema: z.ZodType): boolean {
  return schema instanceof z.ZodOptional || schema instanceof z.ZodDefault || schema instanceof z.ZodCatch;
}

function objectSchema(schema: z.ZodObject<z.ZodRawShape, z.UnknownKeysParam>): JsonSchema {
  const out: JsonSchema = { type: 'object' };
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const key of Object.keys(schema.shape).sort()) {
    const inner = schema.shape[key];
    if (inner === undefined) continue;
    properties[key] = convert(inner);
    if (!isOptionalInput(inner)) required.push(key);
  }
  out.properties = properties;
  if (required.length > 0) out.required = required;
  const unknownKeys = schema._def.unknownKeys;
  if (unknownKeys === 'strict') out.additionalProperties = false;
  else if (unknownKeys === 'passthrough') out.additionalProperties = true;
  return out;
}

function convert(schema: z.ZodType): JsonSchema {
  if (schema instanceof z.ZodString) {
    const out: JsonSchema = { type: 'string' };
    stringChecks(schema, out);
    return out;
  }
  if (schema instanceof z.ZodNumber) {
    const out: JsonSchema = { type: 'number' };
    numberChecks(schema, out);
    return out;
  }
  if (schema instanceof z.ZodBoolean) return { type: 'boolean' };
  if (schema instanceof z.ZodEnum) return { enum: [...schema._def.values] };
  if (schema instanceof z.ZodLiteral) return { const: schema._def.value as unknown };
  if (schema instanceof z.ZodArray) {
    const out: JsonSchema = { type: 'array', items: convert(schema.element) };
    if (schema._def.minLength !== null) out.minItems = schema._def.minLength.value;
    if (schema._def.maxLength !== null) out.maxItems = schema._def.maxLength.value;
    return out;
  }
  if (schema instanceof z.ZodObject) return objectSchema(schema as z.ZodObject<z.ZodRawShape, z.UnknownKeysParam>);
  if (schema instanceof z.ZodRecord) return { type: 'object', additionalProperties: convert(schema._def.valueType as z.ZodType) };
  if (schema instanceof z.ZodUnion) return { anyOf: schema._def.options.map((o: z.ZodType) => convert(o)) };
  if (schema instanceof z.ZodOptional) return convert(schema.unwrap());
  if (schema instanceof z.ZodDefault) {
    const out = convert(schema._def.innerType as z.ZodType);
    const fallback = schema._def.defaultValue() as unknown;
    let jsonDefault: unknown;
    try {
      jsonDefault = JSON.parse(JSON.stringify(fallback));
    } catch {
      // Non-serializable defaults are omitted — the key is already optional.
      return out;
    }
    out.default = jsonDefault as unknown;
    return out;
  }
  if (schema instanceof z.ZodNullable) return { anyOf: [convert(schema.unwrap()), { type: 'null' }] };
  if (schema instanceof z.ZodUnknown) return {};
  return unsupported(schema);
}

/** JSON Schema for one published document, with dialect + title header. */
export function toJsonSchemaDocument(root: z.ZodType, title: string): JsonSchema {
  return { $schema: JSON_SCHEMA_DIALECT, title, ...convert(root) };
}
