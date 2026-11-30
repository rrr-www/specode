/**
 * GitHub REST/GraphQL transport — Node built-in fetch only (no Octokit).
 * Every failure (HTTP status, network, timeout, non-JSON body) surfaces as
 * a typed GithubApiError; the bearer token is only ever sent to api.github.com.
 */

import { z } from 'zod/v3';

export const API = 'https://api.github.com';
const MAX_RETRIES = 2;
const TIMEOUT_MS = 15_000;
/** Longest `retry-after` we wait out; a longer one is surfaced as rate-limited at once. */
const RETRY_AFTER_CAP_MS = 5_000;

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export type GithubErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'not_found'
  | 'unprocessable'
  | 'graphql'
  | 'server'
  | 'http'
  | 'network'
  | 'timeout'
  | 'malformed';

export class GithubApiError extends Error {
  readonly status: number;
  readonly kind: GithubErrorKind;
  /** Machine-readable code when the API supplied one (e.g. `GRAPHQL_FORBIDDEN`). */
  readonly code?: string;
  constructor(status: number, message: string, kind: GithubErrorKind = 'http', code?: string) {
    super(message);
    this.name = 'GithubApiError';
    this.status = status;
    this.kind = kind;
    if (code !== undefined) this.code = code;
  }
}

/** 429, or a secondary rate limit: 403 that carries `retry-after`. */
function isThrottled(res: Response): boolean {
  return res.status === 429 || (res.status === 403 && res.headers.has('retry-after'));
}

function isRateLimited(res: Response): boolean {
  return isThrottled(res) || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0');
}

/** `retry-after` in ms (delta-seconds form only), or null. */
function retryAfterMs(res: Response): number | null {
  const raw = res.headers.get('retry-after');
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  return Number(raw.trim()) * 1000;
}

/** Typed error for a non-2xx response, from the status and headers alone. */
function httpError(res: Response, what: string): GithubApiError {
  const s = res.status;
  const kind: GithubErrorKind = isRateLimited(res)
    ? 'rate_limited'
    : s === 401
      ? 'unauthorized'
      : s === 403
        ? 'forbidden'
        : s === 404
          ? 'not_found'
          : s === 422
            ? 'unprocessable'
            : s >= 500
              ? 'server'
              : 'http';
  return new GithubApiError(s, `${what} failed: HTTP ${s}${kind === 'rate_limited' ? ' (rate limited)' : ''}`, kind);
}

const errorBodySchema = z.object({ message: z.string() }).passthrough();
/** Wording of GitHub's primary / secondary rate-limit and abuse-detection refusals. */
const RATE_LIMIT_MESSAGE = /rate limit|abuse|secondary/i;

/**
 * `httpError`, plus the body of a 403 that carries no rate-limit header: a
 * secondary rate limit may omit `retry-after`, and is then only recognisable
 * by its JSON `message`. An unreadable or non-JSON body stays `forbidden`.
 */
export async function httpErrorOf(res: Response, what: string): Promise<GithubApiError> {
  const err = httpError(res, what);
  if (err.kind !== 'forbidden') return err;
  let value: unknown;
  try {
    value = JSON.parse(await res.text());
  } catch {
    return err;
  }
  const body = errorBodySchema.safeParse(value);
  if (!body.success || !RATE_LIMIT_MESSAGE.test(body.data.message)) return err;
  return new GithubApiError(res.status, `${what} failed: HTTP ${res.status} (rate limited)`, 'rate_limited');
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Resolve an API path or an api.github.com URL (from a Link header) to a URL. */
function toApiUrl(pathOrUrl: string): string {
  if (pathOrUrl.startsWith('/')) return `${API}${pathOrUrl}`;
  if (pathOrUrl.startsWith(`${API}/`)) return pathOrUrl;
  throw new GithubApiError(0, `refusing to send credentials to ${pathOrUrl.slice(0, 80)}`, 'malformed');
}

function transportError(e: unknown): GithubApiError {
  const name = e instanceof Error ? e.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new GithubApiError(0, `request timed out after ${TIMEOUT_MS / 1000}s`, 'timeout');
  }
  return new GithubApiError(0, `network error: ${e instanceof Error ? e.message : String(e)}`, 'network');
}

export interface GhFetchOptions {
  /**
   * Whether re-sending the request is safe. Defaults to true for every
   * method but POST. A non-idempotent request is re-sent only after a
   * throttle response (the server did not process it) — never after a 5xx
   * or a network error, where it may already have taken effect.
   */
  readonly idempotent?: boolean;
}

export async function ghFetch(
  ctx: { token: string },
  pathOrUrl: string,
  init: RequestInit,
  fetchFn: FetchFn,
  opts: GhFetchOptions = {},
): Promise<Response> {
  const url = toApiUrl(pathOrUrl);
  const idempotent = opts.idempotent ?? (init.method ?? 'GET').toUpperCase() !== 'POST';
  let last: GithubApiError = new GithubApiError(0, 'no attempt made', 'network');
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res: Response;
    try {
      res = await fetchFn(url, {
        ...init,
        // Never follow a redirect: the bearer token must not leak to a target host.
        redirect: 'manual',
        signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${ctx.token}`,
          'x-github-api-version': '2022-11-28',
          'user-agent': 'specode-cli',
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
      });
    } catch (e) {
      last = transportError(e);
      if (last.kind === 'timeout') throw last; // 15s already spent — do not triple it
      if (!idempotent) throw last; // the request may have landed — never re-send blindly
      if (attempt < MAX_RETRIES) await sleep(250 * 2 ** attempt);
      continue;
    }
    if (attempt === MAX_RETRIES) return res;
    if (isThrottled(res)) {
      const wait = retryAfterMs(res);
      if (wait !== null && wait > RETRY_AFTER_CAP_MS) return res; // do not block the CLI or hammer the API
      await sleep(wait ?? 250 * 2 ** attempt);
      continue;
    }
    if (res.status >= 500 && idempotent) {
      await sleep(250 * 2 ** attempt);
      continue;
    }
    return res;
  }
  throw last;
}

/**
 * Parse a JSON body and validate it. A body that cannot be read is a
 * 'timeout' / 'network' GithubApiError; one that is not the expected JSON
 * is 'malformed'.
 */
export async function readJson<S extends z.ZodType>(res: Response, schema: S, what: string): Promise<z.infer<S>> {
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    throw transportError(e);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new GithubApiError(res.status, `malformed ${what}: body is not JSON`, 'malformed');
  }
  const r = schema.safeParse(value);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new GithubApiError(res.status, `malformed ${what}: ${first?.message ?? 'invalid shape'}`, 'malformed');
  }
  return r.data;
}

/** `rel="next"` target of a Link header (validated later by toApiUrl), or null. */
export function nextLink(res: Response): string | null {
  const link = res.headers.get('link');
  if (link === null) return null;
  for (const part of link.split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (m?.[1] !== undefined) return toApiUrl(m[1]);
  }
  return null;
}

/**
 * GET every page of a REST list endpoint (Link-header pagination), up to
 * `maxPages`. `complete` is false when the cap stopped the walk early.
 */
export async function getAllPages<S extends z.ZodType<readonly unknown[]>>(
  ctx: { token: string },
  path: string,
  schema: S,
  what: string,
  fetchFn: FetchFn,
  maxPages: number,
): Promise<{ items: z.infer<S>[number][]; complete: boolean }> {
  const items: z.infer<S>[number][] = [];
  let next: string | null = path;
  for (let page = 0; page < maxPages && next !== null; page++) {
    const res = await ghFetch(ctx, next, { method: 'GET' }, fetchFn);
    if (!res.ok) throw await httpErrorOf(res, `list ${what}`);
    items.push(...(await readJson(res, schema, `${what} response`)));
    next = nextLink(res);
  }
  return { items, complete: next === null };
}
