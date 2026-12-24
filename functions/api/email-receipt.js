// Cloudflare Pages Function: Zero-PHI QR & tracking link email sender (`suivi@pharmasoins.ca`).
// Accepts only a validated destination email, a same-origin /remise link (#case= or #r=),
// an opaque case code, and a UI locale. Never accepts or logs PINs or clinical/patient fields.
import { emailConfigured, emailFrom, sendOpaqueLinkEmail } from '../../cloudflare/worker/consultation-email.mjs';
import { isSelfHostedMode, smtpConfigured, sendSmtpEmail } from '../../clinical/shared/email-smtp.mjs';
import {
  apiJson,
  checkSameOriginPost,
  clientIpFromRequest,
  constantTimeStringEqual,
  describeRateLimitBackend,
  enforceTurnstileIfConfigured,
  isLoopbackHost,
  readBoundedJsonWithSize,
  releaseDurableRateLimit,
  sha256Hex,
  takeDurableRateLimit,
} from '../../cloudflare/worker/pages-guard.mjs';
import { USAGE_METRICS, bindWaitUntil, recordUsageCount } from '../../cloudflare/worker/usage-metrics.mjs';

const MAX_BODY_BYTES = 4096;
const ALLOWED_LOCALES = new Set(['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant']);
const ALLOWED_HASH = /^#(?:case=[a-f0-9]{64}|r=[a-f0-9]{64})$/;
const ALLOWED_BODY_KEYS = new Set(['email', 'url', 'locale', 'caseCode', 'turnstileToken']);
const EMAIL_BASIC = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function bearerTokenFrom(request) {
  const direct = (request.headers.get('x-ps-email-receipt-token') ?? '').trim();
  if (direct) return direct;
  const auth = (request.headers.get('authorization') ?? '').trim();
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match ? match[1].trim() : '';
}

function validRemiseUrl(rawUrl, expectedOrigin) {
  if (typeof rawUrl !== 'string' || !rawUrl || rawUrl.length > 4096) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const okOrigin = parsed.origin === expectedOrigin || parsed.origin === 'https://pharmasoins.ca';
  if (!okOrigin || parsed.pathname !== '/remise' || parsed.search !== '' || !ALLOWED_HASH.test(parsed.hash)) {
    return null;
  }
  return parsed.toString();
}

export const onRequest = async (context) => {
  const { request, env = {}, fetchImpl = fetch } = context ?? {};
  const waitUntil = bindWaitUntil(context);
  if (request.method !== 'POST') {
    return apiJson(405, { ok: false, code: 'method-not-allowed' });
  }
  const originCheck = checkSameOriginPost(request);
  if (!originCheck.ok) {
    return apiJson(403, { ok: false, code: originCheck.code });
  }
  const reqUrl = new URL(request.url);
  let body;
  try {
    ({ data: body } = await readBoundedJsonWithSize(request, MAX_BODY_BYTES));
  } catch (err) {
    return apiJson(err?.message === 'body-too-large' ? 413 : 400, { ok: false, code: err?.message || 'request-invalid' });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return apiJson(400, { ok: false, code: 'request-invalid' });
  }
  if (!Object.keys(body).every((k) => ALLOWED_BODY_KEYS.has(k))) {
    return apiJson(400, { ok: false, code: 'request-invalid' });
  }
  if (body.turnstileToken !== undefined && body.turnstileToken !== null && typeof body.turnstileToken !== 'string') {
    return apiJson(400, { ok: false, code: 'request-invalid' });
  }
  const safeUrl = validRemiseUrl(body.url, reqUrl.origin);
  if (!safeUrl) {
    return apiJson(400, { ok: false, code: 'url-invalid' });
  }
  const cleanEmail = typeof body.email === 'string' ? body.email.trim() : '';
  if (!cleanEmail || cleanEmail.length > 254 || !EMAIL_BASIC.test(cleanEmail)) {
    return apiJson(400, { ok: false, code: 'email-invalid' });
  }
  const simulated = env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures';
  if (!isSelfHostedMode(env) && !simulated) {
    return apiJson(503, { ok: false, code: 'email-unavailable', reason: 'self-hosted-only' });
  }
  const liveEmailReady = isSelfHostedMode(env) && (smtpConfigured(env) || Boolean(emailConfigured(env) && emailFrom(env)));
  if (!liveEmailReady && !simulated) {
    return apiJson(503, { ok: false, code: 'email-unavailable' });
  }

  const liveStrict = !isLoopbackHost(reqUrl.hostname)
    && env?.CONSULTATION_PHARMACY_MODE !== 'isolated-fixtures';
  if (liveStrict) {
    const turnstileSecret = String(env?.TURNSTILE_SECRET_KEY ?? '').trim();
    const authToken = String(env?.EMAIL_RECEIPT_AUTH_TOKEN ?? '').trim();
    if (turnstileSecret) {
      const turnstile = await enforceTurnstileIfConfigured(request, env, body.turnstileToken, { fetchImpl });
      if (!turnstile.ok) {
        return apiJson(403, { ok: false, code: turnstile.code || 'auth-required' });
      }
    } else if (authToken) {
      const presented = bearerTokenFrom(request);
      if (!constantTimeStringEqual(presented, authToken)) {
        return apiJson(403, { ok: false, code: 'auth-required' });
      }
    } else {
      return apiJson(403, { ok: false, code: 'auth-required' });
    }
    if (describeRateLimitBackend(env) === 'memory') {
      return apiJson(503, { ok: false, code: 'rate-limit-backend-required' });
    }
  }

  const now = Date.now();
  const ip = clientIpFromRequest(request);
  const destHash = await sha256Hex('email-receipt:' + cleanEmail.toLowerCase());
  const globalCap = Math.max(1, Number(env?.GLOBAL_EMAIL_RECEIPT_HOURLY_LIMIT) || 60);
  const reserved = [];
  const rollback = async () => {
    for (const entry of reserved) {
      await releaseDurableRateLimit(env, entry.bucket, entry.key, { windowMs: entry.windowMs, now });
    }
  };

  for (const check of [
    { bucket: 'email-receipt-dest-cd', key: destHash, limit: 1, windowMs: 120_000, code: 'recipient-rate-limited' },
    { bucket: 'email-receipt-dest-day', key: destHash, limit: 3, windowMs: 24 * 60 * 60_000, code: 'recipient-rate-limited' },
    { bucket: 'email-receipt-ip', key: ip, limit: 10, windowMs: 15 * 60_000, code: 'rate-limited' },
    { bucket: 'email-receipt-global', key: 'global', limit: globalCap, windowMs: 3_600_000, code: 'rate-limited' },
  ]) {
    const res = await takeDurableRateLimit(env, check.bucket, check.key, {
      limit: check.limit,
      windowMs: check.windowMs,
      now,
    });
    if (!res.allowed) {
      await rollback();
      return apiJson(
        429,
        { ok: false, code: check.code, retryAfterSec: res.retryAfterSec },
        { 'retry-after': String(res.retryAfterSec) },
      );
    }
    reserved.push(check);
  }

  const cleanCode = typeof body.caseCode === 'string' && /^[A-Za-z0-9_-]{2,24}$/.test(body.caseCode.trim())
    ? body.caseCode.trim()
    : 'QR';
  const cleanLocale = ALLOWED_LOCALES.has(body.locale) ? body.locale : 'fr';
  const sent = smtpConfigured(env)
    ? await sendSmtpEmail(env, {
        to: cleanEmail,
        subject: cleanLocale === 'en'
          ? `Your secure Pharmasoins link — ${cleanCode}`
          : `Votre lien sécurisé Pharmasoins — ${cleanCode}`,
        text: cleanLocale === 'en'
          ? `Hello,\n\nYour consultation link (${cleanCode}) is ready:\n${safeUrl}\n\nDo not reply with medical information.\nEmergency: 911 · Info-Santé 811, option 1.`
          : `Bonjour,\n\nVotre lien de consultation (${cleanCode}) est prêt :\n${safeUrl}\n\nNe répondez pas avec des informations médicales.\nUrgence : 911 · Info-Santé 811, option 1.`,
      })
    : await sendOpaqueLinkEmail(env, {
        to: cleanEmail,
        kind: 'receipt',
        url: safeUrl,
        caseCode: cleanCode,
        locale: cleanLocale,
      }, fetchImpl);
  if (!sent.ok) {
    await rollback();
    const status = sent.code === 'email-invalid' ? 400 : (sent.code === 'email-unavailable' ? 503 : 502);
    return apiJson(status, { ok: false, code: sent.code });
  }
  if (sent.simulated !== true) {
    await recordUsageCount(env, USAGE_METRICS.EMAIL_RECEIPTS, { now, waitUntil });
  }
  return apiJson(200, {
    ok: true,
    sent: true,
    simulated: sent.simulated === true,
    caseCode: cleanCode,
  });
};
