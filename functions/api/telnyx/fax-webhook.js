// Cloudflare Pages Function: Telnyx Programmable Fax webhook receiver.
//
// Verifies every incoming POST with Telnyx's Ed25519 signature (`telnyx-signature-ed25519` over
// `${telnyx-timestamp}|${rawBody}`) and enforces a strict zero-PHI contract: phone numbers,
// media URLs, client_state and document contents are never read, logged or echoed.

import { apiJson, readBoundedBytes, sha256Hex, takeDurableRateLimit } from '../../../cloudflare/worker/pages-guard.mjs';

const MAX_REPLAY_ENTRIES = 5000;
const seenFaxEvents = new Map();

export function resetFaxReplayCache() {
  seenFaxEvents.clear();
}

function pruneSeenFaxEvents(nowSec) {
  const cutoff = nowSec - MAX_TIMESTAMP_DRIFT_SEC;
  for (const [k, seenAt] of seenFaxEvents) {
    if (seenAt < cutoff) seenFaxEvents.delete(k);
  }
  while (seenFaxEvents.size > MAX_REPLAY_ENTRIES) {
    const oldest = seenFaxEvents.keys().next().value;
    if (oldest === undefined) break;
    seenFaxEvents.delete(oldest);
  }
}

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_TIMESTAMP_DRIFT_SEC = 300;
export const ALLOWED_FAX_EVENT_TYPES = new Set([
  'fax.queued',
  'fax.media.processed',
  'fax.sending.started',
  'fax.delivered',
  'fax.failed',
  'fax.received',
  'fax.media.processing.failed',
]);

const encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function decodeBase64(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  if (!cleaned || cleaned.length % 4 === 1) return null;
  const padLen = cleaned.length % 4 ? 4 - (cleaned.length % 4) : 0;
  const padded = cleaned + '='.repeat(padLen);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(padded)) return null;
  try {
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** Decode a Telnyx Ed25519 public key (32-byte raw Base64 or 44-byte SPKI DER/PEM). */
export function decodeTelnyxPublicKey(rawKey) {
  const bytes = decodeBase64(typeof rawKey === 'string' ? rawKey.trim() : '');
  if (!bytes) return null;
  if (bytes.length === 32) return { format: 'raw', bytes };
  if (bytes.length === 44) return { format: 'spki', bytes };
  return null;
}

/** Return true when TELNYX_PUBLIC_KEY decodes to a valid Ed25519 key. */
export function telnyxWebhookConfigured(env) {
  return String(env?.SELF_HOSTED_MODE ?? '').trim().toLowerCase() === 'true'
    && Boolean(decodeTelnyxPublicKey(env?.TELNYX_PUBLIC_KEY));
}

/** Verify Telnyx webhook `telnyx-timestamp` + `telnyx-signature-ed25519` over exact raw body bytes. */
export async function verifyTelnyxWebhookSignature({
  rawBody,
  signatureHeader,
  timestampHeader,
  publicKey,
  nowSec = Math.floor(Date.now() / 1000),
  maxDriftSec = MAX_TIMESTAMP_DRIFT_SEC,
} = {}) {
  const decodedKey = decodeTelnyxPublicKey(publicKey);
  if (!decodedKey) return { ok: false, reason: 'webhook-not-configured' };

  const tsText = typeof timestampHeader === 'string' ? timestampHeader.trim() : '';
  if (!/^\d{9,11}$/.test(tsText)) return { ok: false, reason: 'timestamp-out-of-range' };
  const tsNum = Number(tsText);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > maxDriftSec) {
    return { ok: false, reason: 'timestamp-out-of-range' };
  }

  const sigBytes = decodeBase64(typeof signatureHeader === 'string' ? signatureHeader.trim() : '');
  if (!sigBytes || sigBytes.length !== 64) return { ok: false, reason: 'signature-invalid' };

  let messageBytes;
  if (rawBody instanceof Uint8Array) {
    const prefix = encoder.encode(`${tsText}|`);
    messageBytes = new Uint8Array(prefix.length + rawBody.length);
    messageBytes.set(prefix, 0);
    messageBytes.set(rawBody, prefix.length);
  } else if (typeof rawBody === 'string') {
    messageBytes = encoder.encode(`${tsText}|${rawBody}`);
  } else {
    return { ok: false, reason: 'signature-invalid' };
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      decodedKey.format,
      decodedKey.bytes,
      'Ed25519',
      false,
      ['verify'],
    );
    const valid = await crypto.subtle.verify('Ed25519', cryptoKey, sigBytes, messageBytes);
    return valid ? { ok: true } : { ok: false, reason: 'signature-invalid' };
  } catch {
    return { ok: false, reason: 'signature-invalid' };
  }
}

function cleanScalar(value, maxLen = 128) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  return trimmed;
}

/**
 * Extract only safe non-PHI metadata from a verified Telnyx fax event payload.
 * Phone numbers, media URLs, client_state and document contents are intentionally omitted.
 */
export function extractSafeFaxEvent(payload, expectedAppId = '') {
  const root = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const data = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data : {};
  const inner = data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload) ? data.payload : {};

  const eventId = cleanScalar(data.id, 128);
  const eventType = cleanScalar(data.event_type, 80);
  const occurredAt = cleanScalar(data.occurred_at, 64);
  const faxId = cleanScalar(inner.fax_id ?? inner.id, 128);
  const connectionId = cleanScalar(inner.connection_id, 128);
  const direction = cleanScalar(inner.direction, 32);
  const status = cleanScalar(inner.status, 64);
  const failureReason = cleanScalar(inner.failure_reason, 160);
  const pageCount = Number.isInteger(inner.page_count) && inner.page_count >= 0 ? inner.page_count : null;

  const expected = typeof expectedAppId === 'string' ? expectedAppId.trim() : '';
  if (expected && connectionId !== expected) {
    return { ok: false, code: 'fax-app-mismatch' };
  }

  return {
    ok: true,
    recognized: Boolean(eventType && ALLOWED_FAX_EVENT_TYPES.has(eventType)),
    event: {
      eventId,
      eventType,
      occurredAt,
      faxId,
      connectionId,
      direction,
      status,
      pageCount,
      failureReason,
    },
  };
}

export const onRequest = async ({ request, env, nowSec } = {}) => {
  if (request?.method !== 'POST') {
    return apiJson(405, { ok: false, code: 'method-not-allowed' }, { allow: 'POST' });
  }
  if (!telnyxWebhookConfigured(env)) {
    return apiJson(503, { ok: false, code: 'webhook-not-configured' });
  }

  let rawBytes;
  try {
    rawBytes = await readBoundedBytes(request, MAX_BODY_BYTES);
  } catch (err) {
    if (err?.message === 'body-too-large') {
      return apiJson(413, { ok: false, code: 'payload-too-large' });
    }
    return apiJson(400, { ok: false, code: 'payload-invalid' });
  }

  const checkNowSec = Number.isFinite(nowSec) ? nowSec : Math.floor(Date.now() / 1000);
  const verification = await verifyTelnyxWebhookSignature({
    rawBody: rawBytes,
    signatureHeader: request.headers?.get('telnyx-signature-ed25519'),
    timestampHeader: request.headers?.get('telnyx-timestamp'),
    publicKey: env.TELNYX_PUBLIC_KEY,
    nowSec: checkNowSec,
  });
  if (!verification.ok) {
    return apiJson(401, { ok: false, code: verification.reason });
  }

  let parsed;
  try {
    parsed = JSON.parse(utf8Decoder.decode(rawBytes));
  } catch {
    return apiJson(400, { ok: false, code: 'payload-invalid' });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return apiJson(400, { ok: false, code: 'payload-invalid' });
  }

  const extracted = extractSafeFaxEvent(parsed, env?.TELNYX_FAX_APP_ID);
  if (!extracted.ok) {
    return apiJson(403, { ok: false, code: extracted.code });
  }

  const replayKey = extracted.event.eventId
    ? `evt:${extracted.event.eventId}`
    : `sig:${await sha256Hex(String(request.headers?.get('telnyx-signature-ed25519') ?? ''))}`;
  const db = env?.RATE_LIMIT_DB || env?.REMOTE_VAULT_DB || env?.CONSULTATION_DB;
  let duplicate = false;
  let usedDurable = false;
  if (typeof db?.prepare === 'function') {
    const check = await takeDurableRateLimit(env, 'telnyx-fax-evt', replayKey, {
      limit: 1,
      windowMs: (MAX_TIMESTAMP_DRIFT_SEC + 60) * 1000,
      now: checkNowSec * 1000,
    });
    if (check.backend === 'd1') {
      usedDurable = true;
      duplicate = !check.allowed;
    }
  }
  if (!usedDurable) {
    pruneSeenFaxEvents(checkNowSec);
    if (seenFaxEvents.has(replayKey)) {
      duplicate = true;
    } else {
      seenFaxEvents.set(replayKey, checkNowSec);
    }
  }

  return apiJson(200, {
    ok: true,
    received: true,
    ...(duplicate ? { duplicate: true } : {}),
    recognized: extracted.recognized,
    eventType: extracted.event.eventType,
    faxId: extracted.event.faxId,
    status: extracted.event.status,
  });
};
