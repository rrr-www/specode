/**
 * Coded CLI failures for deep-path commands (mutate, evidence): machine code,
 * POSIX `path:line`, Why, and a single-action Fix — the shape `index.ts`
 * already prints for `{ error, issues }` results.
 */

import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { RunResult } from '../../adapters/runner.js';

export interface CodedIssue {
  readonly path: string;
  readonly message: string;
  readonly fix: string;
}

export interface CodedFailure {
  readonly code: string;
  readonly error: string;
  readonly issues: readonly CodedIssue[];
}

export function codedFailure(
  code: string,
  message: string,
  location: string,
  why: string,
  fix: string,
): CodedFailure {
  return { code, error: `${code}: ${message}`, issues: [{ path: location, message: `Why: ${why}`, fix }] };
}

/**
 * `specode.yaml:<line>` of `key` inside the top-level `section` (POSIX,
 * relative to cwd). Falls back to the section line, then line 1.
 */
export function configKeyLocation(
  cwd: string,
  configPath: string | undefined,
  section: string,
  key: string,
): string {
  const abs = resolve(cwd, configPath ?? 'specode.yaml');
  const rel = relative(cwd, abs).split('\\').join('/');
  let lines: string[] = [];
  try {
    lines = readFileSync(abs, 'utf8').split('\n');
  } catch {
    return `${rel}:1`;
  }
  const sectionIdx = lines.findIndex((l) => new RegExp(`^${section}\\s*:`).test(l));
  if (sectionIdx < 0) return `${rel}:1`;
  const keyRe = new RegExp(`^\\s+${key}\\s*:`);
  for (let i = sectionIdx + 1; i < lines.length; i++) {
    const l = lines[i] ?? '';
    if (/^\S/.test(l)) break;
    if (keyRe.test(l)) return `${rel}:${i + 1}`;
  }
  return `${rel}:${sectionIdx + 1}`;
}

/** One-line description of how a run ended, plus the stderr tail. */
export function describeRun(res: RunResult): string {
  const how =
    res.termination === 'exit'
      ? `exited ${res.exitCode ?? '?'}`
      : res.termination === 'spawn_error'
        ? `could not be started (${res.spawnError ?? 'spawn error'})`
        : res.termination === 'signal'
          ? `was killed by ${res.signal ?? 'a signal'}`
          : res.termination === 'max_buffer'
            ? 'exceeded the output buffer and was killed'
            : `timed out after ${res.durationMs}ms`;
  const tail = res.stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 300);
  return tail === '' ? how : `${how} — stderr: ${tail}`;
}
