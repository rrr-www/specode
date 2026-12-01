/**
 * Spec: `specode schema <name>` — publish machine-readable JSON Schemas.
 * - name is one of config | lock | json; missing or unknown names are a
 *   coded usage failure naming the valid values
 * - the document on stdout is a draft-2020-12 JSON Schema, identical in
 *   text and --json modes (it is itself the machine artifact)
 * - config: properties keys exactly mirror the zod configSchema shape
 *   (drift lock), strict objects set additionalProperties: false, enums
 *   carry the zod values, unions become anyOf, literals become const
 * - lock: files entries keep the sha256 hex pattern; version is const 1
 * - json: the shared --json envelope — version/command/ok/violations
 * - nested optional/defaulted keys never land in `required`
 */

import { describe, expect, it } from 'vitest';
import { cmdSchema, SCHEMA_NAMES } from '../../src/cli/commands/schema.js';
import { schemaView } from '../../src/cli/views-maint.js';
import { configSchema } from '../../src/domain/config-schema.js';

type Json = Record<string, unknown>;

const parse = (text: string): Json => JSON.parse(text) as Json;

async function emit(name: string): Promise<{ code: number; stdout: string }> {
  const res = await cmdSchema({}, [name]);
  if (res.result === undefined) return { code: 2, stdout: res.error ?? '' };
  return { code: schemaView.exitCode(res.result), stdout: schemaView.text(res.result, false).stdout ?? '' };
}

describe('specode schema — positional validation', () => {
  it('the valid names are exactly config, lock and json', () => {
    expect([...SCHEMA_NAMES].sort()).toEqual(['config', 'json', 'lock']);
  });

  it('a missing name is a coded usage failure naming the valid values', async () => {
    const res = await cmdSchema({}, []);
    expect(res.result).toBeUndefined();
    expect(res.error ?? '').toMatch(/config|lock|json/);
  });

  it('an unknown name is a coded usage failure naming the valid values', async () => {
    const res = await cmdSchema({}, ['yaml']);
    expect(res.result).toBeUndefined();
    expect(res.error ?? '').toMatch(/config|lock|json/);
  });
});

describe('specode schema config', () => {
  it('emits a draft-2020-12 JSON Schema object', async () => {
    const { code, stdout } = await emit('config');
    expect(code).toBe(0);
    const doc = parse(stdout);
    expect(doc.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(doc.type).toBe('object');
  });

  it('drift lock: top-level properties exactly mirror the zod configSchema shape', async () => {
    const { stdout } = await emit('config');
    const doc = parse(stdout);
    const keys = Object.keys((doc.properties as Json) ?? {}).sort();
    expect(keys).toEqual(Object.keys(configSchema.shape).sort());
  });

  it('strict objects are closed and enums carry the zod values', async () => {
    const doc = parse((await emit('config')).stdout);
    expect(doc.additionalProperties).toBe(false);
    const mode = (doc.properties as Json).mode as Json;
    expect(mode.enum).toEqual(['observe', 'enforce']);
    const version = (doc.properties as Json).version as Json;
    expect(version.const).toBe(1);
  });

  it('unions become anyOf and nested strict objects are objects', async () => {
    const doc = parse((await emit('config')).stdout);
    const escapeHatches = (doc.properties as Json).escapeHatches as Json;
    const languages = (escapeHatches.properties as Json).languages as Json;
    expect(Array.isArray(languages.anyOf)).toBe(true);
    const riskTiers = (doc.properties as Json).riskTiers as Json;
    expect(riskTiers.type).toBe('object');
    expect((riskTiers.properties as Json).tier2 as Json).toMatchObject({ type: 'array' });
  });

  it('defaulted keys are not required', async () => {
    const doc = parse((await emit('config')).stdout);
    const required = (doc.required as string[]) ?? [];
    expect(required).toContain('version');
    expect(required).not.toContain('mode');
    expect(required).not.toContain('specPaths');
  });
});

describe('specode schema lock', () => {
  it('keeps the sha256 hex pattern and the const version', async () => {
    const doc = parse((await emit('lock')).stdout);
    expect(doc.type).toBe('object');
    const files = (doc.properties as Json).files as Json;
    const entry = files.additionalProperties as Json;
    expect((entry.properties as Json).sha256 as Json).toMatchObject({ type: 'string', pattern: '^[0-9a-f]{64}$' });
    expect((doc.properties as Json).version as Json).toMatchObject({ const: 1 });
  });
});

describe('specode schema json', () => {
  it('describes the shared --json envelope', async () => {
    const doc = parse((await emit('json')).stdout);
    const props = doc.properties as Json;
    for (const key of ['version', 'command', 'ok', 'violations']) expect(props).toHaveProperty(key);
    expect((props.version as Json).const).toBe(1);
    expect((props.violations as Json).type).toBe('array');
  });
});

describe('output modes', () => {
  it('text and --json modes emit the identical document — the schema is the artifact', async () => {
    const res = await cmdSchema({}, ['config']);
    expect(res.result).toBeDefined();
    if (res.result === undefined) return;
    const text = schemaView.text(res.result, false).stdout ?? '';
    expect(schemaView.json(res.result)).toBe(text);
  });
});
