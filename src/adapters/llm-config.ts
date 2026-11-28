/**
 * LLM provider settings from the environment. Empty / whitespace values count
 * as unset (CI `${{ vars.X }}` expands to '' when X is undefined). A key is
 * never paired with a host that belongs to a different provider.
 */

export type LlmProvider = 'openai' | 'anthropic';

export interface LlmConfig {
  readonly apiKey: string;
  readonly model: string;
  /** Normalised: no trailing slash; Anthropic bases carry no trailing `/v1`. */
  readonly baseUrl: string;
  readonly provider: LlmProvider;
}

export type LlmConfigFailure = 'missing_api_key' | 'provider_mismatch' | 'invalid_config';

const DEFAULTS: Record<LlmProvider, { readonly baseUrl: string; readonly model: string }> = {
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  anthropic: { baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5' },
};

function clean(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t === undefined || t === '' ? undefined : t;
}

/** Provider that owns a well-known API host; undefined for custom hosts. */
function hostProvider(host: string): LlmProvider | undefined {
  const h = host.toLowerCase();
  if (h === 'openai.com' || h.endsWith('.openai.com')) return 'openai';
  if (h === 'anthropic.com' || h.endsWith('.anthropic.com')) return 'anthropic';
  return undefined;
}

const PROVIDERS: readonly LlmProvider[] = ['openai', 'anthropic'];
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Resolve settings, or the reason no call may be made. */
export function resolveLlmConfig(env: Record<string, string | undefined>): LlmConfig | LlmConfigFailure {
  const apiKey = clean(env['SPECODE_LLM_API_KEY'] ?? env['CODESPEC_LLM_API_KEY']);
  if (apiKey === undefined) return 'missing_api_key';
  const rawProvider = clean(env['SPECODE_LLM_PROVIDER'] ?? env['CODESPEC_LLM_PROVIDER'])?.toLowerCase();
  const explicit = rawProvider === undefined ? undefined : PROVIDERS.find((p) => p === rawProvider);
  if (rawProvider !== undefined && explicit === undefined) return 'invalid_config';
  const model = clean(env['SPECODE_LLM_MODEL'] ?? env['CODESPEC_LLM_MODEL']);
  const rawBase = clean(env['SPECODE_LLM_BASE_URL'] ?? env['CODESPEC_LLM_BASE_URL']);

  let owner: LlmProvider | undefined;
  let hinted: LlmProvider | undefined;
  if (rawBase !== undefined) {
    let url: URL;
    try {
      url = new URL(rawBase);
    } catch {
      return 'invalid_config';
    }
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
    if (!secure) return 'invalid_config';
    owner = hostProvider(url.hostname);
    hinted = url.hostname.toLowerCase().includes('anthropic') ? 'anthropic' : undefined;
  }
  const claudeModel = model?.toLowerCase().startsWith('claude') === true;
  // What the key was configured for: the explicit provider, else a Claude model.
  const intended: LlmProvider | undefined = explicit ?? (claudeModel ? 'anthropic' : undefined);
  if (owner !== undefined && intended !== undefined && owner !== intended) return 'provider_mismatch';
  const provider: LlmProvider = intended ?? owner ?? hinted ?? 'openai';

  let baseUrl = (rawBase ?? DEFAULTS[provider].baseUrl).replace(/\/+$/, '');
  if (provider === 'anthropic') baseUrl = baseUrl.replace(/\/v1$/i, '');
  return { apiKey, model: model ?? DEFAULTS[provider].model, baseUrl, provider };
}

/** Settings or null — any resolution failure means "no LLM". */
export function loadLlmConfig(env: Record<string, string | undefined>): LlmConfig | null {
  const r = resolveLlmConfig(env);
  return typeof r === 'string' ? null : r;
}
