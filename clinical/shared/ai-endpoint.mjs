// Pure zero-import browser helper for resolving the sovereign Pharmasoins AI proxy origin
// (Oracle VPS ca-montreal-1: https://api.pharmasoins.ca, DNS-Only) and enforcing the 130 s
// client timeout required for DeepSeek-V4.1-Flash-1214 reasoning + Digby timeout fallback.
// Copied verbatim to /relay/v1/ai-endpoint.js by scripts/build-pages.mjs.

export const DEFAULT_AI_PROXY_ORIGIN = 'https://api.pharmasoins.ca';
export const AI_CLIENT_TIMEOUT_MS = 130_000;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function cleanOrigin(raw) {
  const s = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'https:') return u.origin;
    if (u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return u.origin;
  } catch {
    return '';
  }
  return '';
}

function readConfiguredOrigin() {
  const fromGlobal = cleanOrigin(globalThis?.__PHARMASOINS_AI_ORIGIN__);
  if (fromGlobal) return fromGlobal;
  try {
    const meta = globalThis?.document?.querySelector?.('meta[name="pharmasoins-ai-origin"]');
    const fromMeta = cleanOrigin(meta?.getAttribute?.('content') || meta?.content || '');
    if (fromMeta) return fromMeta;
  } catch { /* ignore */ }
  return '';
}

/**
 * Resolve `/api/ai/...` routes to `https://api.pharmasoins.ca/api/ai/...` on production
 * pharmasoins.ca origins, while keeping loopback/preview/test origins same-origin so local
 * dev servers and Playwright suites work seamlessly.
 */
export function resolveAiApiUrl(routePath, loc = globalThis?.location) {
  const path = String(routePath ?? '').startsWith('/') ? String(routePath) : `/${String(routePath ?? '')}`;
  const override = readConfiguredOrigin();
  if (override) return `${override}${path}`;

  const hostname = String(loc?.hostname ?? '').trim().toLowerCase();
  if (!hostname || LOOPBACK_HOSTS.has(hostname) || hostname.endsWith('.test') || hostname.endsWith('.local')) {
    return path;
  }
  if (hostname === 'pharmasoins.ca' || hostname === 'www.pharmasoins.ca' || hostname.endsWith('.pages.dev')) {
    return `${DEFAULT_AI_PROXY_ORIGIN}${path}`;
  }
  return path;
}

/**
 * Combine an optional caller AbortSignal with a bounded client timeout (default 95 s).
 */
export function createAiTimeoutSignal(timeoutMs = AI_CLIENT_TIMEOUT_MS, externalSignal = null) {
  const ms = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : AI_CLIENT_TIMEOUT_MS;
  if (typeof AbortController !== 'function') {
    return { signal: externalSignal || undefined, cleanup: () => {} };
  }
  const controller = new AbortController();
  const timer = globalThis.setTimeout?.(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), ms);
  let onExternalAbort = null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else if (typeof externalSignal.addEventListener === 'function') {
      onExternalAbort = () => controller.abort(externalSignal.reason);
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer !== null && timer !== undefined) globalThis.clearTimeout?.(timer);
      if (externalSignal && onExternalAbort && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

/**
 * Fetch an `/api/ai/...` route against the resolved Oracle VPS proxy origin with 95 s timeout.
 */
export async function fetchAiWithTimeout(routePath, init = {}, { timeoutMs = AI_CLIENT_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const url = resolveAiApiUrl(routePath);
  const { signal, cleanup } = createAiTimeoutSignal(timeoutMs, init?.signal ?? null);
  try {
    return await fetchImpl(url, {
      ...init,
      ...(signal ? { signal } : {}),
    });
  } finally {
    cleanup();
  }
}
