// Zero-PII Stripe donations aggregator using numeric balance transaction totals only.
// Never reads, logs, or returns donor names, emails, card details, IPs, or individual charge IDs.
// Zero `node:*` imports so Cloudflare Workers/Pages bundles cleanly.

const STRIPE_BALANCE_TX_URL = 'https://api.stripe.com/v1/balance_transactions';
const STRIPE_API_VERSION = '2024-11-20.acacia';
const DEFAULT_TIMEOUT_MS = 5000;

function roundCadFromCents(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n) / 100;
}

function emptyStripeSummary(configured, status) {
  return {
    configured,
    status,
    currency: 'CAD',
    grossCad: 0,
    netCad: 0,
    stripeFeesCad: 0,
    refundsCad: 0,
    donationCount: 0,
    last30dNetCad: 0,
    last30dCount: 0,
  };
}

export async function fetchStripeDonationsSummary(
  env,
  { fetchImpl = fetch, now = Date.now(), maxPages = 10, timeoutMs = DEFAULT_TIMEOUT_MS } = {},
) {
  const secretKey = String(env?.STRIPE_SECRET_KEY ?? '').trim();
  if (secretKey.length < 10) {
    return emptyStripeSummary(false, 'unconfigured');
  }
  if (typeof fetchImpl !== 'function') {
    return emptyStripeSummary(true, 'unavailable');
  }

  const tsNow = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const cutoff30dMs = tsNow - 30 * 86_400_000;
  const pageCap = Math.max(1, Math.min(50, Math.trunc(Number(maxPages) || 10)));

  let grossCents = 0;
  let feesCents = 0;
  let refundsCents = 0;
  let donationCount = 0;
  let last30dNetCents = 0;
  let last30dCount = 0;
  let startingAfter = '';

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl && typeof setTimeout === 'function' ? setTimeout(() => ctrl.abort(), timeoutMs) : null;

  try {
    for (let page = 0; page < pageCap; page += 1) {
      const qs = new URLSearchParams({ limit: '100' });
      if (startingAfter) qs.set('starting_after', startingAfter);

      const res = await fetchImpl(`${STRIPE_BALANCE_TX_URL}?${qs.toString()}`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${secretKey}`,
          'stripe-version': STRIPE_API_VERSION,
        },
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if (!res?.ok) {
        return emptyStripeSummary(true, 'unavailable');
      }

      const payload = await res.json().catch(() => null);
      const list = Array.isArray(payload?.data) ? payload.data : null;
      if (!list) {
        return emptyStripeSummary(true, 'unavailable');
      }

      for (const tx of list) {
        if (!tx || typeof tx !== 'object') continue;
        if (String(tx.currency ?? '').toLowerCase() !== 'cad') continue;

        const kind = String(tx.type ?? '').toLowerCase();
        if (kind === 'charge' || kind === 'payment') {
          grossCents += Number(tx.amount) || 0;
          feesCents += Number(tx.fee) || 0;
          donationCount += 1;
          const createdMs = (Number(tx.created) || 0) * 1000;
          if (createdMs >= cutoff30dMs) {
            last30dNetCents += Number(tx.net) || 0;
            last30dCount += 1;
          }
        } else if (kind === 'refund') {
          refundsCents += Math.abs(Number(tx.amount) || 0);
          feesCents += Number(tx.fee) || 0;
        }
      }

      const lastId = list.length > 0 && typeof list[list.length - 1]?.id === 'string'
        ? list[list.length - 1].id
        : '';
      if (!payload?.has_more || !lastId || lastId === startingAfter) {
        break;
      }
      startingAfter = lastId;
    }

    const netCents = Math.max(0, grossCents - feesCents - refundsCents);
    return {
      configured: true,
      status: 'ok',
      currency: 'CAD',
      grossCad: roundCadFromCents(grossCents),
      netCad: roundCadFromCents(netCents),
      stripeFeesCad: roundCadFromCents(Math.max(0, feesCents)),
      refundsCad: roundCadFromCents(refundsCents),
      donationCount,
      last30dNetCad: roundCadFromCents(Math.max(0, last30dNetCents)),
      last30dCount,
    };
  } catch {
    return emptyStripeSummary(true, 'unavailable');
  } finally {
    if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
  }
}
