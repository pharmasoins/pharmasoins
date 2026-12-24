// Pluggable server-side zero-PHI SMS dispatcher (self-hosted pharmacies only).
// Runs strict zero-PHI validation BEFORE dispatching to SMS_PROVIDER (webhook | pingram | voipms | telnyx).
// Public hosted pharmasoins.ca keeps server-side SMS disabled unless SELF_HOSTED_MODE=true.
import {
  composeDirectLinkSms,
  isGsm7,
  normalizeSmsDestination,
  resetSmsSenderCacheForTests,
  sendTelnyxSms,
  smsFrom,
  telnyxConfigured,
  toGsm7Safe,
} from './adapters/telnyx.mjs';
import { sendWebhookSms, webhookSmsConfigured } from './adapters/webhook.mjs';
import { pingramSmsConfigured, sendPingramSms } from './adapters/pingram.mjs';
import { sendVoipmsSms, voipmsSmsConfigured } from './adapters/voipms.mjs';

export const SUPPORTED_SMS_PROVIDERS = Object.freeze(['webhook', 'pingram', 'voipms', 'telnyx']);
const SUPPORTED_SET = new Set(SUPPORTED_SMS_PROVIDERS);
const LINK = /^https?:\/\//;

const SMS_PII_PATTERNS = Object.freeze([
  { kind: 'ramq', regex: /\b[A-Z]{4}\s?-?\s?\d{4}\s?-?\s?\d{4}\b/i },
  { kind: 'email', regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i },
  { kind: 'postal', regex: /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]\s?-?\s?\d[ABCEGHJ-NPRSTV-Z]\d\b/i },
  { kind: 'dob', regex: /\b(?:(?:19\d{2}|20[0-2]\d)[-/](?:0?[1-9]|1[0-2])[-/](?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])[-/](?:0?[1-9]|1[0-2])[-/](?:19\d{2}|20[0-2]\d))\b/ },
  { kind: 'labeled-name', regex: /\b(?:patient|patiente|nom|prénom|prenom|M\.|Mme|Mr\.|Mrs\.)\s*[:=]?\s*[A-ZÀ-Ö][a-zà-öø-ÿ'-]{1,}/i },
]);
const SMS_CLINICAL_RE = /\b(?:diagnostic|diagnosis|ordonnance|prescription|posologie|dosage|mg|mcg|mL|comprimé|gélule|antibiotique|antibiotic|valacyclovir|amoxicillin|amoxicilline|azithromycine|azithromycin|warfarin|warfarine|insuline|insulin|metformine|metformin|prednisone|ozempic|infection|zona|shingles|urinair|cystite|herpès|chlamydia|gonorrh|vih|hiv|grossesse|pregnant|asthme|diabète|diabetes|hypertension|cancer|dépression|anxiété|douleur|fièvre|fever|symptôme|symptom|résultat de lab|lab result|crcl|dfge|inr)\b/i;

export {
  composeDirectLinkSms,
  isGsm7,
  normalizeSmsDestination,
  resetSmsSenderCacheForTests,
  smsFrom,
  toGsm7Safe,
};

export function isSelfHostedMode(env) {
  return String(env?.SELF_HOSTED_MODE ?? '').trim().toLowerCase() === 'true';
}

export function resolveSmsProvider(env) {
  const explicit = String(env?.SMS_PROVIDER ?? '').trim().toLowerCase();
  if (explicit) return SUPPORTED_SET.has(explicit) ? explicit : 'unsupported';
  if (telnyxConfigured(env)) return 'telnyx';
  if (pingramSmsConfigured(env)) return 'pingram';
  if (voipmsSmsConfigured(env)) return 'voipms';
  if (webhookSmsConfigured(env)) return 'webhook';
  return 'telnyx';
}

export function validateZeroPhiSmsContent(text) {
  const clean = String(text ?? '').trim();
  if (!clean) return { ok: false, reasons: ['empty'] };
  if (clean.length > 640) return { ok: false, reasons: ['too-long'] };
  const withoutUrls = clean.replace(/https?:\/\/\S+/gi, ' ');
  const reasons = [];
  for (const rule of SMS_PII_PATTERNS) {
    if (rule.regex.test(withoutUrls)) reasons.push(rule.kind);
  }
  if (SMS_CLINICAL_RE.test(withoutUrls)) reasons.push('clinical-term');
  return { ok: reasons.length === 0, reasons };
}

export function smsConfigured(env) {
  const provider = resolveSmsProvider(env);
  if (provider === 'webhook') return webhookSmsConfigured(env);
  if (provider === 'pingram') return pingramSmsConfigured(env);
  if (provider === 'voipms') return voipmsSmsConfigured(env);
  if (provider === 'telnyx') return telnyxConfigured(env);
  return false;
}

export function smsSelfHostedReady(env) {
  return isSelfHostedMode(env) && smsConfigured(env);
}

export function smsConfigReason(env) {
  if (!isSelfHostedMode(env)) return 'self-hosted-only';
  const provider = resolveSmsProvider(env);
  if (provider === 'unsupported') return 'unsupported-provider';
  if (provider === 'telnyx') {
    const keyOk = typeof env?.TELNYX_API_KEY === 'string' && env.TELNYX_API_KEY.trim().length >= 10;
    if (!keyOk) return 'missing-api-key';
    const fromOk = typeof env?.TELNYX_FROM === 'string' && env.TELNYX_FROM.trim().length > 0;
    const profileOk = typeof env?.TELNYX_MESSAGING_PROFILE_ID === 'string' && env.TELNYX_MESSAGING_PROFILE_ID.trim().length > 0;
    return (fromOk || profileOk) ? null : 'missing-sender';
  }
  return smsConfigured(env) ? null : 'missing-configuration';
}

export async function sendSms(env, {
  to, url = '', message = '', pharmacyName = null, locale = 'fr',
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

  // Enforce Zero-PHI BEFORE checking provider credentials or firing any network call.
  const guard = validateZeroPhiSmsContent(text);
  if (!guard.ok) {
    return { ok: false, code: 'sms-phi-blocked', reasons: guard.reasons };
  }

  const simulated = env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures';
  if (!isSelfHostedMode(env) && !simulated) {
    return { ok: false, code: 'sms-unavailable', reason: 'self-hosted-only' };
  }

  const provider = resolveSmsProvider(env);
  if (!smsConfigured(env)) {
    if (simulated) {
      return {
        ok: true,
        simulated: true,
        provider: provider === 'unsupported' ? 'simulated' : provider,
        to: destination,
        from: smsFrom(env),
        text,
        url: cleanUrl,
        segments,
        gsm7,
      };
    }
    return { ok: false, code: 'sms-unavailable', reason: smsConfigReason(env) || 'missing-configuration' };
  }

  if (provider === 'webhook') {
    const res = await sendWebhookSms(env, { to: destination, message: text, url: cleanUrl }, fetchImpl);
    return res.ok ? { ...res, segments, gsm7 } : res;
  }
  if (provider === 'pingram') {
    const res = await sendPingramSms(env, { to: destination, message: text }, fetchImpl);
    return res.ok ? { ...res, segments, gsm7 } : res;
  }
  if (provider === 'voipms') {
    const res = await sendVoipmsSms(env, { to: destination, message: text }, fetchImpl);
    return res.ok ? { ...res, segments, gsm7 } : res;
  }
  return sendTelnyxSms(env, { to: destination, url: cleanUrl, message: text, pharmacyName: cleanPharmacy, locale }, fetchImpl);
}

export async function sendDirectLinkSms(env, params = {}, fetchImpl = fetch) {
  return sendSms(env, params, fetchImpl);
}
