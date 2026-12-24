// Pingram Canada/Montreal SMS adapter (https://api.ca.pingram.io/sms; self-hosted only; zero PHI).
const DEFAULT_PINGRAM_BASE_URL = 'https://api.ca.pingram.io';

function clean(v) {
  return typeof v === 'string' ? v.trim() : '';
}

export function pingramSmsConfigured(env) {
  return clean(env?.PINGRAM_API_KEY).length >= 8;
}

export async function sendPingramSms(env, { to, message } = {}, fetchImpl = fetch) {
  if (!pingramSmsConfigured(env)) return { ok: false, code: 'sms-unavailable' };
  const apiKey = clean(env?.PINGRAM_API_KEY);
  const base = (clean(env?.PINGRAM_BASE_URL) || DEFAULT_PINGRAM_BASE_URL).replace(/\/+$/, '');
  const from = clean(env?.PINGRAM_FROM);
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    return { ok: false, code: 'sms-unavailable' };
  }
  if (parsed.protocol !== 'https:') return { ok: false, code: 'sms-unavailable' };

  const body = {
    type: 'direct_link',
    to,
    message,
    ...(from ? { from } : {}),
  };
  try {
    const res = await fetchImpl(`${base}/sms`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res?.ok) {
      return { ok: false, code: 'sms-failed', status: Number(res?.status) || 0 };
    }
    const payload = await res.json().catch(() => null);
    return {
      ok: true,
      simulated: false,
      provider: 'pingram',
      id: payload?.id ?? payload?.trackingId ?? null,
      status: Number(res?.status) || 200,
    };
  } catch {
    return { ok: false, code: 'sms-failed' };
  }
}
