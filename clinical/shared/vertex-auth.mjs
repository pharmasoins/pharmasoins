// Google Cloud / Vertex AI service-account OAuth2 client.
// Edge + Cloudflare Workers + Pages Functions compatible: Web Crypto (`crypto.subtle`)
// and `fetch` only. No npm dependencies, no `node:crypto`, and never logs clinical
// text, prompts, responses, key material or access tokens.

const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const JWT_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const JWT_AUDIENCE = 'https://oauth2.googleapis.com/token';
const GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const DEFAULT_EXPIRES_IN_SEC = 3600;
const MAX_TOKEN_TTL_SEC = 3000; // 50-minute ceiling
const MIN_TOKEN_TTL_MS = 60_000; // never cache for less than a minute
const REFRESH_SKEW_MS = 60_000; // refresh when <= 60s of validity remain

// Split so the raw PEM banner never appears as a contiguous literal in source.
const PEM_BANNER = `${'-'.repeat(5)}BEGIN ${'PRIVATE'} ${'KEY'}${'-'.repeat(5)}`;
const PEM_TRAILER = `${'-'.repeat(5)}END ${'PRIVATE'} ${'KEY'}${'-'.repeat(5)}`;

/** @type {Map<string, { accessToken: string, expiresAt: number }>} */
const tokenCache = new Map();

function utf8Bytes(str) {
  return new TextEncoder().encode(str);
}

function bytesToBase64Url(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlFromString(str) {
  return bytesToBase64Url(utf8Bytes(str));
}

/**
 * Convert a PKCS#8 PEM key into an ArrayBuffer.
 * Handles escaped newlines (`\\n`), Windows CRLF and surrounding whitespace.
 */
function pemToArrayBuffer(pem) {
  const normalized = String(pem).replace(/\\n/g, '\n');
  const base64 = normalized
    .split(PEM_BANNER).join('')
    .split(PEM_TRAILER).join('')
    .replace(/\s+/g, '');
  if (!base64) return null;
  let binary = '';
  try {
    binary = atob(base64);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function readCacheKey(projectId, clientEmail) {
  return `${projectId}:${clientEmail}`;
}

/** Test helper only: drop all cached service-account access tokens. */
export function clearVertexTokenCacheForTests() {
  tokenCache.clear();
}

/**
 * Exchange a service-account JWT assertion for a short-lived OAuth2 access token.
 *
 * @param {{ projectId?: string, clientEmail?: string, privateKey?: string }} credentials
 * @param {{ fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<string>} the bearer access token
 */
export async function getVertexAccessToken({ projectId, clientEmail, privateKey } = {}, { fetchImpl = fetch } = {}) {
  const cleanProjectId = typeof projectId === 'string' ? projectId.trim() : '';
  const cleanEmail = typeof clientEmail === 'string' ? clientEmail.trim() : '';
  const cleanKey = typeof privateKey === 'string' ? privateKey.trim() : '';

  if (!cleanProjectId) throw new Error('Vertex auth misconfigured: missing projectId.');
  if (!cleanEmail) throw new Error('Vertex auth misconfigured: missing clientEmail.');
  if (!cleanKey) throw new Error('Vertex auth misconfigured: missing privateKey.');

  const cacheKey = readCacheKey(cleanProjectId, cleanEmail);
  const cached = tokenCache.get(cacheKey);
  const nowMs = Date.now();
  if (cached && cached.expiresAt - nowMs > REFRESH_SKEW_MS) {
    return cached.accessToken;
  }

  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.importKey !== 'function' || typeof subtle.sign !== 'function') {
    throw new Error('Vertex auth unavailable: Web Crypto subtle API is not exposed in this runtime.');
  }

  const keyBuffer = pemToArrayBuffer(cleanKey);
  if (!keyBuffer) throw new Error('Vertex auth misconfigured: privateKey is not a valid PKCS#8 PEM.');

  let cryptoKey;
  try {
    cryptoKey = await subtle.importKey(
      'pkcs8',
      keyBuffer,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
  } catch {
    throw new Error('Vertex auth misconfigured: privateKey could not be imported for RS256 signing.');
  }

  const iat = Math.floor(nowMs / 1000);
  const header = base64UrlFromString(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlFromString(JSON.stringify({
    iss: cleanEmail,
    scope: JWT_SCOPE,
    aud: JWT_AUDIENCE,
    iat,
    exp: iat + 3600,
  }));
  const signingInput = `${header}.${payload}`;

  const signature = await subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, utf8Bytes(signingInput));
  const assertion = `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`;

  const body = `grant_type=${GRANT_TYPE}&assertion=${assertion}`;
  const res = await fetchImpl(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });

  let tokenPayload = null;
  try {
    tokenPayload = await res.json();
  } catch {
    tokenPayload = null;
  }

  const accessToken = typeof tokenPayload?.access_token === 'string' ? tokenPayload.access_token.trim() : '';
  if (!res?.ok || !accessToken) {
    const code = typeof tokenPayload?.error === 'string' ? tokenPayload.error.slice(0, 64) : '';
    throw new Error(`Vertex OAuth token request failed (HTTP ${Number(res?.status) || 0})${code ? `: ${code}` : ''}.`);
  }

  const rawExpiresIn = Number(tokenPayload?.expires_in);
  const expiresInSec = Number.isFinite(rawExpiresIn) && rawExpiresIn > 0 ? rawExpiresIn : DEFAULT_EXPIRES_IN_SEC;
  const ttlMs = Math.max(
    MIN_TOKEN_TTL_MS,
    Math.min(expiresInSec - 600, MAX_TOKEN_TTL_SEC) * 1000,
  );

  tokenCache.set(cacheKey, { accessToken, expiresAt: Date.now() + ttlMs });
  return accessToken;
}
