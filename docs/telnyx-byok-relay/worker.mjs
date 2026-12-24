// Minimal pharmacy-owned Telnyx BYOK SMS relay (Cloudflare Worker / Node HTTP compatible).
// Deploy ONLY under your pharmacy's own account and set ALLOWED_ORIGIN to your pharmacy domain
// (e.g. https://pharmasoins.ca or your self-hosted origin). Never deploy on a shared third-party host.
// Enforces zero-PHI message content before calling https://api.telnyx.com/v2/messages.

const E164_CA_RE = /^\+1[2-9]\d{2}[2-9]\d{6}$/;
const CLINICAL_OR_PII_RE = /\b(?:[A-Z]{4}\s?-?\s?\d{4}\s?-?\s?\d{4}|diagnostic|ordonnance|prescription|posologie|dosage|mg|mcg|mL|valacyclovir|amoxicillin|warfarin|insuline|metformine|prednisone|infection|zona|urinair|grossesse|patient\s*[:=])\b/i;

function corsHeaders(origin, allowedOrigin) {
  const allow = origin && allowedOrigin && origin === allowedOrigin ? origin : allowedOrigin;
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'Authorization, Content-Type',
    'vary': 'Origin',
  };
}

export default {
  async fetch(request, env) {
    const allowedOrigin = String(env.ALLOWED_ORIGIN || 'https://pharmasoins.ca').trim();
    const origin = request.headers.get('origin') || '';
    const cors = corsHeaders(origin, allowedOrigin);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: cors });
    if (origin && origin !== allowedOrigin) return new Response('Forbidden Origin', { status: 403, headers: cors });

    const auth = request.headers.get('authorization') || '';
    const apiKey = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(env.TELNYX_API_KEY || '').trim();
    if (!apiKey) return Response.json({ ok: false, error: 'missing-key' }, { status: 401, headers: cors });

    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json({ ok: false, error: 'invalid-json' }, { status: 400, headers: cors });
    }

    const from = String(body?.from || env.TELNYX_FROM || '').trim();
    const to = String(body?.to || '').trim();
    const text = String(body?.text || '').trim();
    if (!E164_CA_RE.test(from) || !E164_CA_RE.test(to)) {
      return Response.json({ ok: false, error: 'invalid-phone' }, { status: 400, headers: cors });
    }
    const textWithoutUrls = text.replace(/https?:\/\/\S+/gi, ' ');
    if (!text || text.length > 640 || CLINICAL_OR_PII_RE.test(textWithoutUrls)) {
      return Response.json({ ok: false, error: 'sms-phi-blocked' }, { status: 400, headers: cors });
    }

    const upstream = await fetch('https://api.telnyx.com/v2/messages', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to,
        text,
        ...(body?.messaging_profile_id ? { messaging_profile_id: String(body.messaging_profile_id) } : {}),
      }),
    });

    return Response.json(
      { ok: upstream.ok, status: upstream.status },
      { status: upstream.ok ? 200 : upstream.status, headers: cors },
    );
  },
};
