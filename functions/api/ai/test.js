// Cloudflare Pages Function: probe the server-side Canadian AI connection (AWS Bedrock Canada /
// Vertex AI Montréal fallback), or report zero-secret managed readiness to non-loopback callers.
import { testAiConnection, getPublicAiStatus } from '../../../clinical/shared/ai-clinical.mjs';
import {
  apiJson,
  checkSameOriginPost,
  clientIpFromRequest,
  isLoopbackHost,
  readBoundedJsonWithSize,
  takeDurableRateLimit,
} from '../../../cloudflare/worker/pages-guard.mjs';

const MAX_BODY_BYTES = 4 * 1024;
const BYOK_REMOVED = {
  ok: false,
  code: 'byok-removed',
  message: 'Les clés API infonuagiques BYOK ont été retirées. Utilisez l’IA gérée au Canada (AWS Bedrock / Vertex AI Montréal) ou configurez un serveur local auto-hébergé directement dans le navigateur.',
};

function hasLegacyByokInput(request, body) {
  if (String(request.headers.get('x-ps-ai-key') ?? '').trim()) return true;
  if (String(request.headers.get('x-ps-ai-provider') ?? '').trim()) return true;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    if (typeof body.apiKey === 'string' && body.apiKey.trim()) return true;
    if (typeof body.provider === 'string' && body.provider.trim()) return true;
  }
  return false;
}

export const onRequest = async ({ request, env, fetchImpl = fetch }) => {
  if (request.method !== 'POST') {
    return apiJson(405, { ok: false, code: 'method-not-allowed' });
  }
  const originCheck = checkSameOriginPost(request);
  if (!originCheck.ok) {
    return apiJson(403, { ok: false, code: originCheck.code });
  }
  const rl = await takeDurableRateLimit(env, 'ai-test', clientIpFromRequest(request), { limit: 6 });
  if (!rl.allowed) {
    return apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(rl.retryAfterSec) });
  }
  let body = {};
  try {
    ({ data: body } = await readBoundedJsonWithSize(request, MAX_BODY_BYTES, { optional: true }));
  } catch (err) {
    return apiJson(err?.message === 'body-too-large' ? 413 : 400, { ok: false, code: err?.message || 'body-invalid' });
  }
  if (hasLegacyByokInput(request, body)) {
    return apiJson(400, BYOK_REMOVED);
  }
  if (!isLoopbackHost(new URL(request.url).hostname)) {
    const status = getPublicAiStatus(env);
    return apiJson(200, {
      ok: status.defaultConfigured === true,
      statusOnly: true,
      code: status.defaultConfigured ? 'managed-ready' : 'not-configured',
      region: status.activeRegion || status.region,
      fallbackProvider: status.fallbackProvider,
      fallbackConfigured: status.fallbackConfigured === true,
      aiMeta: status.defaultConfigured
        ? {
            provider: status.activeProvider || status.defaultProvider,
            providerLabel: status.activeProviderLabel || status.defaultProviderLabel,
            model: status.activeModel || status.defaultModel,
            modelDisplay: status.activeModelDisplay || status.defaultModelDisplay,
            region: status.activeRegion || status.region,
            providerUsed: status.activeProvider || status.defaultProvider,
            modelUsed: status.activeModel || status.defaultModel,
            regionUsed: status.activeRegion || status.region,
            tier: 'managed-default',
            noTraining: status.noTraining !== false,
            zdrGuaranteed: status.zdrGuaranteed === true,
          }
        : null,
      message: status.defaultConfigured
        ? 'Le service d’IA clinique canadien (AWS Bedrock Canada / repli Vertex AI Montréal) est configuré côté serveur.'
        : 'Aucun fournisseur d’IA clinique canadien (AWS Bedrock Canada / Vertex AI Montréal) n’est configuré côté serveur.',
    });
  }
  const result = await testAiConnection({ env, fetchImpl });
  if (result?.ok || result?.code === 'not-configured') {
    return apiJson(200, result);
  }
  return apiJson(Number(result?.status) === 429 ? 429 : 503, result);
};
