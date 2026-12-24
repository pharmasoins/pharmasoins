// VoIP.ms Canadian SMS adapter (POST form-urlencoded to https://voip.ms/api/v1/rest.php; zero query-string secrets).
const VOIPMS_ENDPOINT = 'https://voip.ms/api/v1/rest.php';

function clean(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function tenDigits(value) {
  const digits = clean(value).replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length === 10 ? digits : '';
}

export function voipmsSmsConfigured(env) {
  return Boolean(
    clean(env?.VOIPMS_API_USER)
    && clean(env?.VOIPMS_API_PASSWORD)
    && tenDigits(env?.VOIPMS_DID),
  );
}

export async function sendVoipmsSms(env, { to, message } = {}, fetchImpl = fetch) {
  if (!voipmsSmsConfigured(env)) return { ok: false, code: 'sms-unavailable' };
  const did = tenDigits(env?.VOIPMS_DID);
  const dst = tenDigits(to);
  if (!dst) return { ok: false, code: 'phone-invalid' };

  const form = new URLSearchParams({
    api_username: clean(env?.VOIPMS_API_USER),
    api_password: clean(env?.VOIPMS_API_PASSWORD),
    method: 'sendSMS',
    did,
    dst,
    message: String(message ?? ''),
  });

  try {
    const res = await fetchImpl(VOIPMS_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: form.toString(),
    });
    if (!res?.ok) {
      return { ok: false, code: 'sms-failed', status: Number(res?.status) || 0 };
    }
    const payload = await res.json().catch(() => null);
    if (payload?.status !== 'success') {
      const rawCode = String(payload?.status ?? '').trim();
      const safeCode = /^[A-Za-z0-9_-]{2,24}$/.test(rawCode) ? rawCode : null;
      return { ok: false, code: 'sms-failed', ...(safeCode ? { providerCode: safeCode } : {}) };
    }
    return {
      ok: true,
      simulated: false,
      provider: 'voipms',
      id: payload?.sms ?? null,
    };
  } catch {
    return { ok: false, code: 'sms-failed' };
  }
}
