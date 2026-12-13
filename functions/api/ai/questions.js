// Cloudflare Pages Function: generate adaptive zero-PII follow-up questions
// for the Clinixio-style patient intake using AWS Bedrock Canada / Vertex AI Montréal fallback or local protocols.
import { generateAdaptiveQuestions } from '../../../clinical/shared/ai-clinical.mjs';
import {
  apiJson,
  checkSameOriginPost,
  clientIpFromRequest,
  enforceTurnstileIfConfigured,
  readBoundedJsonWithSize,
  takeDurableRateLimit,
} from '../../../cloudflare/worker/pages-guard.mjs';

const MAX_BODY_BYTES = 32 * 1024;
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

export const onRequest = async ({ request, env, fetchImpl = fetch }) => {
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
  const globalCap = Math.max(1, Number(env?.GLOBAL_AI_HOURLY_LIMIT) || 400);
  const grl = await takeDurableRateLimit(env, 'ai-managed-global', 'global', {
    limit: globalCap,
    windowMs: 3_600_000,
  });
  if (!grl.allowed) {
    return apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(grl.retryAfterSec) });
  }
  const cleanBody = body && typeof body === 'object' && !Array.isArray(body) && 'turnstileToken' in body
    ? (({ turnstileToken: _t, ...rest }) => rest)(body)
    : body;
  const result = await generateAdaptiveQuestions(cleanBody, { env, reasoningMode });
  const outage = result?.aiUnavailable || result?.vertexUnavailable;
  if (outage) {
    return apiJson(outage.status === 429 ? 429 : 503, {
      ok: false,
      error: 'AI_CANADA_UNAVAILABLE',
      region: outage.region || 'ca-central-1',
      retryable: outage.retryable !== false,
    });
  }
  return apiJson(200, result);
};
