// Cloudflare Pages Function: creates a Stripe Hosted Checkout Session (or falls back to configured
// static Stripe Payment Links) for voluntary, non-commercial contributions to pharmasoins.ca.
// Keeps client CSP strict (zero Stripe JS loaded in the browser; server-side secret key only).
import {
  API_SECURITY_HEADERS,
  clientIpFromRequest,
  readBoundedJsonWithSize,
  takeDurableRateLimit,
} from '../../../cloudflare/worker/pages-guard.mjs';

const SECURITY_HEADERS = API_SECURITY_HEADERS;

const DEFAULT_PUBLIC_ORIGIN = 'https://pharmasoins.ca';
const STRIPE_API_ENDPOINT = 'https://api.stripe.com/v1/checkout/sessions';
const STRIPE_API_VERSION = '2024-11-20.acacia';
const MAX_BODY_BYTES = 4096;
const MIN_AMOUNT_CAD = 1;
const MAX_AMOUNT_CAD = 10000;
const MONTHLY_LINK_TIERS = [
  [5, 'STRIPE_DONATE_MONTHLY_5'],
  [10, 'STRIPE_DONATE_MONTHLY_10'],
  [25, 'STRIPE_DONATE_MONTHLY_25'],
  [50, 'STRIPE_DONATE_MONTHLY_50'],
];

function json(status, payload, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function publicOriginOf(env) {
  return String(env?.PUBLIC_ORIGIN || DEFAULT_PUBLIC_ORIGIN).replace(/\/+$/, '');
}

function isSafeStripeLink(value) {
  return typeof value === 'string' && /^https:\/\/(?:buy|donate)\.stripe\.com\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/.test(value.trim());
}

function isSafeCheckoutUrl(value) {
  return typeof value === 'string' && /^https:\/\/checkout\.stripe\.com\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/.test(value.trim());
}

function configuredMonthlyLinks(env) {
  const entries = [];
  for (const [amount, key] of MONTHLY_LINK_TIERS) {
    const raw = typeof env?.[key] === 'string' ? env[key].trim() : '';
    if (isSafeStripeLink(raw)) entries.push([amount, raw]);
  }
  return entries;
}

function stripeModeOf(env) {
  const secret = typeof env?.STRIPE_SECRET_KEY === 'string' ? env.STRIPE_SECRET_KEY.trim() : '';
  if (secret.length >= 10) return 'checkout';
  const hasOneTime = isSafeStripeLink(env?.STRIPE_DONATE_ONE_TIME_LINK);
  const hasMonthly = configuredMonthlyLinks(env).length > 0;
  return hasOneTime || hasMonthly ? 'links' : 'unconfigured';
}

export function validateDonationInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, code: 'invalid-request' };
  }
  const frequency = body.frequency === 'monthly' ? 'monthly' : body.frequency === 'one_time' ? 'one_time' : null;
  if (!frequency) return { ok: false, code: 'invalid-frequency' };

  const rawAmount = typeof body.amount === 'string' ? Number(body.amount.trim()) : body.amount;
  if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount)) {
    return { ok: false, code: 'invalid-amount' };
  }
  if (rawAmount < MIN_AMOUNT_CAD || rawAmount > MAX_AMOUNT_CAD) {
    return { ok: false, code: 'invalid-amount' };
  }
  const cents = Math.round(rawAmount * 100);
  if (Math.abs(rawAmount * 100 - cents) > 1e-6 || cents < 100 || cents > MAX_AMOUNT_CAD * 100) {
    return { ok: false, code: 'invalid-amount' };
  }

  const locale = body.locale === 'en' ? 'en' : 'fr';
  return { ok: true, amount: cents / 100, unitAmount: cents, frequency, locale };
}

export function resolveStaticPaymentLink(env, { amount, frequency }) {
  if (frequency === 'one_time') {
    const link = typeof env?.STRIPE_DONATE_ONE_TIME_LINK === 'string' ? env.STRIPE_DONATE_ONE_TIME_LINK.trim() : '';
    if (isSafeStripeLink(link)) return { ok: true, url: link, mode: 'payment_link' };
    return { ok: false, status: 503, code: 'stripe-not-configured' };
  }

  const monthly = configuredMonthlyLinks(env);
  const match = monthly.find(([tierAmount]) => tierAmount === amount);
  if (match) return { ok: true, url: match[1], mode: 'payment_link' };
  if (monthly.length > 0) {
    return {
      ok: false,
      status: 400,
      code: 'monthly-tier-unavailable',
      availableAmounts: monthly.map(([tierAmount]) => tierAmount),
    };
  }
  return { ok: false, status: 503, code: 'stripe-not-configured' };
}

export async function createStripeCheckoutSession(
  env,
  { unitAmount, frequency, locale, origin },
  fetchImpl = fetch,
) {
  const secretKey = typeof env?.STRIPE_SECRET_KEY === 'string' ? env.STRIPE_SECRET_KEY.trim() : '';
  const mode = frequency === 'monthly' ? 'subscription' : 'payment';
  const productName = frequency === 'monthly'
    ? 'Contribution mensuelle — pharmasoins.ca'
    : 'Contribution volontaire — pharmasoins.ca';

  const params = new URLSearchParams();
  params.set('mode', mode);
  if (mode === 'payment') {
    params.set('submit_type', 'donate');
  }
  params.set('locale', locale === 'en' ? 'en' : 'fr-CA');
  params.set('line_items[0][quantity]', '1');
  params.set('line_items[0][price_data][currency]', 'cad');
  params.set('line_items[0][price_data][unit_amount]', String(unitAmount));
  params.set('line_items[0][price_data][product_data][name]', productName);
  if (frequency === 'monthly') {
    params.set('line_items[0][price_data][recurring][interval]', 'month');
  }
  params.set('success_url', `${origin}/don?status=success&lang=${locale}`);
  params.set('cancel_url', `${origin}/don?status=canceled&lang=${locale}`);

  let res;
  try {
    res = await fetchImpl(STRIPE_API_ENDPOINT, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
        'stripe-version': STRIPE_API_VERSION,
      },
      body: params.toString(),
    });
  } catch {
    return { ok: false, status: 502, code: 'stripe-checkout-failed' };
  }

  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res?.ok || !isSafeCheckoutUrl(data?.url)) {
    return { ok: false, status: 502, code: 'stripe-checkout-failed' };
  }
  return { ok: true, url: data.url, mode };
}

export async function onRequest({ request, env }, fetchImpl = fetch) {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...SECURITY_HEADERS, allow: 'GET, POST, OPTIONS' },
    });
  }

  if (request.method === 'GET') {
    return json(200, {
      ok: true,
      stripeMode: stripeModeOf(env),
      supportedMonthlyAmounts: configuredMonthlyLinks(env).map(([amount]) => amount),
    });
  }

  if (request.method !== 'POST') {
    return json(405, { ok: false, code: 'method-not-allowed' }, { allow: 'GET, POST, OPTIONS' });
  }

  const origin = publicOriginOf(env);
  const fetchSite = request.headers.get('sec-fetch-site');
  if (request.headers.get('origin') !== origin || (fetchSite && fetchSite !== 'same-origin')) {
    return json(403, { ok: false, code: 'origin-refused' });
  }

  const rl = await takeDurableRateLimit(env, 'donate-checkout', clientIpFromRequest(request), { limit: 15, windowMs: 60_000 });
  if (!rl.allowed) {
    return json(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(rl.retryAfterSec) });
  }

  let body;
  try {
    ({ data: body } = await readBoundedJsonWithSize(request, MAX_BODY_BYTES));
  } catch (error) {
    if (error?.message === 'body-too-large') {
      return json(413, { ok: false, code: 'body-too-large' });
    }
    return json(400, { ok: false, code: 'invalid-json' });
  }

  const parsed = validateDonationInput(body);
  if (!parsed.ok) {
    return json(400, { ok: false, code: parsed.code });
  }

  const secret = typeof env?.STRIPE_SECRET_KEY === 'string' ? env.STRIPE_SECRET_KEY.trim() : '';
  if (secret.length >= 10) {
    const result = await createStripeCheckoutSession(
      env,
      { ...parsed, origin },
      fetchImpl,
    );
    if (!result.ok) return json(result.status, { ok: false, code: result.code });
    return json(200, { ok: true, url: result.url, mode: result.mode });
  }

  const fallback = resolveStaticPaymentLink(env, parsed);
  if (!fallback.ok) {
    return json(fallback.status, {
      ok: false,
      code: fallback.code,
      ...(fallback.availableAmounts ? { availableAmounts: fallback.availableAmounts } : {}),
    });
  }
  return json(200, { ok: true, url: fallback.url, mode: fallback.mode });
}
