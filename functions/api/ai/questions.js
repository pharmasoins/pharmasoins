// Cloudflare Pages Function: generate adaptive zero-PII follow-up questions
// for the patient intake using CQL Canada direct (direct.api.cql.ca/v1, ZDR) via Montréal proxy (ca-montreal-1) or local protocols.
import { generateAdaptiveQuestions } from '../../../clinical/shared/ai-clinical.mjs';
import {
  aiUnavailableResponse,
  BYOK_REMOVED,
  enforceGlobalAiLimit,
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

const MAX_BODY_BYTES = 32 * 1024;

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
  const rl = await takeDurableRateLimit(env, 'ai-questions', clientIpFromRequest(request), { limit: 30 });
  if (!rl.allowed) {
    return apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(rl.retryAfterSec) });
  }
  let body;
  try {
    ({ data: body } = await readBoundedJsonWithSize(request, MAX_BODY_BYTES));
  } catch (err) {
    return apiJson(err?.message === 'body-too-large' ? 413 : 400, { ok: false, code: err?.message || 'body-invalid' });
  }
  const turnstile = await enforceTurnstileIfConfigured(request, env, body?.turnstileToken, { fetchImpl });
  if (!turnstile.ok) {
    return apiJson(403, { ok: false, code: turnstile.code });
  }
  const globalLimitRes = await enforceGlobalAiLimit(env);
  if (globalLimitRes) return globalLimitRes;
  const cleanBody = body && typeof body === 'object' && !Array.isArray(body) && 'turnstileToken' in body
    ? (({ turnstileToken: _t, ...rest }) => rest)(body)
    : body;
  const result = await generateAdaptiveQuestions(cleanBody, { env, reasoningMode });
  const unavailable = aiUnavailableResponse(result);
  if (unavailable) return unavailable;
  await recordUsageCount(env, USAGE_METRICS.AI_QUESTIONS, { waitUntil });
  return apiJson(200, result);
};
