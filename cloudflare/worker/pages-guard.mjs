// Shared security headers, strict same-origin validation, bounded IP rate limiting,
// and bounded JSON body parsing for Cloudflare Pages Functions (/api/ai/*, /api/places/*, etc.).

export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

export const API_SECURITY_HEADERS = Object.freeze({
  'content-security-policy': API_CSP,
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000',
});

const MAX_RATE_BUCKETS = 5000;
const rateBuckets = new Map();
const UTF8 = new TextEncoder();

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', UTF8.encode(String(value)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function normalizeRateKey(rawKey) {
  const raw = String(rawKey ?? '').trim();
  if (!raw) return 'unknown';
  let s = raw.toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zoneIdx = s.indexOf('%');
  if (zoneIdx > 0) s = s.slice(0, zoneIdx);
  const v4Mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(s);
  if (v4Mapped) return v4Mapped[1];
  if (!s.includes(':') || !/^[0-9a-f:]+$/i.test(s)) return raw;
  const halves = s.split('::');
  if (halves.length > 2) return raw;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return raw;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return raw;
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`;
}

export function resetPagesRateLimits() {
  for (const bucket of rateBuckets.values()) bucket.clear();
  rateBuckets.clear();
}

export function isLoopbackHost(hostname) {
  const h = String(hostname ?? '').trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function constantTimeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function resolveRateLimitDb(env) {
  return env?.RATE_LIMIT_DB || env?.REMOTE_VAULT_DB || env?.CONSULTATION_DB;
}

export function describeRateLimitBackend(env) {
  const db = resolveRateLimitDb(env);
  if (typeof db?.prepare === 'function') return 'd1';
  if (typeof env?.RL?.limit === 'function') return 'cf-ratelimit';
  return 'memory';
}

export function checkSameOriginPost(request) {
  const reqOrigin = request.headers.get('origin');
  const urlOrigin = new URL(request.url).origin;
  if (!reqOrigin || reqOrigin !== urlOrigin) {
    return { ok: false, code: 'origin-refused' };
  }
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') {
    return { ok: false, code: 'origin-refused' };
  }
  return { ok: true };
}

export function clientIpFromRequest(request) {
  const url = new URL(request.url);
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp && /^[0-9a-fA-F:.]{2,64}$/.test(cfIp.trim())) {
    return cfIp.trim();
  }
  if (isLoopbackHost(url.hostname)) {
    const xff = request.headers.get('x-forwarded-for');
    if (xff) {
      const first = xff.split(',')[0]?.trim() ?? '';
      if (first && /^[0-9a-fA-F:.]{2,64}$/.test(first)) return first;
    }
    return '127.0.0.1';
  }
  return 'unknown';
}

export function takeRateLimit(bucketName, key, { limit, windowMs = 60_000, now = Date.now() } = {}) {
  const maxHits = Math.max(1, Number(limit) || 1);
  const winMs = Math.max(1000, Number(windowMs) || 60_000);
  const normKey = normalizeRateKey(key);
  let bucket = rateBuckets.get(bucketName);
  if (!bucket) {
    bucket = new Map();
    rateBuckets.set(bucketName, bucket);
  }
  const cutoff = now - winMs;
  if (bucket.size > MAX_RATE_BUCKETS) {
    for (const [entryKey, list] of bucket) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) bucket.delete(entryKey);
      else if (fresh.length !== list.length) bucket.set(entryKey, fresh);
    }
    while (bucket.size > MAX_RATE_BUCKETS) {
      const oldest = bucket.keys().next().value;
      if (oldest === undefined) break;
      bucket.delete(oldest);
    }
  }
  const existing = (bucket.get(normKey) ?? []).filter((ts) => ts > cutoff);
  if (existing.length >= maxHits) {
    const oldestActive = existing[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldestActive + winMs - now) / 1000));
    bucket.set(normKey, existing);
    return { allowed: false, retryAfterSec };
  }
  existing.push(now);
  bucket.delete(normKey);
  bucket.set(normKey, existing);
  return { allowed: true, retryAfterSec: 0 };
}

async function durableBucketKey(bucketName, normKey) {
  const raw = `${String(bucketName ?? '')}:${normKey}`;
  if (raw.length <= 160) return raw;
  return `${String(bucketName ?? '').slice(0, 64)}:${await sha256Hex(normKey)}`;
}

const RATE_LIMIT_UPSERT_SQL = `
  INSERT INTO api_rate_limits (bucket_key, window_start, count, expires_at)
  VALUES (?1, ?2, 1, ?3)
  ON CONFLICT(bucket_key) DO UPDATE SET
    count = CASE WHEN expires_at <= ?2 THEN 1 ELSE count + 1 END,
    window_start = CASE WHEN expires_at <= ?2 THEN ?2 ELSE window_start END,
    expires_at = CASE WHEN expires_at <= ?2 THEN ?3 ELSE expires_at END
  RETURNING count, expires_at
`;

function formatD1RateLimitRow(row, maxHits, winMs, now) {
  const count = Number(row?.count ?? 1);
  const expiresAt = Number(row?.expires_at ?? (now + winMs));
  const allowed = count <= maxHits;
  return {
    allowed,
    retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((expiresAt - now) / 1000)),
    backend: 'd1',
  };
}

export async function takeDurableRateLimit(env, bucketName, key, { limit, windowMs = 60_000, now = Date.now() } = {}) {
  const maxHits = Math.max(1, Number(limit) || 1);
  const winMs = Math.max(1000, Number(windowMs) || 60_000);
  const normKey = normalizeRateKey(key);

  const db = resolveRateLimitDb(env);
  if (typeof db?.prepare === 'function') {
    try {
      const bucketKey = await durableBucketKey(bucketName, normKey);
      const row = await db.prepare(RATE_LIMIT_UPSERT_SQL).bind(bucketKey, now, now + winMs).first();
      return formatD1RateLimitRow(row, maxHits, winMs, now);
    } catch (err) {
      if (!/no such table/i.test(String(err?.message ?? ''))) {
        throw err;
      }
    }
  }

  if (typeof env?.RL?.limit === 'function') {
    try {
      const res = await env.RL.limit({ key: `${bucketName}:${normKey}` });
      const allowed = Boolean(res?.success);
      return {
        allowed,
        retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil(winMs / 1000)),
        backend: 'cf-ratelimit',
      };
    } catch { /* fall through to memory */ }
  }

  return { ...takeRateLimit(bucketName, normKey, { limit: maxHits, windowMs: winMs, now }), backend: 'memory' };
}

export async function takeDurableRateLimits(env, checks, { now = Date.now() } = {}) {
  if (!Array.isArray(checks) || checks.length === 0) return [];
  const fallback = () => Promise.all(checks.map((c) => takeDurableRateLimit(env, c.bucketName, c.key, {
    limit: c.limit,
    windowMs: c.windowMs,
    now,
  })));

  const db = resolveRateLimitDb(env);
  if (typeof db?.prepare === 'function' && typeof db?.batch === 'function') {
    try {
      const prepared = await Promise.all(checks.map(async (c) => {
        const maxHits = Math.max(1, Number(c.limit) || 1);
        const winMs = Math.max(1000, Number(c.windowMs) || 60_000);
        const bucketKey = await durableBucketKey(c.bucketName, normalizeRateKey(c.key));
        return {
          maxHits,
          winMs,
          stmt: db.prepare(RATE_LIMIT_UPSERT_SQL).bind(bucketKey, now, now + winMs),
        };
      }));
      const results = await db.batch(prepared.map((p) => p.stmt));
      if (!Array.isArray(results)) throw new Error('d1-batch-invalid');
      return prepared.map((p, i) => formatD1RateLimitRow(results[i]?.results?.[0], p.maxHits, p.winMs, now));
    } catch {
      return fallback();
    }
  }

  return fallback();
}

export async function releaseDurableRateLimit(env, bucketName, key, { windowMs = 60_000, now = Date.now() } = {}) {
  const winMs = Math.max(1000, Number(windowMs) || 60_000);
  const normKey = normalizeRateKey(key);
  const db = resolveRateLimitDb(env);
  if (typeof db?.prepare === 'function') {
    try {
      const bucketKey = await durableBucketKey(bucketName, normKey);
      await db.prepare(
        'UPDATE api_rate_limits SET count = MAX(0, count - 1) WHERE bucket_key = ?1 AND expires_at > ?2',
      ).bind(bucketKey, now).run();
      return;
    } catch (err) {
      if (!/no such table/i.test(String(err?.message ?? ''))) {
        throw err;
      }
    }
  }
  const bucket = rateBuckets.get(bucketName);
  const list = bucket?.get(normKey)?.filter((ts) => ts > now - winMs);
  if (Array.isArray(list) && list.length > 0) {
    list.pop();
    if (list.length === 0) bucket.delete(normKey);
    else bucket.set(normKey, list);
  }
}

export async function verifyTurnstile(secretKey, token, ip, fetchImpl = fetch) {
  const secret = typeof secretKey === 'string' ? secretKey.trim() : '';
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!secret || !/^[A-Za-z0-9._-]{1,2048}$/.test(cleanToken)) return false;
  if (typeof fetchImpl !== 'function') return false;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl && typeof setTimeout === 'function' ? setTimeout(() => ctrl.abort(), 5000) : null;
  try {
    const params = new URLSearchParams({
      secret,
      response: cleanToken,
    });
    const cleanIp = typeof ip === 'string' ? ip.trim() : '';
    if (cleanIp && cleanIp !== 'unknown' && cleanIp !== 'public') {
      params.set('remoteip', cleanIp);
    }
    const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: params,
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (!res?.ok) return false;
    const data = await res.json().catch(() => null);
    return data?.success === true;
  } catch {
    return false;
  } finally {
    if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
  }
}

export async function enforceTurnstileIfConfigured(request, env, token, { fetchImpl = fetch, bypass = false } = {}) {
  const secret = typeof env?.TURNSTILE_SECRET_KEY === 'string' ? env.TURNSTILE_SECRET_KEY.trim() : '';
  if (bypass || !secret) return { ok: true };
  if (env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures') return { ok: true };
  try {
    if (isLoopbackHost(new URL(request.url).hostname)) return { ok: true };
  } catch { /* ignore */ }
  const candidate = token ?? request.headers.get('x-ps-turnstile-token');
  const ok = await verifyTurnstile(secret, candidate, clientIpFromRequest(request), fetchImpl);
  return ok ? { ok: true } : { ok: false, code: 'auth-required' };
}

export function apiJson(status, payload, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...API_SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export async function readBoundedBytes(request, limit) {
  const len = Number(request.headers?.get?.('content-length') ?? 0);
  if (Number.isFinite(len) && len > limit) throw new Error('body-too-large');
  if (!request.body) throw new Error('body-invalid');
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
    total += chunk.byteLength;
    if (total > limit) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new Error('body-too-large');
    }
    chunks.push(chunk);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return buf;
}

export async function readBoundedJsonWithSize(request, limit, { optional = false } = {}) {
  const len = Number(request.headers?.get?.('content-length') ?? 0);
  if (Number.isFinite(len) && len > limit) throw new Error('body-too-large');
  if (!request.body) {
    if (optional) return { data: {}, byteLength: 0 };
    throw new Error('body-invalid');
  }
  const buf = await readBoundedBytes(request, limit);
  if (!buf.byteLength) {
    if (optional) return { data: {}, byteLength: 0 };
    throw new Error('body-invalid');
  }
  return {
    data: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf)),
    byteLength: buf.byteLength,
  };
}
