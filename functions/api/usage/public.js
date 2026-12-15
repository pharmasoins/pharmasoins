// Privacy-gated & edge-cached usage statistics endpoint (/api/usage/public).
// Fail-closed / private by default until PUBLIC_USAGE_STATS_ENABLED=true, or unlocked
// per session with Bearer USAGE_STATS_READ_TOKEN. Zero PHI/PII and zero `node:*` imports.
import {
  apiJson,
  clientIpFromRequest,
  constantTimeStringEqual,
  takeDurableRateLimit,
} from '../../../cloudflare/worker/pages-guard.mjs';
import {
  bindWaitUntil,
  buildConfidentialPublicStats,
  queryUsageSummary,
  resolveUsageDb,
} from '../../../cloudflare/worker/usage-metrics.mjs';
import { fetchStripeDonationsSummary } from '../../../cloudflare/worker/stripe-donations.mjs';
import {
  buildTransparencyEconomics,
  computeClinicalImpact,
} from '../../../cloudflare/worker/transparency-economics.mjs';

const PUBLIC_FLAG_VALUES = new Set(['true', '1', 'yes', 'on']);
const FORBIDDEN_QUERY_PARAMS = ['token', 'auth', 'key'];
const PUBLIC_CACHE_URL = 'https://pharmasoins.ca/api/usage/public?v=3';

export async function onRequest(context) {
  const { request, env = {} } = context ?? {};
  if (!request || request.method !== 'GET') {
    return apiJson(405, { ok: false, code: 'method-not-allowed' }, { allow: 'GET' });
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return apiJson(400, { ok: false, code: 'url-invalid' });
  }

  for (const param of FORBIDDEN_QUERY_PARAMS) {
    if (url.searchParams.has(param)) {
      return apiJson(400, { ok: false, code: 'token-in-query-forbidden' });
    }
  }

  const isPublic = PUBLIC_FLAG_VALUES.has(
    String(env?.PUBLIC_USAGE_STATS_ENABLED ?? '').trim().toLowerCase(),
  );
  const configuredToken = String(env?.USAGE_STATS_READ_TOKEN ?? '').trim();
  const founderAuthConfigured = configuredToken.length >= 16;

  const authHeader = String(request.headers.get('authorization') ?? '').trim();
  if (authHeader) {
    const ip = clientIpFromRequest(request);
    const rl = await takeDurableRateLimit(env, 'usage-public-auth', ip, {
      limit: 20,
      windowMs: 600_000,
    });
    if (!rl.allowed) {
      return apiJson(
        429,
        { ok: false, code: 'rate-limited' },
        { 'retry-after': String(rl.retryAfterSec), vary: 'Authorization' },
      );
    }

    const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
    const presented = match?.[1] ?? '';
    if (!founderAuthConfigured || !presented || !constantTimeStringEqual(presented, configuredToken)) {
      return apiJson(401, { ok: false, code: 'unauthorized' }, { vary: 'Authorization' });
    }

    const [summary, stripeDonations] = await Promise.all([
      queryUsageSummary(resolveUsageDb(env), { days: 30 }),
      fetchStripeDonationsSummary(env),
    ]);
    const impact = computeClinicalImpact(summary, { cohortSuppressed: false });
    const economics = buildTransparencyEconomics({ summary, stripeDonations, env, publicMode: false });
    const publicPreview = buildConfidentialPublicStats(summary);
    publicPreview.economics = buildTransparencyEconomics({ summary, stripeDonations, env, publicMode: true });

    return apiJson(
      200,
      {
        ok: true,
        public: isPublic,
        mode: 'founder',
        founderAuthConfigured: true,
        summary,
        impact,
        economics,
        publicPreview,
      },
      { 'cache-control': 'no-store', vary: 'Authorization' },
    );
  }

  if (!isPublic) {
    return apiJson(
      200,
      {
        ok: true,
        public: false,
        mode: 'private',
        founderAuthConfigured,
      },
      { 'cache-control': 'no-store', vary: 'Authorization' },
    );
  }

  const edgeCache = typeof caches !== 'undefined' && caches?.default ? caches.default : null;
  const cacheKey = edgeCache ? new Request(PUBLIC_CACHE_URL, { method: 'GET' }) : null;
  if (edgeCache && cacheKey && typeof edgeCache.match === 'function') {
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) return cached;
    } catch {
      // Cache read failures fall through cleanly to rate-limited D1 query.
    }
  }

  const ip = clientIpFromRequest(request);
  const rl = await takeDurableRateLimit(env, 'usage-public-read', ip, {
    limit: 60,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    return apiJson(
      429,
      { ok: false, code: 'rate-limited' },
      { 'retry-after': String(rl.retryAfterSec), vary: 'Authorization' },
    );
  }

  const [summary, stripeDonations] = await Promise.all([
    queryUsageSummary(resolveUsageDb(env), { days: 30 }),
    fetchStripeDonationsSummary(env),
  ]);
  const stats = buildConfidentialPublicStats(summary);
  stats.economics = buildTransparencyEconomics({ summary, stripeDonations, env, publicMode: true });

  const response = apiJson(
    200,
    {
      ok: true,
      public: true,
      mode: 'public',
      founderAuthConfigured,
      stats,
    },
    {
      'cache-control': 'public, max-age=300, stale-while-revalidate=60',
      vary: 'Authorization',
    },
  );

  if (edgeCache && cacheKey && typeof edgeCache.put === 'function') {
    try {
      const putPromise = Promise.resolve(edgeCache.put(cacheKey, response.clone())).catch(() => {});
      const waitUntil = bindWaitUntil(context);
      if (waitUntil) waitUntil(putPromise);
      else await putPromise;
    } catch {
      // Ignore Cache API errors in constrained runtimes or tests.
    }
  }

  return response;
}
