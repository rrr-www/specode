/**
 * `specode schema <name>` — print the JSON Schema (draft 2020-12) for one
 * of specode's machine-readable documents: `config` (specode.yaml), `lock`
 * (.specode.lock.json) or `json` (the shared --json envelope). Schemas are
 * generated from the zod contracts, so they cannot drift from the tool.
 */

import { z } from 'zod/v3';
import { configSchema } from '../../domain/config-schema.js';
import { specLockManifestSchema } from '../../domain/spec-lock.js';
import { toJsonSchemaDocument } from '../../domain/zod-json-schema.js';
import type { JsonSchema } from '../../domain/zod-json-schema.js';
import { envelope } from '../json-schema.js';
import { isSchemaName, SCHEMA_NAMES } from '../args.js';
import type { SchemaName } from '../args.js';
import type { CliFailure } from '../errors.js';

export { SCHEMA_NAMES };
export type { SchemaName };

export interface SchemaResult {
  readonly name: SchemaName;
  readonly document: JsonSchema;
}

const nameFailure = (received: string | undefined): { error: string; failure: CliFailure } => {
  const error = `specode schema needs a document name: ${SCHEMA_NAMES.join(', ')}`;
  return {
    error,
    failure: {
      code: 'USAGE',
      message: received === undefined ? error : `${error} — got ${JSON.stringify(received)}`,
      why: 'The schema is generated per document; without a name there is nothing to print.',
      fix: `Run \`specode schema ${SCHEMA_NAMES[0]}\` (or ${SCHEMA_NAMES.slice(1).join(' / ')}).`,
    },
  };
};

function documentFor(name: SchemaName): JsonSchema {
  if (name === 'config') return toJsonSchemaDocument(configSchema, 'specode.yaml configuration');
  if (name === 'lock') return toJsonSchemaDocument(specLockManifestSchema, '.specode.lock.json manifest');
  return toJsonSchemaDocument(z.object(envelope), 'specode --json envelope (shared base)');
}

export async function cmdSchema(
  _options: Record<string, string | boolean | undefined>,
  positionals: readonly string[],
): Promise<{
  result?: SchemaResult;
  error?: string;
  failure?: CliFailure;
}> {
  const name = positionals[0];
  if (name === undefined || !isSchemaName(name)) return nameFailure(name);
  return { result: { name, document: documentFor(name) } };
}
