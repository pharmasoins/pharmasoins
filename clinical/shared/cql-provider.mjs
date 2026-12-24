// Sovereign Canadian ZDR inference provider for Pharmasoins — CQL (British Columbia,
// direct non-Cloudflare endpoint https://direct.api.cql.ca/v1).
// Server-side ONLY: NEVER copy or publish this module into static dist/.
// Zero npm dependencies (Web Crypto + fetch only) so it runs identically in Node.js 22+
// and local dev servers.

export const CQL_DEFAULT_BASE_URL = 'https://direct.api.cql.ca/v1';
export const CQL_REQUIRED_HOST = 'direct.api.cql.ca';
export const CQL_REGION = 'ca-bc-direct';
export const CQL_PROXY_REGION = 'ca-montreal-1';
export const CQL_DEFAULT_COMPLEX_MODEL = 'Digby-Dart-1';
export const CQL_DEFAULT_LIGHT_MODEL = 'Digby-Dart-1';
export const CQL_DEFAULT_DEEP_MODEL = 'DeepSeek-V4.1-Flash-1214';
export const CQL_DEFAULT_COMPLEX_EFFORT = 'low';
export const CQL_DEFAULT_LIGHT_EFFORT = 'off';
export const CQL_DEFAULT_TIMEOUT_MS = 90_000;
export const CQL_DEFAULT_MAX_TOKENS_COMPLEX = 8192;
export const CQL_DEFAULT_MAX_TOKENS_LIGHT = 1024;
export const CQL_DEFAULT_DAILY_BUDGET_CAD = 5.0;
export const CQL_DEFAULT_MONTHLY_BUDGET_CAD = 65.0;
export const CQL_PROXY_USER_AGENT = 'Pharmasoins-Proxy/1.0';

export const ALLOWED_CQL_REASONING_EFFORTS = Object.freeze(['off', 'low', 'high', 'xhigh']);
export const ALLOWED_CQL_MODELS = Object.freeze([
  'Digby-Dart-1',
  'DeepSeek-V4.1-Flash-1214',
  'Muse-Glimmer-1.5-30B',
]);

export const FORBIDDEN_TOOL_NAMES = Object.freeze(['web_search', 'web_fetch', 'web_research']);
const FORBIDDEN_TOOLS_SET = new Set(FORBIDDEN_TOOL_NAMES);

export const MODEL_PRICING_CAD_PER_1M = Object.freeze({
  'Digby-Dart-1': Object.freeze({ uncachedIn: 0.14, cachedIn: 0.007, out: 0.70 }),
  'DeepSeek-V4.1-Flash-1214': Object.freeze({ uncachedIn: 0.40, cachedIn: 0.008, out: 1.60 }),
  'Muse-Glimmer-1.5-30B': Object.freeze({ uncachedIn: 0.20, cachedIn: 0.010, out: 0.80 }),
});

const EFFORT_SET = new Set(ALLOWED_CQL_REASONING_EFFORTS);

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function posInt(v, fallback, min = 1, max = 600_000) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function posFloat(v, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

export function normalizeApiBaseUrl(rawUrl) {
  return str(rawUrl)
    .replace(/\/chat\/completions\/?$/i, '')
    .replace(/\/+$/, '');
}

/**
 * Read CQL and optional Canadian ZDR fallback settings from an env object.
 */
export function readCqlEnv(env = null) {
  const src = env && typeof env === 'object' ? env : {};
  const aiProvider = str(src.AI_PROVIDER).toLowerCase() || 'cql';
  const baseUrl = normalizeApiBaseUrl(src.CQL_BASE_URL || CQL_DEFAULT_BASE_URL);
  const apiKey = str(src.CQL_API_KEY);
  const complexModel = str(src.CQL_COMPLEX_MODEL) || CQL_DEFAULT_COMPLEX_MODEL;
  const lightModel = str(src.CQL_LIGHT_MODEL) || CQL_DEFAULT_LIGHT_MODEL;
  const deepModel = str(src.CQL_DEEP_MODEL) || CQL_DEFAULT_DEEP_MODEL;
  const complexEffort = (str(src.CQL_COMPLEX_REASONING_EFFORT) || CQL_DEFAULT_COMPLEX_EFFORT).toLowerCase();
  const lightEffort = (str(src.CQL_LIGHT_REASONING_EFFORT) || CQL_DEFAULT_LIGHT_EFFORT).toLowerCase();
  const allowNonDirect = str(src.ALLOW_NON_DIRECT_CQL).toLowerCase() === 'true';

  const requestTimeoutMs = posInt(src.CQL_REQUEST_TIMEOUT_MS, CQL_DEFAULT_TIMEOUT_MS, 50, 300_000);
  const maxTokensComplex = posInt(src.CQL_MAX_TOKENS_COMPLEX, CQL_DEFAULT_MAX_TOKENS_COMPLEX, 256, 16_384);
  const maxTokensLight = posInt(src.CQL_MAX_TOKENS_LIGHT, CQL_DEFAULT_MAX_TOKENS_LIGHT, 128, 8192);
  const dailyBudgetCad = posFloat(src.AI_DAILY_BUDGET_CAD, CQL_DEFAULT_DAILY_BUDGET_CAD);
  const monthlyBudgetCad = posFloat(src.AI_MONTHLY_BUDGET_CAD, CQL_DEFAULT_MONTHLY_BUDGET_CAD);

  const fallbackBaseUrl = normalizeApiBaseUrl(src.FALLBACK_BASE_URL);
  const fallbackApiKey = str(src.FALLBACK_API_KEY);
  const fallbackModel = str(src.FALLBACK_MODEL);
  const fallbackConfigured = Boolean(fallbackBaseUrl && fallbackApiKey && fallbackModel);

  return {
    aiProvider,
    baseUrl,
    apiKey,
    complexModel,
    lightModel,
    deepModel,
    complexEffort,
    lightEffort,
    allowNonDirect,
    requestTimeoutMs,
    maxTokensComplex,
    maxTokensLight,
    dailyBudgetCad,
    monthlyBudgetCad,
    fallback: fallbackConfigured
      ? { baseUrl: fallbackBaseUrl, apiKey: fallbackApiKey, model: fallbackModel }
      : null,
    configured: Boolean(apiKey),
  };
}

/**
 * Startup compliance guard: fail closed if CQL_BASE_URL is not HTTPS on direct.api.cql.ca
 * (unless ALLOW_NON_DIRECT_CQL=true is explicitly set for local dev/testing), if reasoning
 * effort is invalid, if fallback URL is not HTTPS, or if required API key is missing.
 */
export function validateCqlStartupConfig(env = null, { requireApiKey = false } = {}) {
  const cfg = readCqlEnv(env);
  const errors = [];

  let parsed = null;
  try {
    parsed = new URL(cfg.baseUrl);
  } catch {
    errors.push('CQL_BASE_URL is not a valid URL');
  }

  if (parsed) {
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:' && !(cfg.allowNonDirect && (host === '127.0.0.1' || host === 'localhost'))) {
      errors.push('CQL_BASE_URL must use https://');
    }
    if (!cfg.allowNonDirect && host !== CQL_REQUIRED_HOST) {
      errors.push(`CQL_BASE_URL host must be ${CQL_REQUIRED_HOST} (refusing Cloudflare-proxied or non-direct endpoint)`);
    }
  }

  if (!EFFORT_SET.has(cfg.complexEffort)) {
    errors.push(`CQL_COMPLEX_REASONING_EFFORT must be one of: ${ALLOWED_CQL_REASONING_EFFORTS.join(', ')}`);
  }
  if (!EFFORT_SET.has(cfg.lightEffort)) {
    errors.push(`CQL_LIGHT_REASONING_EFFORT must be one of: ${ALLOWED_CQL_REASONING_EFFORTS.join(', ')}`);
  }
  if (!ALLOWED_CQL_MODELS.includes(cfg.deepModel)) {
    errors.push(`CQL_DEEP_MODEL must be one of: ${ALLOWED_CQL_MODELS.join(', ')}`);
  }
  if (requireApiKey && !cfg.apiKey) {
    errors.push('CQL_API_KEY is required');
  }
  if (cfg.fallback) {
    try {
      const fbUrl = new URL(cfg.fallback.baseUrl);
      if (fbUrl.protocol !== 'https:') errors.push('FALLBACK_BASE_URL must use https://');
    } catch {
      errors.push('FALLBACK_BASE_URL is not a valid URL');
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    config: cfg,
    host: parsed ? parsed.hostname.toLowerCase() : '',
  };
}

/**
 * Throw a clean Error (zero secret values) if CQL configuration fails compliance checks.
 */
export function assertValidCqlConfig(env = null, { requireApiKey = false } = {}) {
  const check = validateCqlStartupConfig(env, { requireApiKey });
  if (!check.ok) {
    const err = new Error(`Invalid CQL configuration: ${check.errors.join('; ')}`);
    err.code = 'CQL_CONFIG_INVALID';
    throw err;
  }
  return check.config;
}

/**
 * Reject any request attempting to pass external web tools (which egress outside Canada).
 */
export function assertNoForbiddenTools(tools) {
  if (!tools) return;
  if (!Array.isArray(tools)) return;
  for (const tool of tools) {
    const candidates = [
      tool?.name,
      tool?.function?.name,
      tool?.type,
      typeof tool === 'string' ? tool : '',
    ];
    for (const c of candidates) {
      const name = str(c).toLowerCase();
      if (name && FORBIDDEN_TOOLS_SET.has(name)) {
        const err = new Error(`Forbidden external tool rejected: ${name}`);
        err.code = 'CQL_FORBIDDEN_TOOL';
        throw err;
      }
    }
  }
}

/**
 * Estimate CAD cost for one completion call using published CQL per-1M pricing.
 */
export function computeEstimatedCostCad({
  model = CQL_DEFAULT_COMPLEX_MODEL,
  promptTokens = 0,
  cachedTokens = 0,
  completionTokens = 0,
} = {}) {
  const rates = MODEL_PRICING_CAD_PER_1M[model] || MODEL_PRICING_CAD_PER_1M[CQL_DEFAULT_COMPLEX_MODEL];
  const prompt = Math.max(0, Number(promptTokens) || 0);
  const cached = Math.max(0, Math.min(prompt, Number(cachedTokens) || 0));
  const uncached = Math.max(0, prompt - cached);
  const completion = Math.max(0, Number(completionTokens) || 0);
  const cost = ((uncached * rates.uncachedIn) + (cached * rates.cachedIn) + (completion * rates.out)) / 1_000_000;
  return Number(cost.toFixed(8));
}

/**
 * Remove <think>...</think> reasoning artifacts and Markdown code fences before JSON.parse.
 */
export function stripThinkingAndFences(rawText) {
  let text = String(rawText ?? '');
  text = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
  // Guard against truncated/unclosed <think> tags ahead of a JSON object.
  if (/<think\b/i.test(text)) {
    const afterClose = text.replace(/^[\s\S]*<\/think>/i, '');
    if (afterClose !== text) {
      text = afterClose;
    } else {
      const jsonIdx = text.indexOf('{');
      text = jsonIdx >= 0 ? text.slice(jsonIdx) : text.replace(/<think\b[\s\S]*$/i, '');
    }
  }
  text = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  return (fenced ? fenced[1] : text).trim();
}

/**
 * Extract ONLY choices[0].message.content (explicitly discarding reasoning_content) plus usage
 * counts and estimated CAD cost. Never retains or returns chain-of-thought content.
 */
export function extractCqlResponse(envelope, model = CQL_DEFAULT_COMPLEX_MODEL) {
  const choice = envelope?.choices?.[0];
  const content = typeof choice?.message?.content === 'string'
    ? choice.message.content
    : (typeof choice?.text === 'string' ? choice.text : '');
  const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : '';
  const usage = envelope?.usage && typeof envelope.usage === 'object' ? envelope.usage : {};
  const promptTokens = Math.max(0, Number(usage.prompt_tokens) || 0);
  const cachedTokens = Math.max(0, Number(usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens ?? 0) || 0);
  const completionTokens = Math.max(0, Number(usage.completion_tokens) || 0);
  const totalTokens = Math.max(promptTokens + completionTokens, Number(usage.total_tokens) || 0);
  const resolvedModel = str(envelope?.model) || model;
  const estimatedCostCad = computeEstimatedCostCad({
    model: resolvedModel,
    promptTokens,
    cachedTokens,
    completionTokens,
  });

  return {
    text: content,
    finishReason,
    model: resolvedModel,
    tokenUsage: {
      promptTokens,
      cachedTokens,
      uncachedTokens: Math.max(0, promptTokens - cachedTokens),
      completionTokens,
      totalTokens,
      estimatedCostCad,
    },
  };
}

/**
 * Zero-payload safe error metadata for logging/metrics.
 */
export function extractSafeCqlErrorMeta(status, code = 'CQL_ERROR') {
  const numericStatus = Number(status) || 0;
  return {
    status: numericStatus,
    code: str(code) || 'CQL_ERROR',
  };
}

/**
 * Invoke an OpenAI-compatible CQL (or configured Canadian ZDR fallback) /chat/completions call.
 * Zero payload logging, scrubbed headers, strict direct.api.cql.ca guard, and forbidden tool guard.
 */
export async function invokeCqlChatCompletion({
  env = null,
  messages = [],
  model = null,
  reasoningEffort = null,
  temperature = 0.1,
  maxTokens = CQL_DEFAULT_MAX_TOKENS_COMPLEX,
  jsonMode = true,
  tools = null,
  timeoutMs = null,
  fetchImpl = fetch,
  useFallback = false,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { configured: false, ok: false, status: 0, error: 'FETCH_UNAVAILABLE', retryable: false };
  }

  try {
    assertNoForbiddenTools(tools);
  } catch (err) {
    return { configured: true, ok: false, status: 400, error: err?.code || 'CQL_FORBIDDEN_TOOL', retryable: false };
  }

  const check = validateCqlStartupConfig(env, { requireApiKey: false });
  const cfg = check.config;

  if (!useFallback) {
    if (!check.ok) {
      return {
        configured: false,
        ok: false,
        status: 400,
        error: 'CQL_CONFIG_INVALID',
        retryable: false,
        configErrors: check.errors,
      };
    }
    if (!cfg.apiKey) {
      return {
        configured: false,
        ok: false,
        status: 0,
        error: 'CQL_NOT_CONFIGURED',
        retryable: false,
      };
    }
  } else if (!cfg.fallback) {
    return {
      configured: false,
      ok: false,
      status: 0,
      error: 'FALLBACK_NOT_CONFIGURED',
      retryable: false,
    };
  }

  const targetBaseUrl = useFallback ? cfg.fallback.baseUrl : cfg.baseUrl;
  const targetApiKey = useFallback ? cfg.fallback.apiKey : cfg.apiKey;
  const targetModel = str(model) || (useFallback ? cfg.fallback.model : cfg.complexModel);
  const resolvedEffort = EFFORT_SET.has(str(reasoningEffort).toLowerCase())
    ? str(reasoningEffort).toLowerCase()
    : cfg.complexEffort;
  const resolvedTimeoutMs = posInt(timeoutMs, cfg.requestTimeoutMs, 50, 300_000);
  const resolvedMaxTokens = posInt(maxTokens, CQL_DEFAULT_MAX_TOKENS_COMPLEX, 64, 16_384);

  const payload = {
    model: targetModel,
    messages: Array.isArray(messages) ? messages : [],
    temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.1,
    max_tokens: resolvedMaxTokens,
    ...(!useFallback ? { reasoning_effort: resolvedEffort } : {}),
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };

  // Strict header scrubbing: never forward client IP, cookies, X-Forwarded-For, or client UA.
  const headers = {
    Authorization: `Bearer ${targetApiKey}`,
    'Content-Type': 'application/json',
    'User-Agent': CQL_PROXY_USER_AGENT,
  };

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), resolvedTimeoutMs) : null;
  const startedAt = Date.now();

  try {
    const res = await fetchImpl(`${targetBaseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const status = Number(res?.status) || 0;

    if (!res?.ok) {
      // Never read or log upstream error body excerpts (may echo prompt/clinical details).
      const retryable = status === 429 || status >= 500;
      return {
        configured: true,
        ok: false,
        status,
        latencyMs,
        provider: useFallback ? 'fallback' : 'cql',
        model: targetModel,
        error: status === 401 || status === 403
          ? 'CQL_AUTH_ERROR'
          : status === 429
            ? 'CQL_RATE_LIMITED'
            : status === 504
              ? 'CQL_TIMEOUT'
              : status >= 500
                ? 'CQL_UPSTREAM_ERROR'
                : 'CQL_REQUEST_REJECTED',
        retryable,
        meta: extractSafeCqlErrorMeta(status),
      };
    }

    let envelope = null;
    try {
      envelope = await res.json();
    } catch {
      envelope = null;
    }
    if (!envelope || typeof envelope !== 'object') {
      return {
        configured: true,
        ok: false,
        status: 502,
        latencyMs,
        provider: useFallback ? 'fallback' : 'cql',
        model: targetModel,
        error: 'CQL_BAD_ENVELOPE',
        retryable: true,
      };
    }

    const extracted = extractCqlResponse(envelope, targetModel);
    return {
      configured: true,
      ok: true,
      status: 200,
      latencyMs,
      provider: useFallback ? 'fallback' : 'cql',
      reasoningEffort: useFallback ? null : resolvedEffort,
      ...extracted,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const isTimeout = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    return {
      configured: true,
      ok: false,
      status: isTimeout ? 504 : 0,
      latencyMs,
      provider: useFallback ? 'fallback' : 'cql',
      model: targetModel,
      error: isTimeout ? 'CQL_TIMEOUT' : 'CQL_NETWORK_ERROR',
      retryable: true,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
