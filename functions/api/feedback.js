// Cloudflare Pages Function: Website feedback endpoint forwarding structured, PII-screened
// comments directly to the owner's inbox (`pharmasoinsqc@gmail.com`) via Resend.
// Strict zero-PHI: client + server PII blocking rejects RAMQ, phones, emails, postal codes, and street addresses.
import { contactEmailFrom, emailConfigured } from '../../cloudflare/worker/consultation-email.mjs';
import {
  API_SECURITY_HEADERS,
  apiJson,
  checkSameOriginPost,
  clientIpFromRequest,
  describeRateLimitBackend,
  isLoopbackHost,
  readBoundedJsonWithSize,
  releaseDurableRateLimit,
  takeDurableRateLimit,
} from '../../cloudflare/worker/pages-guard.mjs';
import { USAGE_METRICS, bindWaitUntil, recordUsageCount } from '../../cloudflare/worker/usage-metrics.mjs';
import {
  composeFeedbackEmail,
  validateFeedbackInput,
} from '../../clinical/shared/feedback-schema.mjs';

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const DEFAULT_FEEDBACK_TO_EMAIL = 'pharmasoinsqc@gmail.com';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_BODY_BYTES = 8192;

export function resolveFeedbackTo(env) {
  const custom = typeof env?.FEEDBACK_TO_EMAIL === 'string' ? env.FEEDBACK_TO_EMAIL.trim() : '';
  if (custom && EMAIL_RE.test(custom) && custom.length <= 254) return custom;
  return DEFAULT_FEEDBACK_TO_EMAIL;
}

export function resolveFeedbackFrom(env) {
  const feedbackFrom = typeof env?.RESEND_FEEDBACK_FROM === 'string' ? env.RESEND_FEEDBACK_FROM.trim() : '';
  if (feedbackFrom) return feedbackFrom;
  const generalFrom = typeof env?.RESEND_FROM === 'string' ? env.RESEND_FROM.trim() : '';
  if (generalFrom) return generalFrom;
  return contactEmailFrom(env);
}

export async function onRequest(context = {}, fetchImplArg = fetch) {
  const { request, env = {}, fetchImpl } = context ?? {};
  const waitUntil = bindWaitUntil(context);
  const doFetch = fetchImpl || fetchImplArg || fetch;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...API_SECURITY_HEADERS, allow: 'GET, POST, OPTIONS' },
    });
  }

  if (request.method === 'GET') {
    const available = Boolean(emailConfigured(env) || env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures');
    return apiJson(200, { ok: true, available });
  }

  if (request.method !== 'POST') {
    return apiJson(405, { ok: false, code: 'method-not-allowed' }, { allow: 'GET, POST, OPTIONS' });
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
      code: err?.message === 'body-too-large' ? 'body-too-large' : 'invalid-json',
    });
  }

  const parsed = validateFeedbackInput(body);
  if (!parsed.ok) {
    if (parsed.code === 'pii-detected') {
      return apiJson(422, { ok: false, code: 'pii-detected', piiTypes: parsed.piiTypes });
    }
    return apiJson(400, { ok: false, code: parsed.code });
  }

  if (parsed.honeypot) {
    return apiJson(200, { ok: true, received: true, feedbackId: 'fb-accepted' });
  }

  const liveEmailReady = emailConfigured(env);
  const isolatedFixtures = env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures';
  if (!liveEmailReady && !isolatedFixtures) {
    return apiJson(503, { ok: false, code: 'feedback-unavailable' });
  }

  const reqUrl = new URL(request.url);
  const liveStrict = !isLoopbackHost(reqUrl.hostname) && !isolatedFixtures;
  if (liveStrict && describeRateLimitBackend(env) === 'memory') {
    return apiJson(503, { ok: false, code: 'rate-limit-backend-required' });
  }

  const now = Date.now();
  const ip = clientIpFromRequest(request);
  const globalCap = Math.max(1, Number(env?.GLOBAL_FEEDBACK_HOURLY_LIMIT) || 80);
  const reserved = [];
  const rollback = async () => {
    for (const entry of reserved) {
      await releaseDurableRateLimit(env, entry.bucket, entry.key, { windowMs: entry.windowMs, now });
    }
  };

  for (const check of [
    { bucket: 'feedback-ip', key: ip, limit: 5, windowMs: 15 * 60_000, code: 'rate-limited' },
    { bucket: 'feedback-ip-day', key: ip, limit: 15, windowMs: 24 * 60 * 60_000, code: 'rate-limited' },
    { bucket: 'feedback-global', key: 'global', limit: globalCap, windowMs: 3_600_000, code: 'rate-limited' },
  ]) {
    const rl = await takeDurableRateLimit(env, check.bucket, check.key, {
      limit: check.limit,
      windowMs: check.windowMs,
      now,
    });
    if (!rl.allowed) {
      await rollback();
      return apiJson(
        429,
        { ok: false, code: check.code, retryAfterSec: rl.retryAfterSec },
        { 'retry-after': String(rl.retryAfterSec) },
      );
    }
    reserved.push(check);
  }

  const composed = composeFeedbackEmail({
    ...parsed.value,
    userAgent: request.headers.get('user-agent') || '',
    now: new Date(now),
  });

  if (!liveEmailReady && isolatedFixtures) {
    return apiJson(200, {
      ok: true,
      received: true,
      simulated: true,
      feedbackId: composed.feedbackId,
      tags: composed.tags,
      keywords: composed.keywords,
    });
  }

  const to = resolveFeedbackTo(env);
  const from = resolveFeedbackFrom(env);
  const resendBody = {
    from,
    to: [to],
    subject: composed.subject,
    text: composed.text,
    html: composed.html,
    headers: composed.headers,
    tags: composed.resendTags,
    ...(parsed.value.replyEmail ? { reply_to: parsed.value.replyEmail } : {}),
  };

  let res;
  try {
    res = await doFetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY.trim()}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(resendBody),
    });
  } catch {
    await rollback();
    return apiJson(502, { ok: false, code: 'feedback-send-failed' });
  }

  if (!res?.ok) {
    await rollback();
    return apiJson(502, { ok: false, code: 'feedback-send-failed' });
  }

  await recordUsageCount(env, USAGE_METRICS.FEEDBACK_SUBMITTED, { now, waitUntil });

  return apiJson(200, {
    ok: true,
    received: true,
    simulated: false,
    feedbackId: composed.feedbackId,
    tags: composed.tags,
    keywords: composed.keywords,
  });
}
