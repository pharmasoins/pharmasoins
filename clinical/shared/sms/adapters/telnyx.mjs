// Telnyx Messaging v2 SMS adapter (server-side only; zero PHI).
// Uses pure GSM-7 encoding, cached profile sender lookup, and sanitized error codes.
import { normalizePhone } from '../../phone.mjs';

const TELNYX_ENDPOINT = 'https://api.telnyx.com/v2/messages';
const TELNYX_PROFILE_BASE = 'https://api.telnyx.com/v2/messaging_profiles';
const PROFILE_SENDER_TTL_MS = 10 * 60_000;
const MAX_SENDER_CACHE = 64;
const profileSenderCache = new Map();
const LINK = /^https?:\/\//;
const E164_OTHER = /^\+[1-9]\d{7,14}$/;

export function resetSmsSenderCacheForTests() {
  profileSenderCache.clear();
}

function getCachedProfileSender(cacheKey, now = Date.now()) {
  if (!cacheKey) return null;
  const entry = profileSenderCache.get(cacheKey);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    profileSenderCache.delete(cacheKey);
    return null;
  }
  return entry.number;
}

function cacheProfileSender(cacheKey, number, now = Date.now()) {
  if (!cacheKey || !number) return;
  while (profileSenderCache.size >= MAX_SENDER_CACHE) {
    const oldestKey = profileSenderCache.keys().next().value;
    if (oldestKey === undefined) break;
    profileSenderCache.delete(oldestKey);
  }
  profileSenderCache.delete(cacheKey);
  profileSenderCache.set(cacheKey, { number, expiresAt: now + PROFILE_SENDER_TTL_MS });
}

async function resolveProfileSenderNumber(env, profileId, fetchImpl) {
  const apiKey = typeof env?.TELNYX_API_KEY === 'string' ? env.TELNYX_API_KEY.trim() : '';
  if (!apiKey || !profileId || typeof fetchImpl !== 'function') return null;
  try {
    const url = `${TELNYX_PROFILE_BASE}/${encodeURIComponent(profileId)}/phone_numbers?page[size]=10`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: 'application/json',
      },
    });
    if (!res?.ok) return null;
    const data = await res.json().catch(() => null);
    const list = Array.isArray(data?.data) ? data.data : [];
    const normalized = list
      .map((entry) => ({
        number: normalizeSmsDestination(entry?.phone_number)
          || (E164_OTHER.test(String(entry?.phone_number ?? '').trim()) ? String(entry.phone_number).trim() : null),
        twoWay: entry?.features?.sms?.domestic_two_way === true,
      }))
      .filter((entry) => Boolean(entry.number));
    const chosen = normalized.find((entry) => entry.twoWay)?.number || normalized[0]?.number || null;
    if (chosen) cacheProfileSender(`${profileId}:${apiKey.slice(-6)}`, chosen);
    return chosen;
  } catch {
    return null;
  }
}

async function extractTelnyxErrorCode(res) {
  try {
    const body = await res?.json?.();
    const first = Array.isArray(body?.errors) ? body.errors[0] : null;
    const raw = String(first?.code ?? '').trim();
    return /^[A-Za-z0-9_-]{2,24}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

// Basic GSM 03.38 7-bit alphabet (plus space, CR/LF, and safe ASCII punctuation).
const GSM7_BASIC_RE = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà]*$/;

const FOLD_TO_GSM7 = new Map([
  ['’', "'"], ['‘', "'"], ['‚', "'"], ['`', "'"], ['´', "'"],
  ['“', '"'], ['”', '"'], ['„', '"'], ['«', '"'], ['»', '"'],
  ['—', '-'], ['–', '-'], ['−', '-'], ['·', '-'], ['•', '-'],
  ['à', 'à'], ['â', 'a'], ['á', 'a'], ['ã', 'a'],
  ['À', 'A'], ['Â', 'A'], ['Á', 'A'], ['Ã', 'A'], ['Ä', 'Ä'],
  ['ç', 'c'], ['Ç', 'Ç'],
  ['é', 'é'], ['è', 'è'], ['ê', 'e'], ['ë', 'e'],
  ['É', 'É'], ['È', 'E'], ['Ê', 'E'], ['Ë', 'E'],
  ['ì', 'ì'], ['î', 'i'], ['ï', 'i'], ['í', 'i'],
  ['Ì', 'I'], ['Î', 'I'], ['Ï', 'I'], ['Í', 'I'],
  ['ñ', 'ñ'], ['Ñ', 'Ñ'],
  ['ò', 'ò'], ['ô', 'o'], ['ó', 'o'], ['õ', 'o'],
  ['Ò', 'O'], ['Ô', 'O'], ['Ó', 'O'], ['Õ', 'O'], ['Ö', 'Ö'],
  ['ù', 'ù'], ['û', 'u'], ['ú', 'u'],
  ['Ù', 'U'], ['Û', 'U'], ['Ú', 'U'], ['Ü', 'Ü'],
  ['ÿ', 'y'], ['Ÿ', 'Y'],
  ['œ', 'oe'], ['Œ', 'OE'],
]);

/** Normalize North American 10-digit or international E.164 sender number, or null. */
export function smsFrom(env) {
  const raw = typeof env?.TELNYX_FROM === 'string' ? env.TELNYX_FROM.trim() : '';
  if (!raw) return null;
  const na = normalizePhone(raw);
  if (na) return `+1${na}`;
  const compact = raw.replace(/[\s().-]/g, '');
  return E164_OTHER.test(compact) ? compact : null;
}

/** True when Telnyx API key and at least a sender number or messaging profile ID are configured. */
export function telnyxConfigured(env) {
  const keyOk = typeof env?.TELNYX_API_KEY === 'string' && env.TELNYX_API_KEY.trim().length >= 10;
  if (!keyOk) return false;
  const profileOk = typeof env?.TELNYX_MESSAGING_PROFILE_ID === 'string' && env.TELNYX_MESSAGING_PROFILE_ID.trim().length > 0;
  return Boolean(smsFrom(env) || profileOk);
}

/** Normalize destination to E.164 (`+1XXXXXXXXXX` for NA numbers). */
export function normalizeSmsDestination(value) {
  if (typeof value !== 'string') return null;
  const digits = normalizePhone(value.trim());
  return digits ? `+1${digits}` : null;
}

/** Verify every character fits in basic GSM-7 (no UCS-2 downgrade). */
export function isGsm7(value) {
  return typeof value === 'string' && GSM7_BASIC_RE.test(value);
}

/** Transliterate French/typography characters outside GSM-7 into safe GSM-7 equivalents. */
export function toGsm7Safe(value, maxLen = 40) {
  const raw = String(value ?? '').normalize('NFC');
  let mapped = '';
  for (const ch of raw) {
    if (FOLD_TO_GSM7.has(ch)) {
      mapped += FOLD_TO_GSM7.get(ch);
    } else if (GSM7_BASIC_RE.test(ch) && ch !== '\n' && ch !== '\r') {
      mapped += ch;
    } else if (/\s/.test(ch)) {
      mapped += ' ';
    } else {
      const stripped = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      for (const part of stripped) {
        if (GSM7_BASIC_RE.test(part) && part !== '\n' && part !== '\r') mapped += part;
      }
    }
  }
  const collapsed = mapped.replace(/\s+/g, ' ').trim();
  if (!maxLen || collapsed.length <= maxLen) return collapsed;
  return collapsed.slice(0, maxLen).trim();
}

const UTF8_ENC = new TextEncoder();

function gsm7SafeUrl(rawUrl) {
  const s = String(rawUrl ?? '').trim();
  let out = '';
  for (const ch of s) {
    if (ch !== '\n' && ch !== '\r' && GSM7_BASIC_RE.test(ch)) {
      out += ch;
    } else {
      for (const byte of UTF8_ENC.encode(ch)) {
        out += '%' + byte.toString(16).toUpperCase().padStart(2, '0');
      }
    }
  }
  return out;
}

export function composeDirectLinkSms({ url, pharmacyName = 'Pharmasoins', locale = 'fr' } = {}) {
  const isEn = locale === 'en';
  const safeUrl = gsm7SafeUrl(url);
  const build = (namePart) => (isEn
    ? `${namePart}: fill your Pharmasoins form here: ${safeUrl} (Emergency 911)`
    : `${namePart} : remplissez votre formulaire Pharmasoins ici : ${safeUrl} (Urgence 911)`);
  let safeName = toGsm7Safe(pharmacyName, 40) || 'Pharmasoins';
  let text = build(safeName);
  if (text.length > 160) {
    const budget = Math.max(0, 160 - build('').length);
    safeName = budget >= 4 ? toGsm7Safe(pharmacyName, budget) || 'Rx' : '';
    text = safeName
      ? build(safeName)
      : (isEn ? `Fill your Pharmasoins form: ${safeUrl} (911)` : `Formulaire Pharmasoins : ${safeUrl} (911)`);
  }
  return text;
}

export async function sendTelnyxSms(env, {
  to, url, message, pharmacyName = null, locale = 'fr',
} = {}, fetchImpl = fetch) {
  const destination = normalizeSmsDestination(typeof to === 'string' ? to : '');
  if (!destination) return { ok: false, code: 'phone-invalid' };
  const cleanUrl = typeof url === 'string' ? url.trim() : '';
  if (cleanUrl && !LINK.test(cleanUrl)) return { ok: false, code: 'url-invalid' };
  const cleanPharmacy = typeof pharmacyName === 'string'
    ? pharmacyName.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    : '';
  const text = typeof message === 'string' && message.trim()
    ? message.trim()
    : composeDirectLinkSms({ url: cleanUrl, pharmacyName: cleanPharmacy || 'Pharmasoins', locale });
  const gsm7 = isGsm7(text);
  const segments = text.length <= 160 ? 1 : Math.ceil(text.length / 153);
  const from = smsFrom(env);
  const profileId = typeof env?.TELNYX_MESSAGING_PROFILE_ID === 'string' && env.TELNYX_MESSAGING_PROFILE_ID.trim()
    ? env.TELNYX_MESSAGING_PROFILE_ID.trim()
    : null;

  if (!telnyxConfigured(env)) {
    return { ok: false, code: 'sms-unavailable' };
  }

  const apiKey = typeof env?.TELNYX_API_KEY === 'string' ? env.TELNYX_API_KEY.trim() : '';
  const senderCacheKey = profileId ? `${profileId}:${apiKey.slice(-6)}` : '';
  let sender = from || getCachedProfileSender(senderCacheKey);
  let payload = null;
  try {
    const postSms = (senderNumber) => fetchImpl(TELNYX_ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        ...(senderNumber ? { from: senderNumber } : {}),
        ...(profileId ? { messaging_profile_id: profileId } : {}),
        to: destination,
        text,
        type: 'SMS',
        auto_detect: false,
      }),
    });

    let res = await postSms(sender);
    if (!res?.ok && !sender && profileId && res?.status >= 400 && res?.status < 500) {
      const resolved = await resolveProfileSenderNumber(env, profileId, fetchImpl);
      if (resolved) {
        sender = resolved;
        res = await postSms(sender);
      }
    }
    if (!res?.ok) {
      const providerCode = await extractTelnyxErrorCode(res);
      return { ok: false, code: 'sms-failed', ...(providerCode ? { providerCode } : {}) };
    }
    try { payload = await res.json(); } catch { payload = null; }
  } catch {
    return { ok: false, code: 'sms-failed' };
  }

  return {
    ok: true,
    simulated: false,
    provider: 'telnyx',
    id: payload?.data?.id ?? null,
    segments,
    gsm7,
  };
}
