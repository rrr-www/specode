/**
 * Output format resolution for machine-readable output. `--json` is the
 * legacy alias for `--format json`; an explicit `--format` always wins.
 * Only `check` accepts `--format` today (validated inside cmdCheck).
 */

export const OUTPUT_FORMATS = ['text', 'json', 'sarif'] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

export function isOutputFormat(value: string): value is OutputFormat {
  return (OUTPUT_FORMATS as readonly string[]).includes(value);
}

/** Precedence: explicit --format (any value) > --json > text. */
export function resolveFormat(options: { json?: string | boolean | undefined; format?: string | boolean | undefined }): OutputFormat {
  const format = options.format;
  if (typeof format === 'string' && isOutputFormat(format)) return format;
  return options.json === true ? 'json' : 'text';
}
