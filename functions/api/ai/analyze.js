// Cloudflare Pages Function: generate zero-PII Décision rapide, Plan rapide,
// catalog-verified references and transparent AI explainer for the pharmacist dashboard.
import { analyzeConsultation, extractUserAiFromHeaders } from '../../../clinical/shared/ai-clinical.mjs';
import {
  apiJson,
  checkSameOriginPost,
  clientIpFromRequest,
  enforceTurnstileIfConfigured,
  hasByokCredentialsInput,
  readBoundedJsonWithSize,
  takeDurableRateLimit,
} from '../../../cloudflare/worker/pages-guard.mjs';
import { USAGE_METRICS, bindWaitUntil, recordUsageCount } from '../../../cloudflare/worker/usage-metrics.mjs';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const VISION_BYTE_THRESHOLD = 512 * 1024;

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
  const userAi = extractUserAiFromHeaders(request.headers);
  if (hasByokCredentialsInput(request.headers, null) && !userAi) {
    return apiJson(400, { ok: false, code: 'config-invalid', message: 'Clé API ou fournisseur invalide.' });
  }
  const hasImages = (Array.isArray(body?.images) && body.images.length > 0)
    || (Array.isArray(body?.clinical?.images) && body.clinical.images.length > 0);
  if (hasImages) {
    if (!userAi && env?.ALLOW_MANAGED_VISION !== 'true') {
      return apiJson(403, {
        ok: false,
        code: 'vision-byok-required',
        message: 'L’analyse de captures d’écran exige votre propre clé API (BYOK) configurée dans Paramètres → IA.',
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
  if (!userAi) {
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
  }
  const cleanBody = body && typeof body === 'object' && !Array.isArray(body)
    ? (({ turnstileToken: _t, ...rest }) => (hasImages ? { ...rest, imagesDeidentifiedConfirmed: true } : rest))(body)
    : body;
  const result = await analyzeConsultation(cleanBody, { env, userAi });
  await recordUsageCount(env, USAGE_METRICS.AI_ANALYSES, { waitUntil });
  return apiJson(200, result);
};
