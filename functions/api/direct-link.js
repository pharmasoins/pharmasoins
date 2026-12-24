// Cloudflare Pages Function: Zero-PHI direct-link dispatcher (SMS via Telnyx / Email via Resend)
// for local-first and cloud Pharmasoins pharmacies. Accepts only { channel, destination, url,
// pharmacyName, locale }, validates same-origin and strict /formulaire or /p/<id> intake URLs,
// and enforces SHA-256 hashed in-memory rate limits without ever storing raw phone/email/IP.
import { sendDirectLinkEmail, emailConfigured, emailFrom } from '../../cloudflare/worker/consultation-email.mjs';
import {
  sendDirectLinkSms,
  smsConfigured,
  smsConfigReason,
  normalizeSmsDestination,
  isSelfHostedMode,
} from '../../clinical/shared/sms/index.mjs';
import { smtpConfigured, sendSmtpEmail } from '../../clinical/shared/email-smtp.mjs';
import {
  API_SECURITY_HEADERS,
  apiJson,
  checkSameOriginPost,
  clientIpFromRequest,
  constantTimeStringEqual,
  describeRateLimitBackend,
  isLoopbackHost,
  normalizeRateKey,
  readBoundedJsonWithSize,
  releaseDurableRateLimit,
  sha256Hex,
  takeDurableRateLimit,
  verifyTurnstile,
} from '../../cloudflare/worker/pages-guard.mjs';
import { USAGE_METRICS, bindWaitUntil, recordUsageCount } from '../../cloudflare/worker/usage-metrics.mjs';

const MAX_BODY_BYTES = 4096;
const MAX_URL_LENGTH = 1024;
const MAX_SMS_URL_LENGTH = 512;
const ALLOWED_BODY_KEYS = new Set(['channel', 'destination', 'url', 'pharmacyName', 'locale', 'turnstileToken']);
const ALLOWED_LOCALES = new Set(['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant']);
const ALLOWED_CATEGORIES = new Set(['consultation', 'voyage', 'cou', 'nouveau-dossier']);
const VALID_PHARMACY_ID = /^[a-zA-Z0-9_-]{3,80}$/;
const SHORT_LINK_PATH = /^\/p\/([a-zA-Z0-9_-]{3,80})$/;
const EMAIL_BASIC = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const HEX_32 = /^[a-f0-9]{32}$/;
const PK_COMPACT = /^(?:[A-Za-z0-9_-]{8,128}\.[A-Za-z0-9_-]{8,128}|[A-Za-z0-9_-]{8,128})$/;
const FORMULAIRE_QUERY_KEYS = new Set(['pharmacy', 'lang', 'l']);
const SHORT_QUERY_KEYS = new Set(['l', 'lang', 'c']);
const QR_HASH_KEYS = new Set(['mode', 'patient', 'v', 'pk', 'pn', 'offline']);

const DEST_COOLDOWN_MS = 60_000;
const DEST_WINDOW_MS = 15 * 60_000;
const DEST_WINDOW_LIMIT = 3;
const IP_WINDOW_MS = 60 * 60_000;
const SMS_HOURLY_LIMIT = 30;
const EMAIL_HOURLY_LIMIT = 60;
const GLOBAL_SMS_HOURLY_LIMIT = 150;
const GLOBAL_EMAIL_HOURLY_LIMIT = 300;
const MAX_RATE_LIMIT_ENTRIES = 2000;

const destSendLog = new Map();
const ipSendLog = new Map();
const globalSendLog = new Map();

async function hasValidInboxSession(env, request) {
  const db = env?.REMOTE_VAULT_DB;
  if (!db || typeof db.prepare !== 'function') return false;
  const token = String(request.headers.get('x-ps-inbox-token') ?? '').trim();
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  const hash = await sha256Hex(`pubinbox-sess|${token}`);
  let row = null;
  try {
    row = await db.prepare(
      'SELECT vault_id, expires_at FROM remote_vault_sessions WHERE session_hash = ?',
    ).bind(hash).first();
  } catch {
    return false;
  }
  if (!row) return false;
  if (Number(row.expires_at ?? 0) <= Date.now()) {
    try {
      await db.prepare('DELETE FROM remote_vault_sessions WHERE session_hash = ?').bind(hash).run();
    } catch { /* ignore */ }
    return false;
  }
  return /^pub-[a-f0-9]{32}$/.test(String(row.vault_id ?? ''));
}

async function hasLiveAuthGate(env, request) {
  if (typeof env?.DIRECT_LINK_AUTH_TOKEN === 'string' && env.DIRECT_LINK_AUTH_TOKEN.trim()) return true;
  if (typeof env?.TURNSTILE_SECRET_KEY === 'string' && env.TURNSTILE_SECRET_KEY.trim()) return true;
  return hasValidInboxSession(env, request);
}

function emailConfigReason(env) {
  if (!isSelfHostedMode(env)) return 'self-hosted-only';
  if (smtpConfigured(env)) return null;
  return (Boolean(emailConfigured(env) && emailFrom(env))) ? null : 'missing-configuration';
}

function buildDirectLinkSmtpEmail({ url, pharmacyName, locale }) {
  const isEn = locale === 'en';
  const label = pharmacyName || 'Pharmasoins';
  const subject = isEn ? `${label} — Follow-up link` : `${label} — Lien de suivi`;
  const text = isEn
    ? `Hello,\n\n${label} shared a secure follow-up link:\n${url}\n\nDo not reply with medical information.\nEmergency: 911 · Info-Santé 811, option 1.`
    : `Bonjour,\n\n${label} vous a transmis un lien de suivi sécurisé :\n${url}\n\nNe répondez pas avec des informations médicales.\nUrgence : 911 · Info-Santé 811, option 1.`;
  return { subject, text };
}

function pruneRateMap(map, windowMs, now) {
  for (const [key, entries] of map) {
    const active = entries.filter((entry) => entry.ts > now - windowMs);
    if (active.length === 0) map.delete(key);
    else if (active.length !== entries.length) map.set(key, active);
  }
  while (map.size > MAX_RATE_LIMIT_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function reserveMarker(map, key, windowMs, marker) {
  const existing = (map.get(key) ?? []).filter((entry) => entry.ts > marker.ts - windowMs);
  existing.push(marker);
  map.delete(key);
  map.set(key, existing);
}

function removeMarker(map, key, marker) {
  const list = map.get(key);
  if (!Array.isArray(list)) return;
  const idx = list.indexOf(marker);
  if (idx >= 0) list.splice(idx, 1);
  if (list.length === 0) map.delete(key);
}

function validUniqueQuery(searchParams, allowedKeys) {
  const seen = new Set();
  for (const key of searchParams.keys()) {
    if (!allowedKeys.has(key) || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function validWaitingRoomHash(rawHash) {
  if (!rawHash || !rawHash.startsWith('#')) return false;
  let hashParams;
  try {
    hashParams = new URLSearchParams(rawHash.slice(1));
  } catch {
    return false;
  }
  const seen = new Set();
  for (const key of hashParams.keys()) {
    if (!QR_HASH_KEYS.has(key) || seen.has(key)) return false;
    seen.add(key);
  }
  if (hashParams.get('mode') !== 'qr') return false;
  if (hashParams.get('patient') !== '1') return false;
  if (!HEX_32.test(hashParams.get('v') ?? '')) return false;
  if (!PK_COMPACT.test(hashParams.get('pk') ?? '')) return false;
  if (hashParams.has('pn')) {
    const pn = hashParams.get('pn') ?? '';
    if (!pn || pn.length > 160 || /[\u0000-\u001f\u007f]/.test(pn)) return false;
  }
  if (hashParams.has('offline') && hashParams.get('offline') !== '1') return false;
  return true;
}

function validDirectLinkUrl(rawUrl, expectedOrigin, maxLen = MAX_URL_LENGTH) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const originOk = parsed.origin === expectedOrigin || parsed.origin === 'https://pharmasoins.ca';
  if (!originOk) return null;

  if (parsed.pathname === '/formulaire') {
    if (!validUniqueQuery(parsed.searchParams, FORMULAIRE_QUERY_KEYS)) return null;
    const pharmacy = parsed.searchParams.get('pharmacy');
    if (parsed.searchParams.has('pharmacy')) {
      if (!VALID_PHARMACY_ID.test(pharmacy ?? '') || pharmacy === '.' || pharmacy === '..') return null;
    }
    for (const langKey of ['lang', 'l']) {
      if (parsed.searchParams.has(langKey) && !ALLOWED_LOCALES.has(parsed.searchParams.get(langKey) ?? '')) {
        return null;
      }
    }
    if (parsed.hash === '') {
      return parsed.searchParams.has('pharmacy') ? parsed.toString() : null;
    }
    return validWaitingRoomHash(parsed.hash) ? parsed.toString() : null;
  }

  const shortMatch = SHORT_LINK_PATH.exec(parsed.pathname);
  if (shortMatch && shortMatch[1] !== '.' && shortMatch[1] !== '..') {
    if (parsed.hash !== '') return null;
    if (!validUniqueQuery(parsed.searchParams, SHORT_QUERY_KEYS)) return null;
    for (const langKey of ['l', 'lang']) {
      if (parsed.searchParams.has(langKey) && !ALLOWED_LOCALES.has(parsed.searchParams.get(langKey) ?? '')) {
        return null;
      }
    }
    if (parsed.searchParams.has('c') && !ALLOWED_CATEGORIES.has(parsed.searchParams.get('c') ?? '')) {
      return null;
    }
    return parsed.toString();
  }

  return null;
}

export const onRequest = async (context) => {
  const { request, env = {}, fetchImpl = fetch } = context ?? {};
  const waitUntil = bindWaitUntil(context);
  const reqUrl = new URL(request.url);
  const loopback = isLoopbackHost(reqUrl.hostname);

  if (request.method === 'GET') {
    const simulatedFallback = env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures';
    const liveAllowed = loopback || await hasLiveAuthGate(env, request);
    const emailReady = isSelfHostedMode(env) && (smtpConfigured(env) || Boolean(emailConfigured(env) && emailFrom(env)));
    const smsReady = isSelfHostedMode(env) && Boolean(smsConfigured(env));
    const emailMode = emailReady
      ? (liveAllowed ? 'live' : 'auth-required')
      : (simulatedFallback ? 'simulated' : 'unavailable');
    const smsMode = smsReady
      ? (liveAllowed ? 'live' : 'auth-required')
      : (simulatedFallback ? 'simulated' : 'unavailable');
    const emailReason = emailMode === 'auth-required'
      ? 'auth-required'
      : (emailMode === 'unavailable' ? emailConfigReason(env) : null);
    const smsReason = smsMode === 'auth-required'
      ? 'auth-required'
      : (smsMode === 'unavailable' ? smsConfigReason(env) : null);
    return apiJson(200, {
      ok: true,
      email: {
        ready: emailMode === 'live' || emailMode === 'simulated',
        mode: emailMode,
        ...(emailReason ? { reason: emailReason } : {}),
      },
      sms: {
        ready: smsMode === 'live' || smsMode === 'simulated',
        mode: smsMode,
        ...(smsReason ? { reason: smsReason } : {}),
      },
    });
  }

  if (request.method !== 'POST') {
    return apiJson(405, { ok: false, code: 'method-not-allowed' }, { allow: 'GET, POST' });
  }

  const originCheck = checkSameOriginPost(request);
  if (!originCheck.ok) {
    return apiJson(403, { ok: false, code: originCheck.code });
  }

  let body;
  try {
    ({ data: body } = await readBoundedJsonWithSize(request, MAX_BODY_BYTES));
  } catch (err) {
    return apiJson(err?.message === 'body-too-large' ? 413 : 400, {
      ok: false,
      code: err?.message === 'body-too-large' ? 'body-too-large' : 'request-invalid',
    });
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return apiJson(400, { ok: false, code: 'request-invalid' });
  }
  if (!Object.keys(body).every((k) => ALLOWED_BODY_KEYS.has(k))) {
    return apiJson(400, { ok: false, code: 'request-invalid' });
  }
  if (body.pharmacyName !== undefined && body.pharmacyName !== null && typeof body.pharmacyName !== 'string') {
    return apiJson(400, { ok: false, code: 'request-invalid' });
  }
  if (body.locale !== undefined && body.locale !== null && typeof body.locale !== 'string') {
    return apiJson(400, { ok: false, code: 'request-invalid' });
  }
  if (body.turnstileToken !== undefined && body.turnstileToken !== null && typeof body.turnstileToken !== 'string') {
    return apiJson(400, { ok: false, code: 'request-invalid' });
  }

  const channel = body.channel === 'sms' || body.channel === 'email' ? body.channel : null;
  if (!channel) {
    return apiJson(400, { ok: false, code: 'channel-invalid' });
  }

  const rawDest = typeof body.destination === 'string' ? body.destination.trim() : '';
  let normalizedDest = null;
  if (channel === 'email') {
    const lowered = rawDest.toLowerCase();
    if (!lowered || lowered.length > 254 || !EMAIL_BASIC.test(lowered)) {
      return apiJson(400, { ok: false, code: 'email-invalid' });
    }
    normalizedDest = lowered;
  } else {
    normalizedDest = normalizeSmsDestination(rawDest);
    if (!normalizedDest) {
      return apiJson(400, { ok: false, code: 'phone-invalid' });
    }
  }

  const safeUrl = validDirectLinkUrl(body.url, reqUrl.origin, channel === 'sms' ? MAX_SMS_URL_LENGTH : MAX_URL_LENGTH);
  if (!safeUrl) {
    return apiJson(400, { ok: false, code: 'url-invalid' });
  }

  if (channel === 'sms' && !isSelfHostedMode(env) && env?.CONSULTATION_PHARMACY_MODE !== 'isolated-fixtures') {
    return apiJson(503, { ok: false, code: 'sms-unavailable', reason: 'self-hosted-only' });
  }
  if (channel === 'email' && !isSelfHostedMode(env) && env?.CONSULTATION_PHARMACY_MODE !== 'isolated-fixtures') {
    return apiJson(503, { ok: false, code: 'email-unavailable', reason: 'self-hosted-only' });
  }

  const channelLiveConfigured = channel === 'sms'
    ? (isSelfHostedMode(env) && Boolean(smsConfigured(env)))
    : (isSelfHostedMode(env) && (smtpConfigured(env) || Boolean(emailConfigured(env) && emailFrom(env))));
  if (!channelLiveConfigured && env?.CONSULTATION_PHARMACY_MODE !== 'isolated-fixtures') {
    return apiJson(503, { ok: false, code: channel === 'sms' ? 'sms-unavailable' : 'email-unavailable' });
  }
  const rawIp = normalizeRateKey(clientIpFromRequest(request));
  if (channelLiveConfigured && !loopback) {
    const expectedToken = typeof env?.DIRECT_LINK_AUTH_TOKEN === 'string' ? env.DIRECT_LINK_AUTH_TOKEN.trim() : '';
    const presentedToken = request.headers.get('x-ps-direct-link-token')?.trim() ?? '';
    const tokenOk = Boolean(expectedToken && constantTimeStringEqual(presentedToken, expectedToken));
    const turnstileOk = !tokenOk && env?.TURNSTILE_SECRET_KEY
      ? await verifyTurnstile(env.TURNSTILE_SECRET_KEY, body.turnstileToken, rawIp, fetchImpl)
      : false;
    const inboxSessionOk = !tokenOk && !turnstileOk
      ? await hasValidInboxSession(env, request)
      : false;
    if (!tokenOk && !turnstileOk && !inboxSessionOk) {
      return apiJson(403, { ok: false, code: 'direct-link-auth-required' });
    }
  }

  if (!loopback && env?.CONSULTATION_PHARMACY_MODE !== 'isolated-fixtures'
      && describeRateLimitBackend(env) === 'memory') {
    return apiJson(503, { ok: false, code: 'rate-limit-backend-required' });
  }

  const now = Date.now();
  const destHash = await sha256Hex(`direct-link:dest:${channel}:${normalizedDest}`);
  const ipHash = await sha256Hex(`direct-link:ip:${channel}:${rawIp}`);
  const hourlyLimit = channel === 'sms' ? SMS_HOURLY_LIMIT : EMAIL_HOURLY_LIMIT;
  const rawGlobalCap = channel === 'sms'
    ? Number(env?.DIRECT_LINK_MAX_SMS_PER_HOUR || GLOBAL_SMS_HOURLY_LIMIT)
    : Number(env?.DIRECT_LINK_MAX_EMAIL_PER_HOUR || GLOBAL_EMAIL_HOURLY_LIMIT);
  const globalLimit = Number.isFinite(rawGlobalCap) && rawGlobalCap > 0
    ? rawGlobalCap
    : (channel === 'sms' ? GLOBAL_SMS_HOURLY_LIMIT : GLOBAL_EMAIL_HOURLY_LIMIT);

  const db = env?.RATE_LIMIT_DB || env?.REMOTE_VAULT_DB || env?.CONSULTATION_DB;
  let usedDurable = false;
  const durableReserved = [];
  const rollbackDurable = async () => {
    for (const entry of durableReserved) {
      await releaseDurableRateLimit(env, entry.bucket, entry.key, { windowMs: entry.windowMs, now });
    }
  };

  if (typeof env?.RL?.limit === 'function' || typeof db?.prepare === 'function') {
    const tiers = [
      { bucket: `direct-link-dest-cd:${channel}`, key: destHash, limit: 1, windowMs: DEST_COOLDOWN_MS, code: 'recipient-rate-limited' },
      { bucket: `direct-link-dest-win:${channel}`, key: destHash, limit: DEST_WINDOW_LIMIT, windowMs: DEST_WINDOW_MS, code: 'recipient-rate-limited' },
      { bucket: `direct-link-ip:${channel}`, key: ipHash, limit: hourlyLimit, windowMs: IP_WINDOW_MS, code: 'pharmacy-rate-limited' },
      { bucket: `direct-link-global:${channel}`, key: 'global', limit: globalLimit, windowMs: IP_WINDOW_MS, code: 'pharmacy-rate-limited' },
    ];
    for (const tier of tiers) {
      const check = await takeDurableRateLimit(env, tier.bucket, tier.key, {
        limit: tier.limit,
        windowMs: tier.windowMs,
        now,
      });
      if (check.backend === 'memory') {
        usedDurable = false;
        break;
      }
      usedDurable = true;
      if (!check.allowed) {
        await rollbackDurable();
        return apiJson(
          429,
          { ok: false, code: tier.code, retryAfterSec: check.retryAfterSec },
          { 'retry-after': String(check.retryAfterSec) },
        );
      }
      durableReserved.push(tier);
    }
  }

  let memMarker = null;
  if (!usedDurable) {
    // Synchronous reserve-before-send closes concurrent check-then-act races inside the isolate.
    pruneRateMap(destSendLog, DEST_WINDOW_MS, now);
    pruneRateMap(ipSendLog, IP_WINDOW_MS, now);
    pruneRateMap(globalSendLog, IP_WINDOW_MS, now);

    const recentDest = (destSendLog.get(destHash) ?? []).filter((entry) => entry.ts > now - DEST_WINDOW_MS);
    if (recentDest.length > 0) {
      const latest = recentDest[recentDest.length - 1].ts;
      if (latest > now - DEST_COOLDOWN_MS) {
        const retryAfterSec = Math.max(1, Math.ceil((latest + DEST_COOLDOWN_MS - now) / 1000));
        return apiJson(429, { ok: false, code: 'recipient-rate-limited', retryAfterSec }, { 'retry-after': String(retryAfterSec) });
      }
      if (recentDest.length >= DEST_WINDOW_LIMIT) {
        const oldest = recentDest[0].ts;
        const retryAfterSec = Math.max(1, Math.ceil((oldest + DEST_WINDOW_MS - now) / 1000));
        return apiJson(429, { ok: false, code: 'recipient-rate-limited', retryAfterSec }, { 'retry-after': String(retryAfterSec) });
      }
    }

    const recentIp = (ipSendLog.get(ipHash) ?? []).filter((entry) => entry.ts > now - IP_WINDOW_MS);
    if (recentIp.length >= hourlyLimit) {
      const oldest = recentIp[0].ts;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + IP_WINDOW_MS - now) / 1000));
      return apiJson(429, { ok: false, code: 'pharmacy-rate-limited', retryAfterSec }, { 'retry-after': String(retryAfterSec) });
    }

    const recentGlobal = (globalSendLog.get(channel) ?? []).filter((entry) => entry.ts > now - IP_WINDOW_MS);
    if (recentGlobal.length >= globalLimit) {
      const oldest = recentGlobal[0].ts;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + IP_WINDOW_MS - now) / 1000));
      return apiJson(429, { ok: false, code: 'pharmacy-rate-limited', retryAfterSec }, { 'retry-after': String(retryAfterSec) });
    }

    memMarker = { ts: now };
    reserveMarker(destSendLog, destHash, DEST_WINDOW_MS, memMarker);
    reserveMarker(ipSendLog, ipHash, IP_WINDOW_MS, memMarker);
    reserveMarker(globalSendLog, channel, IP_WINDOW_MS, memMarker);
  }

  const cleanPharmacyName = typeof body.pharmacyName === 'string'
    ? body.pharmacyName.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
    : '';
  const pharmacyName = cleanPharmacyName || null;
  const locale = body.locale === 'en' ? 'en' : 'fr';

  const sendResult = channel === 'sms'
    ? await sendDirectLinkSms(env, { to: normalizedDest, url: safeUrl, pharmacyName, locale }, fetchImpl)
    : (smtpConfigured(env)
        ? await sendSmtpEmail(env, { to: normalizedDest, ...buildDirectLinkSmtpEmail({ url: safeUrl, pharmacyName, locale }) })
        : await sendDirectLinkEmail(env, { to: normalizedDest, url: safeUrl, pharmacyName, locale }, fetchImpl));

  if (!sendResult?.ok) {
    if (usedDurable) await rollbackDurable();
    if (memMarker) {
      removeMarker(destSendLog, destHash, memMarker);
      removeMarker(ipSendLog, ipHash, memMarker);
      removeMarker(globalSendLog, channel, memMarker);
    }
    const code = String(sendResult?.code || `${channel}-failed`);
    const status = code.endsWith('-unavailable') ? 503 : (code.endsWith('-invalid') ? 400 : 502);
    return apiJson(status, {
      ok: false,
      code,
      ...(sendResult?.providerCode ? { detailCode: sendResult.providerCode } : {}),
    });
  }

  if (sendResult.simulated !== true) {
    await recordUsageCount(
      env,
      channel === 'sms' ? USAGE_METRICS.DIRECT_LINKS_SMS : USAGE_METRICS.DIRECT_LINKS_EMAIL,
      { now, waitUntil },
    );
  }

  return apiJson(200, {
    ok: true,
    sent: true,
    channel,
    simulated: sendResult.simulated === true,
    url: safeUrl,
    ...(channel === 'sms' ? { segments: sendResult.segments ?? 1, gsm7: sendResult.gsm7 === true } : {}),
  });
};
