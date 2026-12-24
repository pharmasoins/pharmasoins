// Generic webhook SMS adapter (self-hosted pharmacy deployments only; zero PHI).
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function clean(v) {
  return typeof v === 'string' ? v.trim() : '';
}

export function webhookSmsConfigured(env) {
  const raw = clean(env?.SMS_WEBHOOK_URL);
  if (!raw) return false;
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK_HOSTS.has(host));
  } catch {
    return false;
  }
}

export async function sendWebhookSms(env, { to, message, url = '' } = {}, fetchImpl = fetch) {
  if (!webhookSmsConfigured(env)) return { ok: false, code: 'sms-unavailable' };
  const endpoint = clean(env?.SMS_WEBHOOK_URL);
  const token = clean(env?.SMS_WEBHOOK_TOKEN);
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ to, message, url }),
    });
    if (!res?.ok) {
      return { ok: false, code: 'sms-failed', status: Number(res?.status) || 0 };
    }
    return {
      ok: true,
      simulated: false,
      provider: 'webhook',
      status: Number(res?.status) || 200,
    };
  } catch {
    return { ok: false, code: 'sms-failed' };
  }
}
