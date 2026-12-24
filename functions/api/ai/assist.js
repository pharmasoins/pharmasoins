// Cloudflare Pages Function: generate zero-PII clinical workflow assistance for Tech/ATP
// and Pharmacist stages (tech guidance, evaluation draft, intervention patient summary,
// documentation note, and follow-up suggestions). Inference uses CQL Canada direct (direct.api.cql.ca/v1, ZDR) via Montréal proxy (ca-montreal-1).
import { assistConsultation } from '../../../clinical/shared/ai-clinical.mjs';
import {
  aiUnavailableResponse,
  BYOK_REMOVED,
  enforceGlobalAiLimit,
  enforceVisionPolicy,
  hasLegacyByokHeaders,
  reasoningModeFrom,
} from '../../../cloudflare/worker/ai-route-guard.mjs';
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
  const rl = await takeDurableRateLimit(env, 'ai-assist', ip, { limit: 20 });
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
  const vision = await enforceVisionPolicy(request, env, body, byteLength, ip);
  if (!vision.ok) return vision.response;
  const turnstile = await enforceTurnstileIfConfigured(request, env, body?.turnstileToken, { fetchImpl });
  if (!turnstile.ok) {
    return apiJson(403, { ok: false, code: turnstile.code });
  }
  const globalLimitRes = await enforceGlobalAiLimit(env);
  if (globalLimitRes) return globalLimitRes;
  const cleanBody = body && typeof body === 'object' && !Array.isArray(body)
    ? (({ turnstileToken: _t, ...rest }) => (vision.hasImages ? { ...rest, imagesDeidentifiedConfirmed: true } : rest))(body)
    : body;
  const result = await assistConsultation(cleanBody, { env, reasoningMode });
  const unavailable = aiUnavailableResponse(result);
  if (unavailable) return unavailable;
  const status = result?.code === 'mode-invalid' ? 400 : 200;
  if (status === 200) {
    await recordUsageCount(env, USAGE_METRICS.AI_ASSISTS, { waitUntil });
  }
  return apiJson(status, result);
};
