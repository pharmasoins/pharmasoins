// Shared request guards, BYOK rejection, reasoning header parsing, vision crop enforcement,
// global managed hourly caps, and Canadian AI (AWS Bedrock Canada / Vertex AI Montréal)
// unavailable responses for /api/ai/* functions.
import { apiJson, takeDurableRateLimit } from './pages-guard.mjs';

export const VISION_BYTE_THRESHOLD = 512 * 1024;

export const BYOK_REMOVED = Object.freeze({
  ok: false,
  code: 'byok-removed',
  message: 'Les clés API infonuagiques BYOK ont été retirées. Utilisez l’IA gérée au Canada (AWS Bedrock / Vertex AI Montréal) ou configurez un serveur local auto-hébergé directement dans le navigateur.',
});

export const REASONING_MODES = new Set(['auto', 'low', 'high']);

/** Parse optional `x-ps-ai-reasoning` header into a bounded reasoning mode. */
export function reasoningModeFrom(request) {
  const raw = String(request.headers.get('x-ps-ai-reasoning') ?? '').trim().toLowerCase();
  return REASONING_MODES.has(raw) ? raw : 'auto';
}

/** Return true when legacy client-supplied cloud BYOK headers are present. */
export function hasLegacyByokHeaders(request) {
  return Boolean(
    String(request.headers.get('x-ps-ai-key') ?? '').trim()
    || String(request.headers.get('x-ps-ai-provider') ?? '').trim(),
  );
}

/** Return true when legacy cloud BYOK headers or body fields are present. */
export function hasLegacyByokInput(request, body) {
  if (hasLegacyByokHeaders(request)) return true;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    if (typeof body.apiKey === 'string' && body.apiKey.trim()) return true;
    if (typeof body.provider === 'string' && body.provider.trim()) return true;
  }
  return false;
}

/**
 * Enforce vision payload rate limits, opt-in `ALLOW_MANAGED_VISION`, and explicit
 * patient-identifier crop/mask confirmation before handing image payloads to Vertex AI.
 */
export async function enforceVisionPolicy(request, env, body, byteLength, ip) {
  if (byteLength > VISION_BYTE_THRESHOLD) {
    const vrl = await takeDurableRateLimit(env, 'ai-vision', ip, { limit: 6 });
    if (!vrl.allowed) {
      return {
        ok: false,
        response: apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(vrl.retryAfterSec) }),
      };
    }
  }
  const hasImages = (Array.isArray(body?.images) && body.images.length > 0)
    || (Array.isArray(body?.clinical?.images) && body.clinical.images.length > 0);
  if (hasImages) {
    if (env?.ALLOW_MANAGED_VISION !== 'true') {
      return {
        ok: false,
        response: apiJson(403, {
          ok: false,
          code: 'vision-disabled',
          message: 'L’analyse de captures d’écran côté serveur est désactivée par défaut pour protéger la confidentialité.',
        }),
      };
    }
    const imagesConfirmed = body?.imagesDeidentifiedConfirmed === true
      || request.headers.get('x-ps-images-cropped') === '1';
    if (!imagesConfirmed) {
      return {
        ok: false,
        response: apiJson(400, {
          ok: false,
          code: 'vision-crop-confirmation-required',
          message: 'Confirmez que tous les identifiants patient (nom, DDN, NAM/RAMQ, adresse, téléphone) ont été rognés ou masqués sur chaque capture.',
        }),
      };
    }
  }
  return { ok: true, hasImages };
}

/** Enforce the global managed hourly AI rate limit; returns a 429 Response or null. */
export async function enforceGlobalAiLimit(env) {
  const globalCap = Math.max(1, Number(env?.GLOBAL_AI_HOURLY_LIMIT) || 400);
  const grl = await takeDurableRateLimit(env, 'ai-managed-global', 'global', {
    limit: globalCap,
    windowMs: 3_600_000,
  });
  if (!grl.allowed) {
    return apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(grl.retryAfterSec) });
  }
  return null;
}

/** Map an `aiUnavailable` or `vertexUnavailable` clinical result to the standard 429/503 Response, or return null. */
export function aiUnavailableResponse(result) {
  const outage = result?.aiUnavailable || result?.vertexUnavailable;
  if (!outage) return null;
  return apiJson(outage.status === 429 ? 429 : 503, {
    ok: false,
    error: 'AI_CANADA_UNAVAILABLE',
    region: outage.region || 'ca-central-1',
    retryable: outage.retryable !== false,
  });
}

export const vertexUnavailableResponse = aiUnavailableResponse;
