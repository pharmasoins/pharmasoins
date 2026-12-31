// Same-origin Zero-PHI clinical & operational AI chat endpoint for the Pharmasoins dashboard.
// Routes through sovereign Canadian ZDR CQL (direct.api.cql.ca/v1) with strict model/effort
// allowlists, PII rejection, rate limiting, and zero-PII DKG clinical knowledge retrieval.
import { chatClinicalAssistant } from '../../../clinical/shared/ai-chat.mjs';
import {
  aiUnavailableResponse,
  BYOK_REMOVED,
  enforceGlobalAiLimit,
  hasLegacyByokHeaders,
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

const MAX_BODY_BYTES = 262_144;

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
  if (String(env?.ALLOW_HOSTED_ASSISTANT_CHAT ?? '').trim().toLowerCase() !== 'true') {
    return apiJson(403, {
      ok: false,
      code: 'assistant-chat-disabled',
      message: 'L’Assistant IA ne passe pas par le relais public Pharmasoins (désactivé en mode démo et interdit pour les dossiers réels). Connectez votre propre clé CQL Canada (direct.api.cql.ca) ou un serveur IA local (Ollama / LM Studio) dans Paramètres.',
    });
  }
  const ip = clientIpFromRequest(request);
  const rl = await takeDurableRateLimit(env, 'ai-chat', ip, { limit: 20 });
  if (!rl.allowed) {
    return apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(rl.retryAfterSec) });
  }
  let body;
  try {
    ({ data: body } = await readBoundedJsonWithSize(request, MAX_BODY_BYTES));
  } catch (err) {
    return apiJson(err?.message === 'body-too-large' ? 413 : 400, { ok: false, code: err?.message || 'body-invalid' });
  }
  if (Array.isArray(body?.images) && body.images.length > 0) {
    return apiJson(403, { ok: false, code: 'vision-disabled', message: 'Images non autorisées sur cette route.' });
  }
  const turnstile = await enforceTurnstileIfConfigured(request, env, body?.turnstileToken, { fetchImpl });
  if (!turnstile.ok) {
    return apiJson(403, { ok: false, code: turnstile.code });
  }
  const globalLimitRes = await enforceGlobalAiLimit(env);
  if (globalLimitRes) return globalLimitRes;
  const cleanBody = body && typeof body === 'object' && !Array.isArray(body)
    ? (({ turnstileToken: _t, ...rest }) => rest)(body)
    : body;
  const result = await chatClinicalAssistant(cleanBody, { env, fetchImpl });
  const unavailable = aiUnavailableResponse(result);
  if (unavailable) return unavailable;
  const isBadReq = ['body-invalid', 'messages-invalid', 'pii-detected'].includes(result?.code);
  const status = isBadReq ? 400 : 200;
  if (status === 200 && result?.ok) {
    await recordUsageCount(env, USAGE_METRICS.AI_ASSISTS, { waitUntil });
  }
  return apiJson(status, result);
};
