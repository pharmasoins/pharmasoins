// Cloudflare Pages Function: generate zero-PII Décision rapide, Plan rapide,
// catalog-verified references and transparent AI explainer for the pharmacist dashboard.
// Inference runs server-side on AWS Bedrock Canada (ca-central-1) with Vertex AI Montréal (northamerica-northeast1) fallback.
import { analyzeConsultation } from '../../../clinical/shared/ai-clinical.mjs';
import {
  apiJson,
  checkSameOriginPost,
  clientIpFromRequest,
  enforceTurnstileIfConfigured,
  readBoundedJsonWithSize,
  takeDurableRateLimit,
} from '../../../cloudflare/worker/pages-guard.mjs';
import { USAGE_METRICS, bindWaitUntil, recordUsageCount } from '../../../cloudflare/worker/usage-metrics.mjs';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const VISION_BYTE_THRESHOLD = 512 * 1024;
const BYOK_REMOVED = {
  ok: false,
  code: 'byok-removed',
  message: 'Les clés API infonuagiques BYOK ont été retirées. Utilisez l’IA gérée au Canada (AWS Bedrock / Vertex AI Montréal) ou configurez un serveur local auto-hébergé directement dans le navigateur.',
};
const REASONING_MODES = new Set(['auto', 'low', 'high']);

function reasoningModeFrom(request) {
  const raw = String(request.headers.get('x-ps-ai-reasoning') ?? '').trim().toLowerCase();
  return REASONING_MODES.has(raw) ? raw : 'auto';
}

function hasLegacyByokHeaders(request) {
  return Boolean(
    String(request.headers.get('x-ps-ai-key') ?? '').trim()
    || String(request.headers.get('x-ps-ai-provider') ?? '').trim(),
  );
}

export const onRequest = async (context) => {
  const { request, env, fetchImpl = fetch } = context ?? {};
  const waitUntil = bindWaitUntil(context);
  if (request.method !== 'POST') {
    return apiJson(405, { ok: false, code: 'method-not-allowed' });
  }
  const originCheck = checkSameOriginPost(request);
  if (!originCheck.ok) {
    return apiJson(403, { ok: false, code: originCheck.code });
  }
  if (hasLegacyByokHeaders(request)) {
    return apiJson(400, BYOK_REMOVED);
  }
  const reasoningMode = reasoningModeFrom(request);
  const ip = clientIpFromRequest(request);
  const rl = await takeDurableRateLimit(env, 'ai-analyze', ip, { limit: 20 });
  if (!rl.allowed) {
    return apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(rl.retryAfterSec) });
  }
  let body;
  let byteLength = 0;
  try {
    ({ data: body, byteLength } = await readBoundedJsonWithSize(request, MAX_BODY_BYTES));
  } catch (err) {
    return apiJson(err?.message === 'body-too-large' ? 413 : 400, { ok: false, code: err?.message || 'body-invalid' });
  }
  if (byteLength > VISION_BYTE_THRESHOLD) {
    const vrl = await takeDurableRateLimit(env, 'ai-vision', ip, { limit: 6 });
    if (!vrl.allowed) {
      return apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(vrl.retryAfterSec) });
    }
  }
  const hasImages = (Array.isArray(body?.images) && body.images.length > 0)
    || (Array.isArray(body?.clinical?.images) && body.clinical.images.length > 0);
  if (hasImages) {
    if (env?.ALLOW_MANAGED_VISION !== 'true') {
      return apiJson(403, {
        ok: false,
        code: 'vision-disabled',
        message: 'L’analyse de captures d’écran côté serveur est désactivée par défaut pour protéger la confidentialité.',
      });
    }
    const imagesConfirmed = body?.imagesDeidentifiedConfirmed === true
      || request.headers.get('x-ps-images-cropped') === '1';
    if (!imagesConfirmed) {
      return apiJson(400, {
        ok: false,
        code: 'vision-crop-confirmation-required',
        message: 'Confirmez que tous les identifiants patient (nom, DDN, NAM/RAMQ, adresse, téléphone) ont été rognés ou masqués sur chaque capture.',
      });
    }
  }
  const turnstile = await enforceTurnstileIfConfigured(request, env, body?.turnstileToken, { fetchImpl });
  if (!turnstile.ok) {
    return apiJson(403, { ok: false, code: turnstile.code });
  }
  const globalCap = Math.max(1, Number(env?.GLOBAL_AI_HOURLY_LIMIT) || 400);
  const grl = await takeDurableRateLimit(env, 'ai-managed-global', 'global', {
    limit: globalCap,
    windowMs: 3_600_000,
  });
  if (!grl.allowed) {
    return apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(grl.retryAfterSec) });
  }
  const cleanBody = body && typeof body === 'object' && !Array.isArray(body)
    ? (({ turnstileToken: _t, ...rest }) => (hasImages ? { ...rest, imagesDeidentifiedConfirmed: true } : rest))(body)
    : body;
  const result = await analyzeConsultation(cleanBody, { env, reasoningMode });
  const outage = result?.aiUnavailable || result?.vertexUnavailable;
  if (outage) {
    return apiJson(outage.status === 429 ? 429 : 503, {
      ok: false,
      error: 'AI_CANADA_UNAVAILABLE',
      region: outage.region || 'ca-central-1',
      retryable: outage.retryable !== false,
    });
  }
  await recordUsageCount(env, USAGE_METRICS.AI_ANALYSES, { waitUntil });
  return apiJson(200, result);
};
