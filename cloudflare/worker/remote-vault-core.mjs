// Zero-knowledge encrypted vault cloud mirror core for opt-in Pharmasoins remote access.
// Stores ONLY opaque salted auth verifiers, SHA-256 email hashes, and client-encrypted AES-GCM blobs
// (vault.meta.json in passphrase mode only, events/*.enc, snapshot, and inbox/*.enc).
// Zero static `node:*` imports so Cloudflare Workers/Pages bundles cleanly without nodejs_compat.

import {
  sendRemoteAccessCodeEmail,
  sendRemoteLoginCodeEmail,
  sendRemoteSecurityNoticeEmail,
  emailConfigured,
} from './consultation-email.mjs';
import {
  API_SECURITY_HEADERS,
  apiJson,
  clientIpFromRequest,
  describeRateLimitBackend,
  isLoopbackHost,
  normalizeRateKey,
  readBoundedJsonWithSize,
  releaseDurableRateLimit,
  takeDurableRateLimit,
  takeDurableRateLimits,
  takeRateLimit,
} from './pages-guard.mjs';
import { USAGE_METRICS, recordUsageActor, recordUsageCount } from './usage-metrics.mjs';

const VAULT_ID_RE = /^[a-f0-9]{32}$/;
const PUBLIC_MAILBOX_RE = /^pub-[a-f0-9]{32}$/;
const PUBLIC_CHAL_RE = /^[a-f0-9]{16,64}$/;
const MONTH_DIR_RE = /^\d{4}-\d{2}$/;
const SAFE_FILE_RE = /^[A-Za-z0-9._-]+\.(?:enc|json)$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CODE_RE = /^\d{6}$/;
const HEX_64_RE = /^[a-f0-9]{64}$/;
const CHALLENGE_ID_RE = /^[a-f0-9]{32}$/;
const LOGIN_CHALLENGE_PREFIX = 'mfa:';

const MAX_SMALL_BODY = 256 * 1024;
const MAX_PUBLIC_INBOX_BODY = 512 * 1024;
const MAX_SNAPSHOT_BODY = 10 * 1024 * 1024;
const CHALLENGE_TTL_MS = 15 * 60_000;
const CHALLENGE_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 12 * 60 * 60_000;
const TRUSTED_DEVICE_TTL_MS = 30 * 24 * 60 * 60_000;
const PUBLIC_INBOX_TTL_MS = 24 * 60 * 60_000;
const PUBLIC_STATUS_TTL_MS = 30 * 24 * 60 * 60_000;
const PUBLIC_MAILBOX_ACTIVE_TTL_MS = 30 * 24 * 60 * 60_000;
const PUBLIC_INBOX_CHALLENGE_TTL_MS = 60_000;
const PUBLIC_INBOX_SESSION_TTL_MS = 12 * 60 * 60_000;
const PUBLIC_INBOX_WS_TICKET_TTL_MS = 60_000;
const PUBLIC_INBOX_MAX_PENDING = 100;
const STORE_PRUNE_INTERVAL_MS = 6 * 60 * 60_000;
const STATUS_PURGE_INTERVAL_MS = 60 * 60_000;
const MAX_TRACKED_PURGE_MAILBOXES = 1024;
const VALID_BLOB_PREFIX_RE = /^[A-Za-z0-9:.-]+\/?$/;

let lastStorePruneAt = 0;
const lastStatusPurgeByMailbox = new Map();

export function resetRemoteVaultMaintenanceClocks() {
  lastStorePruneAt = 0;
  lastStatusPurgeByMailbox.clear();
}

function normalizeBlobPrefixes(keyPrefixes) {
  if (!Array.isArray(keyPrefixes) || keyPrefixes.length === 0) return null;
  const clean = [];
  for (const raw of keyPrefixes) {
    const p = String(raw ?? '').trim();
    if (p && VALID_BLOB_PREFIX_RE.test(p) && !clean.includes(p)) {
      clean.push(p);
      if (clean.length >= 12) break;
    }
  }
  return clean.length > 0 ? clean : null;
}

function nextBlobPrefix(prefix) {
  return prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
}

function maybeScheduleStorePrune(store, now, waitUntil) {
  if (typeof store?.pruneExpired !== 'function') return;
  if (now - lastStorePruneAt < STORE_PRUNE_INTERVAL_MS) return;
  lastStorePruneAt = now;
  const task = Promise.resolve(store.pruneExpired({ now })).catch(() => null);
  if (typeof waitUntil === 'function') waitUntil(task);
}
const LOGIN_LOCKOUT_MS = 15 * 60_000;
const LOGIN_MAX_FAILURES = 5;
const SERVER_PBKDF2_ITERATIONS = 100_000;

const FORBIDDEN_PLAINTEXT_KEYS = new Set([
  'form', 'identity', 'answers', 'cases', 'followUps', 'openingHours', 'profile', 'auditLog', 'notes',
]);
const PUBLIC_INBOX_ENVELOPE_KEYS = new Set([
  'v', 'alg', 'vaultId', 'submissionId', 'keyId', 'sentAt', 'ephemeral', 'iv', 'ct',
]);
const PUBLIC_INBOX_EPH_KEYS = new Set(['kty', 'crv', 'x', 'y']);

const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function normalizeHostname(rawHost) {
  if (!rawHost) return '';
  const trimmed = String(rawHost).trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end > 0 ? trimmed.slice(0, end + 1) : trimmed;
  }
  return trimmed.split(':')[0];
}

/**
 * Dev enrollment codes are only allowed on an explicit, local, non-production development request.
 * A misconfigured REMOTE_VAULT_ALLOW_DEV_CODE=true on production or a public host must fail closed.
 */
export function isDevOtpCodeAllowed(env, request) {
  if (String(env?.REMOTE_VAULT_ALLOW_DEV_CODE || '').trim().toLowerCase() !== 'true') return false;
  const envNames = [env?.ENVIRONMENT, env?.APP_ENV, env?.NODE_ENV]
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean);
  if (envNames.includes('production') || envNames.includes('prod')) return false;
  if (String(env?.CF_PAGES_BRANCH || '').trim().toLowerCase() === 'main') return false;
  if (emailConfigured(env)) return false;
  let urlHost = '';
  try {
    urlHost = normalizeHostname(new URL(request?.url || '').hostname);
  } catch {
    return false;
  }
  if (!LOCAL_DEV_HOSTS.has(urlHost)) return false;
  const headerHost = request?.headers?.get?.('host');
  if (headerHost) {
    const normalizedHeaderHost = normalizeHostname(headerHost);
    if (!LOCAL_DEV_HOSTS.has(normalizedHeaderHost)) return false;
  }
  return true;
}

const enc = new TextEncoder();

function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

function hex(bytes) {
  return [...(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function toBase64Url(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000) {
    binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value) {
  if (typeof value !== 'string' || !value || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('remote-encoding-invalid');
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(value))));
  return hex(digest);
}

async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(String(message)));
  return hex(new Uint8Array(sig));
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function normalizeEmail(raw) {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (!clean || clean.length > 254 || !EMAIL_RE.test(clean)) return '';
  return clean;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const MIN_PEPPER_LENGTH = 32;

function resolvePepper(env, { loopback = false } = {}) {
  const raw = typeof env?.REMOTE_VAULT_PEPPER === 'string' ? env.REMOTE_VAULT_PEPPER.trim() : '';
  if (loopback || env?.CONSULTATION_PHARMACY_MODE === 'isolated-fixtures') {
    return raw || 'pharmasoins-remote-vault-default-pepper';
  }
  return raw.length >= MIN_PEPPER_LENGTH ? raw : null;
}

async function hashEmail(pepper, email) {
  return sha256Hex(`${pepper}|email|${email}`);
}

async function deterministicFakeSalt(pepper, emailHash) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${pepper}|fake-salt|${emailHash}`)));
  return toBase64Url(digest.subarray(0, 16));
}

async function hashServerVerifier(clientAuthKey, serverSalt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(String(clientAuthKey)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: fromBase64Url(serverSalt), iterations: SERVER_PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256,
  );
  return toBase64Url(new Uint8Array(bits));
}

function generateSixDigitCode() {
  const arr = randomBytes(4);
  const val = ((arr[0] << 24) | (arr[1] << 16) | (arr[2] << 8) | arr[3]) >>> 0;
  return String(val % 1_000_000).padStart(6, '0');
}

function cookieNameForUrl(url) {
  return url.protocol === 'https:' ? '__Host-ps_remote_vault' : 'ps_remote_vault';
}

function deviceCookieNameForUrl(url) {
  return url.protocol === 'https:' ? '__Host-ps_remote_device' : 'ps_remote_device';
}

function formatNamedCookie(url, name, token, maxAgeSec) {
  const base = `${name}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;
  return url.protocol === 'https:' ? `${base}; Secure` : base;
}

function formatSessionCookie(url, token, maxAgeSec) {
  return formatNamedCookie(url, cookieNameForUrl(url), token, maxAgeSec);
}

function formatDeviceCookie(url, token, maxAgeSec) {
  return formatNamedCookie(url, deviceCookieNameForUrl(url), token, maxAgeSec);
}

function parseNamedCookie(request, name) {
  const rawCookie = request.headers.get('cookie') ?? '';
  if (!rawCookie) return '';
  for (const part of rawCookie.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) !== name) continue;
    const val = trimmed.slice(eq + 1).trim();
    if (HEX_64_RE.test(val)) return val;
  }
  return '';
}

function parseSessionCookie(request, url) {
  return parseNamedCookie(request, cookieNameForUrl(url));
}

function parseDeviceCookie(request, url) {
  return parseNamedCookie(request, deviceCookieNameForUrl(url));
}

function apiJsonWithCookies(status, payload, cookies = []) {
  const res = apiJson(status, payload);
  for (const cookie of cookies) {
    if (cookie) res.headers.append('set-cookie', cookie);
  }
  return res;
}

async function maybeSendVerifiedSecurityNotice(env, account, pepper, body, event, fetchImpl, waitUntil) {
  const notifyEmail = normalizeEmail(body?.notifyEmail ?? body?.email);
  if (!notifyEmail || !pepper || !account?.emailHash) return;
  const candidateHash = await hashEmail(pepper, notifyEmail);
  if (!constantTimeEqual(candidateHash, account.emailHash)) return;
  const locale = body?.locale === 'en' ? 'en' : 'fr';
  const task = sendRemoteSecurityNoticeEmail(env, { to: notifyEmail, event, locale }, fetchImpl).catch(() => null);
  if (typeof waitUntil === 'function') waitUntil(task);
  else await task;
}

function validateRemoteMeta(meta, expectedVaultId = null) {
  if (!isPlainObject(meta)) return 'meta-invalid';
  if (meta.format !== 'pharmasoins-vault-meta' || meta.version !== 1) return 'meta-invalid';
  if (!VAULT_ID_RE.test(String(meta.vaultId ?? ''))) return 'meta-invalid';
  if (expectedVaultId && meta.vaultId !== expectedVaultId) return 'meta-vault-mismatch';
  if (meta.accessMode !== 'passphrase') return 'direct-mode-forbidden';
  if ('directKey' in meta || meta.directWrap) return 'direct-mode-forbidden';
  if (!isPlainObject(meta.passphraseWrap) || !isPlainObject(meta.passphraseWrap.kdf)
      || meta.passphraseWrap.kdf.name !== 'PBKDF2'
      || Number(meta.passphraseWrap.kdf.iterations) < 310_000
      || typeof meta.passphraseWrap.kdf.salt !== 'string'
      || typeof meta.passphraseWrap.iv !== 'string'
      || typeof meta.passphraseWrap.ct !== 'string') {
    return 'meta-invalid';
  }
  if (!isPlainObject(meta.recoveryWrap) || typeof meta.recoveryWrap.iv !== 'string' || typeof meta.recoveryWrap.ct !== 'string') {
    return 'meta-invalid';
  }
  return null;
}

function validateCipherBlob(obj, kind) {
  if (!isPlainObject(obj)) return 'blob-invalid';
  for (const key of FORBIDDEN_PLAINTEXT_KEYS) {
    if (key in obj) return 'plaintext-refused';
  }
  if (kind === 'event') {
    if (obj.v !== 1 || typeof obj.id !== 'string' || typeof obj.iv !== 'string' || typeof obj.ct !== 'string') {
      return 'event-invalid';
    }
    return null;
  }
  if (kind === 'snapshot') {
    if (obj.v !== 1 || typeof obj.iv !== 'string' || typeof obj.ct !== 'string') {
      return 'snapshot-invalid';
    }
    return null;
  }
  if (kind === 'inbox') {
    if (obj.v !== 1 || obj.alg !== 'P-256+HKDF-SHA256+AES-256-GCM'
        || typeof obj.iv !== 'string' || typeof obj.ct !== 'string') {
      return 'inbox-invalid';
    }
    return null;
  }
  if (kind === 'status') {
    if (obj.v !== 1 || obj.alg !== 'HKDF-SHA256+AES-256-GCM'
        || typeof obj.iv !== 'string' || typeof obj.ct !== 'string') {
      return 'status-invalid';
    }
    return null;
  }
  return 'blob-invalid';
}

function validateClientAuthInputs({ authSalt, clientAuthKey }) {
  try {
    if (fromBase64Url(authSalt).length < 16) return false;
    if (fromBase64Url(clientAuthKey).length < 16) return false;
    return true;
  } catch {
    return false;
  }
}

function parseBlobListKey(blobKey, prefix) {
  return String(blobKey ?? '').startsWith(prefix) ? String(blobKey).slice(prefix.length) : '';
}

function jsonError(status, code, extra = {}, headers = {}) {
  return apiJson(status, { ok: false, code, ...extra }, headers);
}

/**
 * Best-effort wake-up for the hibernating public-inbox hub. If the Worker or notify secret is not
 * configured, the pharmacy keeps polling; the blob remains the authority either way.
 */
async function notifyPublicInbox(env, mailboxId, type, submissionId) {
  const relay = env?.RELAY;
  const token = typeof env?.PUBLIC_INBOX_NOTIFY_TOKEN === 'string' ? env.PUBLIC_INBOX_NOTIFY_TOKEN.trim() : '';
  if (!relay || typeof relay.fetch !== 'function' || !token) return;
  try {
    await relay.fetch(new Request('https://relay/relay/v1/public-inbox/notify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ps-notify-token': token },
      body: JSON.stringify({ mailboxId, type, submissionId }),
    }));
  } catch {
    // Polling remains the fallback.
  }
}

async function schedulePublicInboxNotify(env, mailboxId, type, submissionId, waitUntil) {
  const promise = notifyPublicInbox(env, mailboxId, type, submissionId);
  if (typeof waitUntil === 'function') {
    waitUntil(promise);
    return;
  }
  await promise;
}

async function checkRateLimitBatch(env, checks, now) {
  const limits = await takeDurableRateLimits(env, checks, { now });
  const blocked = limits.find((l) => !l.allowed);
  return blocked ? jsonError(429, 'rate-limited', { retryAfterSec: blocked.retryAfterSec }) : null;
}

async function rejectWithIpRateLimit(env, bucketName, ip, { limit, windowMs, now }, status, code) {
  const ipLimit = await takeDurableRateLimit(env, bucketName, ip, { limit, windowMs, now });
  if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
  return jsonError(status, code);
}

function pad32Bytes(bytes) {
  if (bytes.length === 32) return bytes;
  const out = new Uint8Array(32);
  out.set(bytes, 32 - bytes.length);
  return out;
}

async function parseAndValidateCompactP256(vaultId, compactPk) {
  if (!VAULT_ID_RE.test(String(vaultId ?? ''))) throw new Error('vault-id-invalid');
  if (typeof compactPk !== 'string') throw new Error('pk-invalid');
  const parts = compactPk.trim().split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]{30,64}$/.test(parts[0]) || !/^[A-Za-z0-9_-]{30,64}$/.test(parts[1])) {
    throw new Error('pk-invalid');
  }
  let rawX;
  let rawY;
  try {
    rawX = fromBase64Url(parts[0]);
    rawY = fromBase64Url(parts[1]);
  } catch {
    throw new Error('pk-invalid');
  }
  if (rawX.length === 0 || rawX.length > 32 || rawY.length === 0 || rawY.length > 32) {
    throw new Error('pk-invalid');
  }
  const x = rawX.length === 32 ? parts[0] : toBase64Url(pad32Bytes(rawX));
  const y = rawY.length === 32 ? parts[1] : toBase64Url(pad32Bytes(rawY));
  const jwk = { kty: 'EC', crv: 'P-256', x, y };
  let publicKey;
  try {
    publicKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
  } catch {
    throw new Error('pk-invalid');
  }
  const canonicalPk = `${x}.${y}`;
  const keyId = (await sha256Hex(JSON.stringify({ crv: 'P-256', kty: 'EC', x, y }))).slice(0, 32);
  const mailboxId = `pub-${(await sha256Hex(`pubinbox|${vaultId}|${canonicalPk}`)).slice(0, 32)}`;
  return { jwk, publicKey, canonicalPk, keyId, mailboxId };
}

/**
 * In-memory zero-knowledge remote vault store for isolated unit tests.
 */
export function createMemoryRemoteVaultStore() {
  const accounts = new Map();
  const emailIndex = new Map();
  const challenges = new Map();
  const sessions = new Map();
  const trustedDevices = new Map();
  const blobs = new Map();

  const blobCompositeKey = (vaultId, blobKey) => `${vaultId}|${blobKey}`;

  return {
    async getAccountByEmailHash(emailHash) {
      const vaultId = emailIndex.get(emailHash);
      return vaultId ? structuredClone(accounts.get(vaultId) ?? null) : null;
    },
    async getAccountByVaultId(vaultId) {
      return structuredClone(accounts.get(vaultId) ?? null);
    },
    async getAccountBySyncTokenHash(syncTokenHash) {
      for (const acc of accounts.values()) {
        if (acc.syncTokenHash === syncTokenHash) return structuredClone(acc);
      }
      return null;
    },
    async saveAccount(account) {
      const prev = accounts.get(account.vaultId);
      if (prev && prev.emailHash !== account.emailHash) emailIndex.delete(prev.emailHash);
      accounts.set(account.vaultId, structuredClone(account));
      emailIndex.set(account.emailHash, account.vaultId);
    },
    async updateAccount(vaultId, patch) {
      const cur = accounts.get(vaultId);
      if (!cur) return null;
      const next = { ...cur, ...patch };
      accounts.set(vaultId, next);
      if (patch.emailHash && patch.emailHash !== cur.emailHash) {
        emailIndex.delete(cur.emailHash);
        emailIndex.set(patch.emailHash, vaultId);
      }
      return structuredClone(next);
    },
    async saveChallenge(challenge) {
      for (const [id, ch] of challenges) {
        if (ch.vaultId === challenge.vaultId || ch.expiresAt <= Date.now()) challenges.delete(id);
      }
      challenges.set(challenge.challengeId, structuredClone(challenge));
    },
    async getLatestChallenge(vaultId, emailHash) {
      for (const ch of challenges.values()) {
        if (ch.vaultId === vaultId && ch.emailHash === emailHash) return structuredClone(ch);
      }
      return null;
    },
    async incrementChallengeAttempts(challengeId) {
      const ch = challenges.get(challengeId);
      if (ch) ch.attempts += 1;
    },
    async deleteChallengesForVault(vaultId) {
      for (const [id, ch] of challenges) {
        if (ch.vaultId === vaultId) challenges.delete(id);
      }
    },
    async createSession(session) {
      sessions.set(session.sessionHash, structuredClone(session));
    },
    async getSession(sessionHash) {
      const s = sessions.get(sessionHash);
      return s ? structuredClone(s) : null;
    },
    async deleteSession(sessionHash) {
      sessions.delete(sessionHash);
    },
    async deleteSessionsForVault(vaultId, { exceptSessionHash = null } = {}) {
      let removed = 0;
      for (const [id, s] of sessions) {
        if (s.vaultId === vaultId && id !== exceptSessionHash) {
          sessions.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    async countActiveSessionsForVault(vaultId, { now = Date.now() } = {}) {
      let n = 0;
      for (const s of sessions.values()) {
        if (s.vaultId === vaultId && s.expiresAt > now) n += 1;
      }
      return n;
    },
    async createTrustedDevice(device) {
      trustedDevices.set(device.deviceHash, structuredClone(device));
    },
    async getTrustedDevice(deviceHash) {
      const d = trustedDevices.get(deviceHash);
      return d ? structuredClone(d) : null;
    },
    async touchTrustedDevice(deviceHash, lastUsedAt) {
      const d = trustedDevices.get(deviceHash);
      if (d) d.lastUsedAt = lastUsedAt;
    },
    async deleteTrustedDevice(deviceHash) {
      trustedDevices.delete(deviceHash);
    },
    async deleteTrustedDevicesForVault(vaultId) {
      let removed = 0;
      for (const [id, d] of trustedDevices) {
        if (d.vaultId === vaultId) {
          trustedDevices.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    async countTrustedDevicesForVault(vaultId, { now = Date.now() } = {}) {
      let n = 0;
      for (const d of trustedDevices.values()) {
        if (d.vaultId === vaultId && d.expiresAt > now) n += 1;
      }
      return n;
    },
    async putBlob({ vaultId, blobKey, kind, payloadText, updatedAt }) {
      blobs.set(blobCompositeKey(vaultId, blobKey), { vaultId, blobKey, kind, payload: payloadText, updatedAt });
    },
    async getBlob({ vaultId, blobKey }) {
      const row = blobs.get(blobCompositeKey(vaultId, blobKey));
      return row ? structuredClone(row) : null;
    },
    async listBlobs({ vaultId, kind, includePayload = false, keyPrefixes = null }) {
      const prefixes = normalizeBlobPrefixes(keyPrefixes);
      const out = [];
      for (const row of blobs.values()) {
        if (row.vaultId === vaultId && (!kind || row.kind === kind)) {
          if (prefixes && !prefixes.some((p) => row.blobKey.startsWith(p))) continue;
          out.push(includePayload
            ? { blobKey: row.blobKey, kind: row.kind, updatedAt: row.updatedAt, payload: row.payload }
            : { blobKey: row.blobKey, kind: row.kind, updatedAt: row.updatedAt });
        }
      }
      if (!kind || kind === 'public_mailbox_active') {
        addIfExists('pubreg', 'public_mailbox_active', path.join(vaultDir, 'pubreg.json'));
      }
      out.sort((a, b) => a.blobKey.localeCompare(b.blobKey));
      return out;
    },
    async getManifestSummary({ vaultId }) {
      let updatedAt = 0;
      let hasSnapshot = false;
      let eventCount = 0;
      let inboxCount = 0;
      for (const row of blobs.values()) {
        if (row.vaultId !== vaultId) continue;
        if (row.updatedAt > updatedAt) updatedAt = row.updatedAt;
        if (row.kind === 'snapshot') hasSnapshot = true;
        else if (row.kind === 'event') eventCount += 1;
        else if (row.kind === 'inbox') inboxCount += 1;
      }
      return { updatedAt, hasSnapshot, eventCount, inboxCount };
    },
    async pruneExpired({ now = Date.now() } = {}) {
      for (const [id, ch] of challenges) if (ch.expiresAt <= now) challenges.delete(id);
      for (const [id, s] of sessions) if (s.expiresAt <= now) sessions.delete(id);
      for (const [id, d] of trustedDevices) if (d.expiresAt <= now) trustedDevices.delete(id);
      const inboxCutoff = now - PUBLIC_INBOX_TTL_MS;
      const statusCutoff = now - PUBLIC_STATUS_TTL_MS;
      const chalCutoff = now - PUBLIC_INBOX_CHALLENGE_TTL_MS;
      const regCutoff = now - PUBLIC_MAILBOX_ACTIVE_TTL_MS;
      for (const [k, row] of blobs) {
        const ts = Number(row.updatedAt ?? 0);
        if (
          (row.kind === 'public_inbox' && ts <= inboxCutoff)
          || ((row.kind === 'public_status' || row.kind === 'public_status_meta') && ts <= statusCutoff)
          || (row.kind === 'public_inbox_challenge' && ts <= chalCutoff)
          || (row.kind === 'public_mailbox_active' && ts <= regCutoff)
        ) {
          blobs.delete(k);
        }
      }
    },
    async deleteBlob({ vaultId, blobKey }) {
      blobs.delete(blobCompositeKey(vaultId, blobKey));
    },
    async deleteVaultAccountAndAllBlobs(vaultId) {
      const cur = accounts.get(vaultId);
      if (cur) emailIndex.delete(cur.emailHash);
      accounts.delete(vaultId);
      const mfaKey = `${LOGIN_CHALLENGE_PREFIX}${vaultId}`;
      for (const [id, ch] of challenges) if (ch.vaultId === vaultId || ch.vaultId === mfaKey) challenges.delete(id);
      for (const [id, s] of sessions) if (s.vaultId === vaultId) sessions.delete(id);
      for (const [id, d] of trustedDevices) if (d.vaultId === vaultId) trustedDevices.delete(id);
      for (const [k, row] of blobs) if (row.vaultId === vaultId) blobs.delete(k);
    },
  };
}

/**
 * Local JSON-on-disk store used by `scripts/pharmacy-vault-server.mjs --enable-remote-vault` in E2E tests.
 */
export function createFsRemoteVaultStore(dir, deps = {}) {
  const fs = deps.fs ?? globalThis.process?.getBuiltinModule?.('node:fs');
  const path = deps.path ?? globalThis.process?.getBuiltinModule?.('node:path');
  if (!fs || !path) throw new Error('fs-store-unavailable');

  const baseDir = path.resolve(dir);
  const statePath = path.join(baseDir, 'state.json');
  const blobsRoot = path.join(baseDir, 'blobs');

  const ensureDir = (target) => {
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
  };

  const atomicWriteText = (target, text) => {
    ensureDir(path.dirname(target));
    const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, target);
  };

  const readState = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      return {
        accounts: parsed?.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {},
        challenges: parsed?.challenges && typeof parsed.challenges === 'object' ? parsed.challenges : {},
        sessions: parsed?.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
        trustedDevices: parsed?.trustedDevices && typeof parsed.trustedDevices === 'object' ? parsed.trustedDevices : {},
      };
    } catch {
      return { accounts: {}, challenges: {}, sessions: {}, trustedDevices: {} };
    }
  };

  const writeState = (state) => {
    atomicWriteText(statePath, JSON.stringify(state, null, 2));
  };

  const resolveBlobFile = (vaultId, blobKey) => {
    const cleanId = String(vaultId ?? '');
    if (!VAULT_ID_RE.test(cleanId) && !PUBLIC_MAILBOX_RE.test(cleanId)) throw new Error('vault-id-invalid');
    const vaultDir = path.join(blobsRoot, cleanId);
    if (blobKey === 'meta') return path.join(vaultDir, 'meta.json');
    if (blobKey === 'snapshot') return path.join(vaultDir, 'snapshot.json');
    if (blobKey.startsWith('event:')) {
      const rel = blobKey.slice('event:'.length);
      const parts = rel.split('/');
      if (parts.length !== 2 || !MONTH_DIR_RE.test(parts[0]) || !SAFE_FILE_RE.test(parts[1])) {
        throw new Error('blob-key-invalid');
      }
      return path.join(vaultDir, 'events', parts[0], parts[1]);
    }
    if (blobKey.startsWith('inbox:')) {
      const name = blobKey.slice('inbox:'.length);
      if (!SAFE_FILE_RE.test(name) || name.includes('..')) throw new Error('blob-key-invalid');
      return path.join(vaultDir, 'inbox', name);
    }
    if (blobKey.startsWith('pubinbox:')) {
      const name = blobKey.slice('pubinbox:'.length);
      if (!SAFE_FILE_RE.test(name) || name.includes('..')) throw new Error('blob-key-invalid');
      return path.join(vaultDir, 'pubinbox', name);
    }
    if (blobKey.startsWith('pubchal:')) {
      const id = blobKey.slice('pubchal:'.length);
      if (!PUBLIC_CHAL_RE.test(id)) throw new Error('blob-key-invalid');
      return path.join(vaultDir, 'pubchal', `${id}.json`);
    }
    if (blobKey.startsWith('pubstatusmeta:')) {
      const id = blobKey.slice('pubstatusmeta:'.length);
      if (!PUBLIC_CHAL_RE.test(id)) throw new Error('blob-key-invalid');
      return path.join(vaultDir, 'pubstatusmeta', `${id}.json`);
    }
    if (blobKey.startsWith('pubstatus:')) {
      const id = blobKey.slice('pubstatus:'.length);
      if (!PUBLIC_CHAL_RE.test(id)) throw new Error('blob-key-invalid');
      return path.join(vaultDir, 'pubstatus', `${id}.json`);
    }
    if (blobKey === 'pubreg') {
      return path.join(vaultDir, 'pubreg.json');
    }
    throw new Error('blob-key-invalid');
  };

  return {
    async getAccountByEmailHash(emailHash) {
      const state = readState();
      for (const acc of Object.values(state.accounts)) {
        if (acc.emailHash === emailHash) return structuredClone(acc);
      }
      return null;
    },
    async getAccountByVaultId(vaultId) {
      const state = readState();
      return state.accounts[vaultId] ? structuredClone(state.accounts[vaultId]) : null;
    },
    async getAccountBySyncTokenHash(syncTokenHash) {
      const state = readState();
      for (const acc of Object.values(state.accounts)) {
        if (acc.syncTokenHash === syncTokenHash) return structuredClone(acc);
      }
      return null;
    },
    async saveAccount(account) {
      const state = readState();
      state.accounts[account.vaultId] = structuredClone(account);
      writeState(state);
    },
    async updateAccount(vaultId, patch) {
      const state = readState();
      const cur = state.accounts[vaultId];
      if (!cur) return null;
      state.accounts[vaultId] = { ...cur, ...patch };
      writeState(state);
      return structuredClone(state.accounts[vaultId]);
    },
    async saveChallenge(challenge) {
      const state = readState();
      const now = Date.now();
      for (const [id, ch] of Object.entries(state.challenges)) {
        if (ch.vaultId === challenge.vaultId || ch.expiresAt <= now) delete state.challenges[id];
      }
      state.challenges[challenge.challengeId] = structuredClone(challenge);
      writeState(state);
    },
    async getLatestChallenge(vaultId, emailHash) {
      const state = readState();
      for (const ch of Object.values(state.challenges)) {
        if (ch.vaultId === vaultId && ch.emailHash === emailHash) return structuredClone(ch);
      }
      return null;
    },
    async incrementChallengeAttempts(challengeId) {
      const state = readState();
      if (state.challenges[challengeId]) {
        state.challenges[challengeId].attempts += 1;
        writeState(state);
      }
    },
    async deleteChallengesForVault(vaultId) {
      const state = readState();
      for (const [id, ch] of Object.entries(state.challenges)) {
        if (ch.vaultId === vaultId) delete state.challenges[id];
      }
      writeState(state);
    },
    async createSession(session) {
      const state = readState();
      state.sessions[session.sessionHash] = structuredClone(session);
      writeState(state);
    },
    async getSession(sessionHash) {
      const state = readState();
      return state.sessions[sessionHash] ? structuredClone(state.sessions[sessionHash]) : null;
    },
    async deleteSession(sessionHash) {
      const state = readState();
      if (sessionHash in state.sessions) {
        delete state.sessions[sessionHash];
        writeState(state);
      }
    },
    async deleteSessionsForVault(vaultId, { exceptSessionHash = null } = {}) {
      const state = readState();
      let removed = 0;
      for (const [id, s] of Object.entries(state.sessions)) {
        if (s?.vaultId === vaultId && id !== exceptSessionHash) {
          delete state.sessions[id];
          removed += 1;
        }
      }
      if (removed > 0) writeState(state);
      return removed;
    },
    async countActiveSessionsForVault(vaultId, { now = Date.now() } = {}) {
      const state = readState();
      let n = 0;
      for (const s of Object.values(state.sessions)) {
        if (s?.vaultId === vaultId && Number(s?.expiresAt ?? 0) > now) n += 1;
      }
      return n;
    },
    async createTrustedDevice(device) {
      const state = readState();
      state.trustedDevices[device.deviceHash] = structuredClone(device);
      writeState(state);
    },
    async getTrustedDevice(deviceHash) {
      const state = readState();
      return state.trustedDevices[deviceHash] ? structuredClone(state.trustedDevices[deviceHash]) : null;
    },
    async touchTrustedDevice(deviceHash, lastUsedAt) {
      const state = readState();
      if (state.trustedDevices[deviceHash]) {
        state.trustedDevices[deviceHash].lastUsedAt = lastUsedAt;
        writeState(state);
      }
    },
    async deleteTrustedDevice(deviceHash) {
      const state = readState();
      if (deviceHash in state.trustedDevices) {
        delete state.trustedDevices[deviceHash];
        writeState(state);
      }
    },
    async deleteTrustedDevicesForVault(vaultId) {
      const state = readState();
      let removed = 0;
      for (const [id, d] of Object.entries(state.trustedDevices)) {
        if (d?.vaultId === vaultId) {
          delete state.trustedDevices[id];
          removed += 1;
        }
      }
      if (removed > 0) writeState(state);
      return removed;
    },
    async countTrustedDevicesForVault(vaultId, { now = Date.now() } = {}) {
      const state = readState();
      let n = 0;
      for (const d of Object.values(state.trustedDevices)) {
        if (d?.vaultId === vaultId && Number(d?.expiresAt ?? 0) > now) n += 1;
      }
      return n;
    },
    async putBlob({ vaultId, blobKey, kind, payloadText, updatedAt }) {
      const target = resolveBlobFile(vaultId, blobKey);
      atomicWriteText(target, JSON.stringify({ kind, updatedAt, payload: payloadText }));
    },
    async getBlob({ vaultId, blobKey }) {
      const target = resolveBlobFile(vaultId, blobKey);
      try {
        const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
        return { blobKey, kind: parsed.kind, updatedAt: parsed.updatedAt, payload: parsed.payload };
      } catch {
        return null;
      }
    },
    async listBlobs({ vaultId, kind, includePayload = false, keyPrefixes = null }) {
      const vaultDir = path.join(blobsRoot, vaultId);
      const prefixes = normalizeBlobPrefixes(keyPrefixes);
      const out = [];
      const addIfExists = (blobKey, k, file) => {
        if (prefixes && !prefixes.some((p) => blobKey.startsWith(p))) return;
        if (fs.existsSync(file)) {
          let updatedAt = 0;
          let payload = null;
          try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            updatedAt = parsed?.updatedAt ?? 0;
            if (includePayload) payload = parsed?.payload ?? null;
          } catch { /* ignore */ }
          out.push(includePayload
            ? { blobKey, kind: k, updatedAt, payload }
            : { blobKey, kind: k, updatedAt });
        }
      };
      if (!kind || kind === 'meta') addIfExists('meta', 'meta', path.join(vaultDir, 'meta.json'));
      if (!kind || kind === 'snapshot') addIfExists('snapshot', 'snapshot', path.join(vaultDir, 'snapshot.json'));
      if (!kind || kind === 'event') {
        const evDir = path.join(vaultDir, 'events');
        if (fs.existsSync(evDir)) {
          for (const monthEntry of fs.readdirSync(evDir, { withFileTypes: true })) {
            if (!monthEntry.isDirectory() || !MONTH_DIR_RE.test(monthEntry.name)) continue;
            const monthPath = path.join(evDir, monthEntry.name);
            for (const f of fs.readdirSync(monthPath)) {
              if (!SAFE_FILE_RE.test(f)) continue;
              addIfExists(`event:${monthEntry.name}/${f}`, 'event', path.join(monthPath, f));
            }
          }
        }
      }
      if (!kind || kind === 'inbox') {
        const inDir = path.join(vaultDir, 'inbox');
        if (fs.existsSync(inDir)) {
          for (const f of fs.readdirSync(inDir)) {
            if (!SAFE_FILE_RE.test(f)) continue;
            addIfExists(`inbox:${f}`, 'inbox', path.join(inDir, f));
          }
        }
      }
      if (!kind || kind === 'public_inbox') {
        const pubInDir = path.join(vaultDir, 'pubinbox');
        if (fs.existsSync(pubInDir)) {
          for (const f of fs.readdirSync(pubInDir)) {
            if (!SAFE_FILE_RE.test(f)) continue;
            addIfExists(`pubinbox:${f}`, 'public_inbox', path.join(pubInDir, f));
          }
        }
      }
      if (!kind || kind === 'public_inbox_challenge') {
        const pubChalDir = path.join(vaultDir, 'pubchal');
        if (fs.existsSync(pubChalDir)) {
          for (const f of fs.readdirSync(pubChalDir)) {
            if (!f.endsWith('.json')) continue;
            const id = f.slice(0, -5);
            if (!PUBLIC_CHAL_RE.test(id)) continue;
            addIfExists(`pubchal:${id}`, 'public_inbox_challenge', path.join(pubChalDir, f));
          }
        }
      }
      if (!kind || kind === 'public_status_meta') {
        const metaDir = path.join(vaultDir, 'pubstatusmeta');
        if (fs.existsSync(metaDir)) {
          for (const f of fs.readdirSync(metaDir)) {
            if (!f.endsWith('.json')) continue;
            const id = f.slice(0, -5);
            if (!PUBLIC_CHAL_RE.test(id)) continue;
            addIfExists(`pubstatusmeta:${id}`, 'public_status_meta', path.join(metaDir, f));
          }
        }
      }
      if (!kind || kind === 'public_status') {
        const statusDir = path.join(vaultDir, 'pubstatus');
        if (fs.existsSync(statusDir)) {
          for (const f of fs.readdirSync(statusDir)) {
            if (!f.endsWith('.json')) continue;
            const id = f.slice(0, -5);
            if (!PUBLIC_CHAL_RE.test(id)) continue;
            addIfExists(`pubstatus:${id}`, 'public_status', path.join(statusDir, f));
          }
        }
      }
      if (!kind || kind === 'public_mailbox_active') {
        addIfExists('pubreg', 'public_mailbox_active', path.join(vaultDir, 'pubreg.json'));
      }
      out.sort((a, b) => a.blobKey.localeCompare(b.blobKey));
      return out;
    },
    async deleteBlob({ vaultId, blobKey }) {
      const target = resolveBlobFile(vaultId, blobKey);
      try { fs.unlinkSync(target); } catch { /* ignore */ }
    },
    async getManifestSummary({ vaultId }) {
      const rows = await this.listBlobs({ vaultId });
      let updatedAt = 0;
      let hasSnapshot = false;
      let eventCount = 0;
      let inboxCount = 0;
      for (const row of rows) {
        if (row.updatedAt > updatedAt) updatedAt = row.updatedAt;
        if (row.kind === 'snapshot') hasSnapshot = true;
        else if (row.kind === 'event') eventCount += 1;
        else if (row.kind === 'inbox') inboxCount += 1;
      }
      return { updatedAt, hasSnapshot, eventCount, inboxCount };
    },
    async pruneExpired({ now = Date.now() } = {}) {
      const state = readState();
      let dirty = false;
      for (const [id, ch] of Object.entries(state.challenges)) {
        if (Number(ch?.expiresAt ?? 0) <= now) { delete state.challenges[id]; dirty = true; }
      }
      for (const [id, s] of Object.entries(state.sessions)) {
        if (Number(s?.expiresAt ?? 0) <= now) { delete state.sessions[id]; dirty = true; }
      }
      for (const [id, d] of Object.entries(state.trustedDevices)) {
        if (Number(d?.expiresAt ?? 0) <= now) { delete state.trustedDevices[id]; dirty = true; }
      }
      if (dirty) writeState(state);
      const inboxCutoff = now - PUBLIC_INBOX_TTL_MS;
      const statusCutoff = now - PUBLIC_STATUS_TTL_MS;
      const chalCutoff = now - PUBLIC_INBOX_CHALLENGE_TTL_MS;
      const regCutoff = now - PUBLIC_MAILBOX_ACTIVE_TTL_MS;
      if (fs.existsSync(blobsRoot)) {
        for (const entry of fs.readdirSync(blobsRoot, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const vaultId = entry.name;
          for (const [kind, cutoff] of [
            ['public_inbox', inboxCutoff],
            ['public_status', statusCutoff],
            ['public_status_meta', statusCutoff],
            ['public_inbox_challenge', chalCutoff],
            ['public_mailbox_active', regCutoff],
          ]) {
            const rows = await this.listBlobs({ vaultId, kind });
            for (const row of rows) {
              if (Number(row.updatedAt ?? 0) <= cutoff) {
                await this.deleteBlob({ vaultId, blobKey: row.blobKey });
              }
            }
          }
        }
      }
    },
    async deleteVaultAccountAndAllBlobs(vaultId) {
      const state = readState();
      delete state.accounts[vaultId];
      const mfaKey = `${LOGIN_CHALLENGE_PREFIX}${vaultId}`;
      for (const [id, ch] of Object.entries(state.challenges)) {
        if (ch.vaultId === vaultId || ch.vaultId === mfaKey) delete state.challenges[id];
      }
      for (const [id, s] of Object.entries(state.sessions)) {
        if (s.vaultId === vaultId) delete state.sessions[id];
      }
      for (const [id, d] of Object.entries(state.trustedDevices)) {
        if (d.vaultId === vaultId) delete state.trustedDevices[id];
      }
      writeState(state);
      const vaultDir = path.join(blobsRoot, vaultId);
      try { fs.rmSync(vaultDir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

function mapAccountRow(row) {
  if (!row) return null;
  return {
    vaultId: row.vault_id,
    emailHash: row.email_hash,
    authSalt: row.auth_salt,
    serverSalt: row.server_salt,
    authVerifierHash: row.auth_verifier_hash,
    syncTokenHash: row.sync_token_hash,
    failedAttempts: Number(row.failed_attempts ?? 0),
    lockedUntil: Number(row.locked_until ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    createdAt: Number(row.created_at ?? 0),
  };
}

/**
 * Production Cloudflare D1 (+ optional R2 snapshot offload) zero-knowledge remote vault store.
 */
export function createD1RemoteVaultStore(db, r2Bucket = null) {
  if (!db) throw new Error('d1-database-required');
  return {
    async getAccountByEmailHash(emailHash) {
      const row = await db.prepare('SELECT * FROM remote_vault_accounts WHERE email_hash = ? LIMIT 1').bind(emailHash).first();
      return mapAccountRow(row);
    },
    async getAccountByVaultId(vaultId) {
      const row = await db.prepare('SELECT * FROM remote_vault_accounts WHERE vault_id = ? LIMIT 1').bind(vaultId).first();
      return mapAccountRow(row);
    },
    async getAccountBySyncTokenHash(syncTokenHash) {
      const row = await db.prepare('SELECT * FROM remote_vault_accounts WHERE sync_token_hash = ? LIMIT 1').bind(syncTokenHash).first();
      return mapAccountRow(row);
    },
    async saveAccount(account) {
      await db.prepare(
        `INSERT INTO remote_vault_accounts (
          vault_id, email_hash, auth_salt, server_salt, auth_verifier_hash,
          sync_token_hash, failed_attempts, locked_until, updated_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(vault_id) DO UPDATE SET
          email_hash = excluded.email_hash,
          auth_salt = excluded.auth_salt,
          server_salt = excluded.server_salt,
          auth_verifier_hash = excluded.auth_verifier_hash,
          sync_token_hash = excluded.sync_token_hash,
          failed_attempts = excluded.failed_attempts,
          locked_until = excluded.locked_until,
          updated_at = excluded.updated_at`,
      ).bind(
        account.vaultId, account.emailHash, account.authSalt, account.serverSalt, account.authVerifierHash,
        account.syncTokenHash, account.failedAttempts, account.lockedUntil, account.updatedAt, account.createdAt,
      ).run();
    },
    async updateAccount(vaultId, patch) {
      const current = await this.getAccountByVaultId(vaultId);
      if (!current) return null;
      const merged = { ...current, ...patch };
      await this.saveAccount(merged);
      return merged;
    },
    async saveChallenge(challenge) {
      await db.prepare('DELETE FROM remote_vault_challenges WHERE vault_id = ? OR expires_at <= ?')
        .bind(challenge.vaultId, Date.now()).run();
      await db.prepare(
        `INSERT INTO remote_vault_challenges (
          challenge_id, vault_id, email_hash, code_hash, attempts, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        challenge.challengeId, challenge.vaultId, challenge.emailHash, challenge.codeHash,
        challenge.attempts, challenge.expiresAt, challenge.createdAt,
      ).run();
    },
    async getLatestChallenge(vaultId, emailHash) {
      const row = await db.prepare(
        'SELECT * FROM remote_vault_challenges WHERE vault_id = ? AND email_hash = ? ORDER BY created_at DESC LIMIT 1',
      ).bind(vaultId, emailHash).first();
      if (!row) return null;
      return {
        challengeId: row.challenge_id,
        vaultId: row.vault_id,
        emailHash: row.email_hash,
        codeHash: row.code_hash,
        attempts: Number(row.attempts ?? 0),
        expiresAt: Number(row.expires_at ?? 0),
        createdAt: Number(row.created_at ?? 0),
      };
    },
    async incrementChallengeAttempts(challengeId) {
      await db.prepare('UPDATE remote_vault_challenges SET attempts = attempts + 1 WHERE challenge_id = ?')
        .bind(challengeId).run();
    },
    async deleteChallengesForVault(vaultId) {
      await db.prepare('DELETE FROM remote_vault_challenges WHERE vault_id = ?').bind(vaultId).run();
    },
    async createSession(session) {
      await db.prepare(
        'INSERT INTO remote_vault_sessions (session_hash, vault_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
      ).bind(session.sessionHash, session.vaultId, session.expiresAt, session.createdAt).run();
    },
    async getSession(sessionHash) {
      const row = await db.prepare(
        'SELECT session_hash, vault_id, expires_at, created_at FROM remote_vault_sessions WHERE session_hash = ? LIMIT 1',
      ).bind(sessionHash).first();
      if (!row) return null;
      return {
        sessionHash: row.session_hash,
        vaultId: row.vault_id,
        expiresAt: Number(row.expires_at ?? 0),
        createdAt: Number(row.created_at ?? 0),
      };
    },
    async deleteSession(sessionHash) {
      await db.prepare('DELETE FROM remote_vault_sessions WHERE session_hash = ?').bind(sessionHash).run();
    },
    async deleteSessionsForVault(vaultId, { exceptSessionHash = null } = {}) {
      if (exceptSessionHash) {
        await db.prepare('DELETE FROM remote_vault_sessions WHERE vault_id = ? AND session_hash != ?')
          .bind(vaultId, exceptSessionHash).run();
      } else {
        await db.prepare('DELETE FROM remote_vault_sessions WHERE vault_id = ?').bind(vaultId).run();
      }
    },
    async countActiveSessionsForVault(vaultId, { now = Date.now() } = {}) {
      const row = await db.prepare('SELECT COUNT(*) AS n FROM remote_vault_sessions WHERE vault_id = ? AND expires_at > ?')
        .bind(vaultId, now).first();
      return Number(row?.n ?? 0);
    },
    async createTrustedDevice(device) {
      try {
        await db.prepare(
          'INSERT OR REPLACE INTO remote_vault_trusted_devices (device_hash, vault_id, expires_at, last_used_at, created_at) VALUES (?, ?, ?, ?, ?)',
        ).bind(device.deviceHash, device.vaultId, device.expiresAt, device.lastUsedAt, device.createdAt).run();
      } catch (err) {
        if (!/no such table/i.test(String(err?.message ?? ''))) throw err;
      }
    },
    async getTrustedDevice(deviceHash) {
      try {
        const row = await db.prepare(
          'SELECT device_hash, vault_id, expires_at, last_used_at, created_at FROM remote_vault_trusted_devices WHERE device_hash = ? LIMIT 1',
        ).bind(deviceHash).first();
        if (!row) return null;
        return {
          deviceHash: row.device_hash,
          vaultId: row.vault_id,
          expiresAt: Number(row.expires_at ?? 0),
          lastUsedAt: Number(row.last_used_at ?? 0),
          createdAt: Number(row.created_at ?? 0),
        };
      } catch (err) {
        if (/no such table/i.test(String(err?.message ?? ''))) return null;
        throw err;
      }
    },
    async touchTrustedDevice(deviceHash, lastUsedAt) {
      try {
        await db.prepare('UPDATE remote_vault_trusted_devices SET last_used_at = ? WHERE device_hash = ?')
          .bind(lastUsedAt, deviceHash).run();
      } catch (err) {
        if (!/no such table/i.test(String(err?.message ?? ''))) throw err;
      }
    },
    async deleteTrustedDevice(deviceHash) {
      try {
        await db.prepare('DELETE FROM remote_vault_trusted_devices WHERE device_hash = ?').bind(deviceHash).run();
      } catch (err) {
        if (!/no such table/i.test(String(err?.message ?? ''))) throw err;
      }
    },
    async deleteTrustedDevicesForVault(vaultId) {
      try {
        await db.prepare('DELETE FROM remote_vault_trusted_devices WHERE vault_id = ?').bind(vaultId).run();
      } catch (err) {
        if (!/no such table/i.test(String(err?.message ?? ''))) throw err;
      }
    },
    async countTrustedDevicesForVault(vaultId, { now = Date.now() } = {}) {
      try {
        const row = await db.prepare(
          'SELECT COUNT(*) AS n FROM remote_vault_trusted_devices WHERE vault_id = ? AND expires_at > ?',
        ).bind(vaultId, now).first();
        return Number(row?.n ?? 0);
      } catch (err) {
        if (/no such table/i.test(String(err?.message ?? ''))) return 0;
        throw err;
      }
    },
    async putBlob({ vaultId, blobKey, kind, payloadText, updatedAt }) {
      let storedPayload = payloadText;
      let r2Key = null;
      if (kind === 'snapshot' && r2Bucket && typeof r2Bucket.put === 'function') {
        r2Key = `vaults/${vaultId}/snapshot.json`;
        await r2Bucket.put(r2Key, payloadText);
        storedPayload = null;
      }
      await db.prepare(
        `INSERT INTO remote_vault_blobs (vault_id, blob_key, kind, payload, r2_key, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(vault_id, blob_key) DO UPDATE SET
          kind = excluded.kind,
          payload = excluded.payload,
          r2_key = excluded.r2_key,
          updated_at = excluded.updated_at`,
      ).bind(vaultId, blobKey, kind, storedPayload, r2Key, updatedAt).run();
    },
    async getBlob({ vaultId, blobKey }) {
      const row = await db.prepare(
        'SELECT blob_key, kind, payload, r2_key, updated_at FROM remote_vault_blobs WHERE vault_id = ? AND blob_key = ? LIMIT 1',
      ).bind(vaultId, blobKey).first();
      if (!row) return null;
      let payload = row.payload;
      if (row.r2_key && r2Bucket && typeof r2Bucket.get === 'function') {
        const obj = await r2Bucket.get(row.r2_key);
        if (!obj) return null;
        payload = await obj.text();
      }
      return { blobKey: row.blob_key, kind: row.kind, payload, updatedAt: Number(row.updated_at ?? 0) };
    },
    async listBlobs({ vaultId, kind, includePayload = false, keyPrefixes = null }) {
      const cols = includePayload ? 'blob_key, kind, payload, updated_at' : 'blob_key, kind, updated_at';
      const prefixes = normalizeBlobPrefixes(keyPrefixes);
      let stmt;
      if (prefixes) {
        const clauses = prefixes.map(() => '(blob_key >= ? AND blob_key < ?)').join(' OR ');
        const rangeBinds = [];
        for (const p of prefixes) rangeBinds.push(p, nextBlobPrefix(p));
        const binds = [vaultId, ...(kind ? [kind] : []), ...rangeBinds];
        const kindSql = kind ? 'AND kind = ? ' : '';
        stmt = db.prepare(
          `SELECT ${cols} FROM remote_vault_blobs WHERE vault_id = ? ${kindSql}AND (${clauses}) ORDER BY blob_key ASC`,
        ).bind(...binds);
      } else {
        stmt = kind
          ? db.prepare(`SELECT ${cols} FROM remote_vault_blobs WHERE vault_id = ? AND kind = ? ORDER BY blob_key ASC`)
            .bind(vaultId, kind)
          : db.prepare(`SELECT ${cols} FROM remote_vault_blobs WHERE vault_id = ? ORDER BY blob_key ASC`)
            .bind(vaultId);
      }
      const res = await stmt.all();
      const rows = Array.isArray(res?.results) ? res.results : [];
      return rows.map((row) => (includePayload
        ? { blobKey: row.blob_key, kind: row.kind, payload: row.payload ?? null, updatedAt: Number(row.updated_at ?? 0) }
        : { blobKey: row.blob_key, kind: row.kind, updatedAt: Number(row.updated_at ?? 0) }));
    },
    async getManifestSummary({ vaultId }) {
      const row = await db.prepare(
        `SELECT
           COALESCE(MAX(updated_at), 0) AS max_updated,
           SUM(CASE WHEN kind = 'snapshot' THEN 1 ELSE 0 END) AS snapshot_count,
           SUM(CASE WHEN kind = 'event' THEN 1 ELSE 0 END) AS event_count,
           SUM(CASE WHEN kind = 'inbox' THEN 1 ELSE 0 END) AS inbox_count
         FROM remote_vault_blobs
         WHERE vault_id = ?`,
      ).bind(vaultId).first();
      return {
        updatedAt: Number(row?.max_updated ?? 0),
        hasSnapshot: Number(row?.snapshot_count ?? 0) > 0,
        eventCount: Number(row?.event_count ?? 0),
        inboxCount: Number(row?.inbox_count ?? 0),
      };
    },
    async pruneExpired({ now = Date.now() } = {}) {
      const inboxCutoff = now - PUBLIC_INBOX_TTL_MS;
      const statusCutoff = now - PUBLIC_STATUS_TTL_MS;
      const chalCutoff = now - PUBLIC_INBOX_CHALLENGE_TTL_MS;
      const regCutoff = now - PUBLIC_MAILBOX_ACTIVE_TTL_MS;
      if (r2Bucket && typeof r2Bucket.delete === 'function') {
        const expiredR2 = await db.prepare(
          `SELECT r2_key FROM remote_vault_blobs
           WHERE r2_key IS NOT NULL AND (
             (kind = 'public_inbox' AND updated_at <= ?)
             OR (kind IN ('public_status', 'public_status_meta') AND updated_at <= ?)
             OR (kind = 'public_inbox_challenge' AND updated_at <= ?)
             OR (kind = 'public_mailbox_active' AND updated_at <= ?)
           )`,
        ).bind(inboxCutoff, statusCutoff, chalCutoff, regCutoff).all().catch(() => null);
        for (const row of expiredR2?.results ?? []) {
          if (row?.r2_key) await r2Bucket.delete(row.r2_key).catch(() => null);
        }
      }
      const stmts = [
        db.prepare('DELETE FROM remote_vault_sessions WHERE expires_at <= ?').bind(now),
        db.prepare('DELETE FROM remote_vault_challenges WHERE expires_at <= ?').bind(now),
        db.prepare('DELETE FROM api_rate_limits WHERE expires_at <= ?').bind(now),
        db.prepare("DELETE FROM remote_vault_blobs WHERE kind = 'public_inbox' AND updated_at <= ?").bind(inboxCutoff),
        db.prepare("DELETE FROM remote_vault_blobs WHERE kind IN ('public_status', 'public_status_meta') AND updated_at <= ?").bind(statusCutoff),
        db.prepare("DELETE FROM remote_vault_blobs WHERE kind = 'public_inbox_challenge' AND updated_at <= ?").bind(chalCutoff),
        db.prepare("DELETE FROM remote_vault_blobs WHERE kind = 'public_mailbox_active' AND updated_at <= ?").bind(regCutoff),
      ];
      if (typeof db.batch === 'function') {
        await db.batch(stmts).catch(() => null);
      } else {
        await Promise.all(stmts.map((s) => s.run().catch(() => null)));
      }
      await db.prepare('DELETE FROM remote_vault_trusted_devices WHERE expires_at <= ?').bind(now).run().catch(() => null);
    },
    async deleteBlob({ vaultId, blobKey }) {
      await db.prepare('DELETE FROM remote_vault_blobs WHERE vault_id = ? AND blob_key = ?').bind(vaultId, blobKey).run();
    },
    async deleteVaultAccountAndAllBlobs(vaultId) {
      if (r2Bucket && typeof r2Bucket.delete === 'function') {
        const r2Rows = await db.prepare(
          'SELECT r2_key FROM remote_vault_blobs WHERE vault_id = ? AND r2_key IS NOT NULL',
        ).bind(vaultId).all();
        for (const row of r2Rows?.results ?? []) {
          if (row?.r2_key) await r2Bucket.delete(row.r2_key).catch(() => null);
        }
      }
      const mfaKey = `${LOGIN_CHALLENGE_PREFIX}${vaultId}`;
      await db.prepare('DELETE FROM remote_vault_blobs WHERE vault_id = ?').bind(vaultId).run();
      await db.prepare('DELETE FROM remote_vault_sessions WHERE vault_id = ?').bind(vaultId).run();
      await db.prepare('DELETE FROM remote_vault_trusted_devices WHERE vault_id = ?').bind(vaultId).run().catch(() => null);
      await db.prepare('DELETE FROM remote_vault_challenges WHERE vault_id = ? OR vault_id = ?').bind(vaultId, mfaKey).run();
      await db.prepare('DELETE FROM remote_vault_accounts WHERE vault_id = ?').bind(vaultId).run();
    },
  };
}

/**
 * Handle `/api/remote-vault/*` HTTP requests cleanly against Memory, FS, or D1+R2 stores.
 */
export async function handleRemoteVaultRequest(request, env = {}, { store = null, fetchImpl = fetch, waitUntil = null } = {}) {
  const url = new URL(request.url);
  const method = (request.method || 'GET').toUpperCase();
  const rawSub = url.pathname.replace(/^\/api\/remote-vault/, '') || '/';
  const sub = rawSub === '' ? '/' : rawSub;
  const publicOrigin = String(env?.PUBLIC_ORIGIN || url.origin).replace(/\/+$/, '');
  const allowedOrigin = isLoopbackHost(url.hostname) ? url.origin : publicOrigin;
  const reqOrigin = request.headers.get('origin');
  const fetchSite = request.headers.get('sec-fetch-site');

  if (method !== 'GET' && method !== 'HEAD') {
    if (reqOrigin && reqOrigin !== allowedOrigin) {
      return jsonError(403, 'origin-refused');
    }
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      return jsonError(403, 'origin-refused');
    }
  }

  const resolveSessionAuth = async () => {
    if (!store) return null;
    const token = parseSessionCookie(request, url);
    if (!token) return null;
    const sessionHash = await sha256Hex(token);
    const session = await store.getSession(sessionHash);
    if (!session || session.expiresAt <= Date.now()) {
      if (session) await store.deleteSession(sessionHash);
      return null;
    }
    if (!VAULT_ID_RE.test(session.vaultId)) return null;
    const account = await store.getAccountByVaultId(session.vaultId);
    if (!account) {
      await store.deleteSession(sessionHash);
      return null;
    }
    return { kind: 'session', account, sessionHash };
  };

  const resolveSyncTokenAuth = async () => {
    if (!store) return null;
    const rawSync = String(request.headers.get('x-ps-remote-sync') ?? '').trim();
    if (!HEX_64_RE.test(rawSync)) return null;
    const syncTokenHash = await sha256Hex(rawSync);
    const account = await store.getAccountBySyncTokenHash(syncTokenHash);
    if (!account) return null;
    return { kind: 'sync', account };
  };

  const resolvePrincipal = async () => {
    return (await resolveSyncTokenAuth()) ?? (await resolveSessionAuth());
  };

  if (sub === '/status' && method === 'GET') {
    if (!store) return apiJson(200, { ok: true, configured: false, authenticated: false, trustedDevice: false });
    const sessionAuth = await resolveSessionAuth();
    let hasTrustedDevice = false;
    const rawDevToken = parseDeviceCookie(request, url);
    if (rawDevToken) {
      const trusted = await store.getTrustedDevice(await sha256Hex(rawDevToken));
      hasTrustedDevice = Boolean(trusted && trusted.expiresAt > Date.now());
    }
    return apiJson(200, {
      ok: true,
      configured: true,
      authenticated: Boolean(sessionAuth),
      trustedDevice: hasTrustedDevice,
      socket: env?.PUBLIC_INBOX_SOCKET_ENABLED === 'true'
        && Boolean(String(env?.PUBLIC_INBOX_NOTIFY_TOKEN ?? '').trim()),
      ...(env?.SOVEREIGN_HOST === 'true' ? { sovereignHost: true } : {}),
      ...(sessionAuth ? { vaultId: sessionAuth.account.vaultId, updatedAt: sessionAuth.account.updatedAt } : {}),
    });
  }

  if (!store) {
    return jsonError(503, 'remote-vault-not-configured');
  }

  const loopback = isLoopbackHost(url.hostname);
  const pepper = resolvePepper(env, { loopback });
  const ip = clientIpFromRequest(request);
  const now = Date.now();

  if (sub === '/public-inbox' || sub.startsWith('/public-inbox/')) {
    if ((method === 'POST' || method === 'DELETE') && !loopback && reqOrigin !== allowedOrigin) {
      return jsonError(403, 'origin-refused');
    }
    if (!loopback && env?.CONSULTATION_PHARMACY_MODE !== 'isolated-fixtures'
        && describeRateLimitBackend(env) === 'memory') {
      return jsonError(503, 'rate-limit-backend-required');
    }

    const resolvePublicInboxSession = async () => {
      const rawToken = String(request.headers.get('x-ps-inbox-token') ?? '').trim();
      if (!HEX_64_RE.test(rawToken)) return null;
      const sessionHash = await sha256Hex(`pubinbox-sess|${rawToken}`);
      const session = await store.getSession(sessionHash);
      if (!session || !PUBLIC_MAILBOX_RE.test(String(session.vaultId ?? '')) || session.expiresAt <= now) {
        if (session && PUBLIC_MAILBOX_RE.test(String(session.vaultId ?? ''))) {
          await store.deleteSession(sessionHash);
        }
        return null;
      }
      return { mailboxId: session.vaultId };
    };

    if (sub === '/public-inbox/submit' && method === 'POST') {
      const ipOpts = { limit: 20, windowMs: 10 * 60_000, now };
      let body;
      try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_PUBLIC_INBOX_BODY)); } catch (err) {
        return rejectWithIpRateLimit(
          env,
          'pubinbox-submit-ip',
          ip,
          ipOpts,
          err?.message === 'body-too-large' ? 413 : 400,
          err?.message || 'body-invalid',
        );
      }
      if (!isPlainObject(body) || Object.keys(body).some((k) => k !== 'vaultId' && k !== 'pk' && k !== 'envelope' && k !== 'statusAuth')) {
        return rejectWithIpRateLimit(env, 'pubinbox-submit-ip', ip, ipOpts, 400, 'body-invalid');
      }
      const statusAuth = typeof body.statusAuth === 'string' ? body.statusAuth.trim() : '';
      if (statusAuth && !HEX_64_RE.test(statusAuth)) {
        return rejectWithIpRateLimit(env, 'pubinbox-submit-ip', ip, ipOpts, 400, 'status-auth-invalid');
      }
      const vaultId = String(body.vaultId ?? '').trim();
      let pkInfo;
      try {
        pkInfo = await parseAndValidateCompactP256(vaultId, body.pk);
      } catch (err) {
        return rejectWithIpRateLimit(env, 'pubinbox-submit-ip', ip, ipOpts, 400, err?.message || 'pk-invalid');
      }
      const rateErr = await checkRateLimitBatch(env, [
        { bucketName: 'pubinbox-submit-ip', key: ip, limit: 20, windowMs: 10 * 60_000 },
        { bucketName: 'pubinbox-submit-mailbox', key: pkInfo.mailboxId, limit: 60, windowMs: 60 * 60_000 },
      ], now);
      if (rateErr) return rateErr;

      const envelope = body.envelope;
      const envErr = validateCipherBlob(envelope, 'inbox');
      if (envErr) return jsonError(400, envErr);
      if (Object.keys(envelope).some((k) => !PUBLIC_INBOX_ENVELOPE_KEYS.has(k))
          || envelope.vaultId !== vaultId
          || typeof envelope.submissionId !== 'string'
          || !PUBLIC_CHAL_RE.test(envelope.submissionId)
          || envelope.keyId !== pkInfo.keyId
          || !isPlainObject(envelope.ephemeral)
          || Object.keys(envelope.ephemeral).some((k) => !PUBLIC_INBOX_EPH_KEYS.has(k))
          || envelope.ephemeral.kty !== 'EC'
          || envelope.ephemeral.crv !== 'P-256'
          || typeof envelope.ephemeral.x !== 'string'
          || typeof envelope.ephemeral.y !== 'string') {
        return jsonError(400, 'inbox-invalid');
      }
      try {
        await crypto.subtle.importKey(
          'jwk',
          { kty: 'EC', crv: 'P-256', x: envelope.ephemeral.x, y: envelope.ephemeral.y },
          { name: 'ECDH', namedCurve: 'P-256' },
          false,
          [],
        );
      } catch {
        return jsonError(400, 'inbox-invalid');
      }

      const regRow = await store.getBlob({ vaultId: pkInfo.mailboxId, blobKey: 'pubreg' });
      let regObj = null;
      try { regObj = regRow?.payload ? JSON.parse(regRow.payload) : null; } catch { regObj = null; }
      if (!regObj || regObj.keyId !== pkInfo.keyId || Number(regObj.expiresAt ?? 0) <= now) {
        return jsonError(404, 'mailbox-unregistered');
      }

      const existingRows = await store.listBlobs({ vaultId: pkInfo.mailboxId, kind: 'public_inbox' });
      const expiryCutoff = now - PUBLIC_INBOX_TTL_MS;
      let activeCount = 0;
      for (const row of existingRows) {
        if (Number(row.updatedAt ?? 0) < expiryCutoff) {
          await store.deleteBlob({ vaultId: pkInfo.mailboxId, blobKey: row.blobKey });
        } else {
          activeCount += 1;
        }
      }
      if (activeCount >= PUBLIC_INBOX_MAX_PENDING) {
        return jsonError(429, 'inbox-full');
      }
      const blobKey = `pubinbox:${String(now).padStart(15, '0')}_${envelope.submissionId}.inbox.enc`;
      await store.putBlob({
        vaultId: pkInfo.mailboxId,
        blobKey,
        kind: 'public_inbox',
        payloadText: JSON.stringify(envelope),
        updatedAt: now,
      });
      if (statusAuth) {
        await store.putBlob({
          vaultId: pkInfo.mailboxId,
          blobKey: `pubstatusmeta:${envelope.submissionId}`,
          kind: 'public_status_meta',
          payloadText: JSON.stringify({
            statusAuth,
            createdAt: now,
            expiresAt: now + PUBLIC_STATUS_TTL_MS,
          }),
          updatedAt: now,
        });
      }
      const prevStatusPurge = lastStatusPurgeByMailbox.get(pkInfo.mailboxId) ?? 0;
      let statusPurgePromise = Promise.resolve();
      if (now - prevStatusPurge >= STATUS_PURGE_INTERVAL_MS) {
        if (lastStatusPurgeByMailbox.size >= MAX_TRACKED_PURGE_MAILBOXES) {
          const oldest = lastStatusPurgeByMailbox.keys().next().value;
          if (oldest !== undefined) lastStatusPurgeByMailbox.delete(oldest);
        }
        lastStatusPurgeByMailbox.set(pkInfo.mailboxId, now);
        statusPurgePromise = (async () => {
          const statusRows = await store.listBlobs({
            vaultId: pkInfo.mailboxId,
            kind: 'public_status_meta',
            includePayload: false,
          });
          const statusCutoff = now - PUBLIC_STATUS_TTL_MS;
          for (const row of statusRows) {
            const id = parseBlobListKey(row.blobKey, 'pubstatusmeta:');
            if (!id) continue;
            if (Number(row.updatedAt ?? 0) <= statusCutoff) {
              await store.deleteBlob({ vaultId: pkInfo.mailboxId, blobKey: `pubstatusmeta:${id}` });
              await store.deleteBlob({ vaultId: pkInfo.mailboxId, blobKey: `pubstatus:${id}` });
            }
          }
        })().catch(() => null);
      }
      const backgroundTask = Promise.all([
        notifyPublicInbox(env, pkInfo.mailboxId, 'inbox', envelope.submissionId),
        recordUsageCount(env, USAGE_METRICS.PATIENT_SUBMISSIONS, { now }),
        recordUsageActor(env, USAGE_METRICS.PHARMACY_ACTIVE, pkInfo.mailboxId, { now }),
        statusPurgePromise,
      ]);
      if (typeof waitUntil === 'function') waitUntil(backgroundTask);
      else await backgroundTask;
      return apiJson(201, {
        ok: true,
        submissionId: envelope.submissionId,
        mailboxId: pkInfo.mailboxId,
        statusEnabled: Boolean(statusAuth),
        expiresAt: now + PUBLIC_INBOX_TTL_MS,
      });
    }

    if (sub === '/public-inbox/challenge' && method === 'POST') {
      const ipOpts = { limit: 30, windowMs: 10 * 60_000, now };
      let body;
      try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
        return rejectWithIpRateLimit(
          env,
          'pubinbox-chal-ip',
          ip,
          ipOpts,
          err?.message === 'body-too-large' ? 413 : 400,
          err?.message || 'body-invalid',
        );
      }
      const vaultId = String(body?.vaultId ?? '').trim();
      let pkInfo;
      try {
        pkInfo = await parseAndValidateCompactP256(vaultId, body?.pk);
      } catch (err) {
        return rejectWithIpRateLimit(env, 'pubinbox-chal-ip', ip, ipOpts, 400, err?.message || 'pk-invalid');
      }
      const rateErr = await checkRateLimitBatch(env, [
        { bucketName: 'pubinbox-chal-ip', key: ip, limit: 30, windowMs: 10 * 60_000 },
        { bucketName: 'pubinbox-chal-mailbox', key: pkInfo.mailboxId, limit: 30, windowMs: 10 * 60_000 },
      ], now);
      if (rateErr) return rateErr;

      const existingChals = await store.listBlobs({ vaultId: pkInfo.mailboxId, kind: 'public_inbox_challenge' });
      const chalCutoff = now - PUBLIC_INBOX_CHALLENGE_TTL_MS;
      const activeChals = [];
      for (const row of existingChals) {
        if (Number(row.updatedAt ?? 0) <= chalCutoff) {
          await store.deleteBlob({ vaultId: pkInfo.mailboxId, blobKey: row.blobKey });
        } else {
          activeChals.push(row);
        }
      }
      if (activeChals.length >= 5) {
        activeChals.sort((a, b) => Number(a.updatedAt ?? 0) - Number(b.updatedAt ?? 0));
        for (const stale of activeChals.slice(0, activeChals.length - 4)) {
          await store.deleteBlob({ vaultId: pkInfo.mailboxId, blobKey: stale.blobKey });
        }
      }

      const ephPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
      const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pkInfo.publicKey }, ephPair.privateKey, 256);
      const serverPub = await crypto.subtle.exportKey('jwk', ephPair.publicKey);
      const serverEpk = `${serverPub.x}.${serverPub.y}`;
      const challengeId = hex(randomBytes(16));
      const expectedProof = await sha256Hex(`pop|${pkInfo.mailboxId}|${challengeId}|${hex(new Uint8Array(shared))}`);
      const expiresAt = now + PUBLIC_INBOX_CHALLENGE_TTL_MS;
      await store.putBlob({
        vaultId: pkInfo.mailboxId,
        blobKey: `pubchal:${challengeId}`,
        kind: 'public_inbox_challenge',
        payloadText: JSON.stringify({ expectedProof, expiresAt }),
        updatedAt: now,
      });
      return apiJson(200, { ok: true, challengeId, serverEpk, expiresAt });
    }

    if (sub === '/public-inbox/session' && method === 'POST') {
      const ipLimit = await takeDurableRateLimit(env, 'pubinbox-sess-ip', ip, { limit: 30, windowMs: 10 * 60_000, now });
      if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
      let body;
      try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
        return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
      }
      const vaultId = String(body?.vaultId ?? '').trim();
      const challengeId = String(body?.challengeId ?? '').trim();
      const proof = String(body?.proof ?? '').trim();
      if (!VAULT_ID_RE.test(challengeId) || !HEX_64_RE.test(proof)) {
        return jsonError(400, 'proof-params-invalid');
      }
      let pkInfo;
      try {
        pkInfo = await parseAndValidateCompactP256(vaultId, body?.pk);
      } catch (err) {
        return jsonError(400, err?.message || 'pk-invalid');
      }

      const chalKey = `pubchal:${challengeId}`;
      const row = await store.getBlob({ vaultId: pkInfo.mailboxId, blobKey: chalKey });
      await store.deleteBlob({ vaultId: pkInfo.mailboxId, blobKey: chalKey });
      if (!row?.payload) return jsonError(401, 'proof-invalid');
      let stored = null;
      try { stored = JSON.parse(row.payload); } catch { stored = null; }
      if (!stored || Number(stored.expiresAt ?? 0) <= now
          || !constantTimeEqual(proof, String(stored.expectedProof ?? ''))) {
        return jsonError(401, 'proof-invalid');
      }

      const token = hex(randomBytes(32));
      const sessionHash = await sha256Hex(`pubinbox-sess|${token}`);
      const expiresAt = now + PUBLIC_INBOX_SESSION_TTL_MS;
      await store.createSession({
        sessionHash,
        vaultId: pkInfo.mailboxId,
        expiresAt,
        createdAt: now,
      });
      await store.putBlob({
        vaultId: pkInfo.mailboxId,
        blobKey: 'pubreg',
        kind: 'public_mailbox_active',
        payloadText: JSON.stringify({
          keyId: pkInfo.keyId,
          lastAuthAt: now,
          expiresAt: now + PUBLIC_MAILBOX_ACTIVE_TTL_MS,
        }),
        updatedAt: now,
      });
      await recordUsageActor(env, USAGE_METRICS.PHARMACY_ACTIVE, pkInfo.mailboxId, { now, waitUntil });
      maybeScheduleStorePrune(store, now, waitUntil);
      return apiJson(200, { ok: true, token, expiresAt });
    }

    if (sub === '/public-inbox/socket-ticket' && method === 'POST') {
      const ipLimit = await takeDurableRateLimit(env, 'pubinbox-ticket-ip', ip, { limit: 60, windowMs: 10 * 60_000, now });
      if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
      const sess = await resolvePublicInboxSession();
      if (!sess) return jsonError(401, 'unauthorized');
      const notifyToken = String(env?.PUBLIC_INBOX_NOTIFY_TOKEN ?? '').trim();
      if (env?.PUBLIC_INBOX_SOCKET_ENABLED !== 'true' || notifyToken.length < 32) {
        return jsonError(503, 'socket-unconfigured');
      }
      const exp = now + PUBLIC_INBOX_WS_TICKET_TTL_MS;
      const nonce = hex(randomBytes(8));
      const sig = await hmacSha256Hex(notifyToken, `ws-ticket|${sess.mailboxId}|${exp}|${nonce}`);
      const ticket = `${exp}.${nonce}.${sig}`;
      return apiJson(200, { ok: true, mailboxId: sess.mailboxId, ticket, expiresAt: exp });
    }

    if (sub === '/public-inbox/status' && method === 'POST') {
      const sess = await resolvePublicInboxSession();
      if (!sess) return jsonError(401, 'unauthorized');
      const limits = await takeDurableRateLimits(env, [
        { bucketName: 'pubstatus-write-ip', key: ip, limit: 240, windowMs: 10 * 60_000, now },
        { bucketName: 'pubstatus-write-mailbox', key: sess.mailboxId, limit: 600, windowMs: 60 * 60_000, now },
      ], { now });
      const blocked = Array.isArray(limits) ? limits.find((item) => !item.allowed) : null;
      if (blocked) return jsonError(429, 'rate-limited', { retryAfterSec: blocked.retryAfterSec });
      let body;
      try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
        return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
      }
      if (!isPlainObject(body) || Object.keys(body).some((k) => k !== 'submissionId' && k !== 'envelope')) {
        return jsonError(400, 'body-invalid');
      }
      const submissionId = String(body.submissionId ?? '').trim();
      if (!PUBLIC_CHAL_RE.test(submissionId)) return jsonError(400, 'submission-id-invalid');
      const statusErr = validateCipherBlob(body.envelope, 'status');
      if (statusErr) return jsonError(400, statusErr);

      const meta = await store.getBlob({ vaultId: sess.mailboxId, blobKey: `pubstatusmeta:${submissionId}` });
      if (!meta?.payload) return jsonError(404, 'status-unknown');
      let metaObj = null;
      try { metaObj = JSON.parse(meta.payload); } catch { metaObj = null; }
      if (!metaObj || Number(metaObj.expiresAt ?? 0) <= now) {
        await store.deleteBlob({ vaultId: sess.mailboxId, blobKey: `pubstatusmeta:${submissionId}` });
        await store.deleteBlob({ vaultId: sess.mailboxId, blobKey: `pubstatus:${submissionId}` });
        return jsonError(404, 'status-expired');
      }
      await store.putBlob({
        vaultId: sess.mailboxId,
        blobKey: `pubstatus:${submissionId}`,
        kind: 'public_status',
        payloadText: JSON.stringify(body.envelope),
        updatedAt: now,
      });
      return apiJson(200, { ok: true, updatedAt: now });
    }

    const pubStatusMatch = /^\/public-inbox\/status\/(pub-[a-f0-9]{32})\/([a-f0-9]{16,64})$/.exec(sub);
    if (pubStatusMatch && method === 'GET') {
      const mailboxId = pubStatusMatch[1];
      const submissionId = pubStatusMatch[2];
      const auth = String(url.searchParams.get('auth') ?? '').trim();
      let allowed = true;
      let retryAfterSec = 0;
      if (typeof env?.RL?.limit === 'function') {
        try {
          const rl = await env.RL.limit({ key: `pubstatus-read-ip:${normalizeRateKey(ip)}` });
          allowed = Boolean(rl?.success);
          retryAfterSec = allowed ? 0 : 60;
        } catch {
          const mem = takeRateLimit('pubstatus-read-ip', ip, { limit: 600, windowMs: 10 * 60_000, now });
          allowed = mem.allowed;
          retryAfterSec = mem.retryAfterSec;
        }
      } else {
        const mem = takeRateLimit('pubstatus-read-ip', ip, { limit: 600, windowMs: 10 * 60_000, now });
        allowed = mem.allowed;
        retryAfterSec = mem.retryAfterSec;
      }
      if (!allowed) return jsonError(429, 'rate-limited', { retryAfterSec });
      if (!HEX_64_RE.test(auth)) return jsonError(404, 'status-unknown');

      const meta = await store.getBlob({ vaultId: mailboxId, blobKey: `pubstatusmeta:${submissionId}` });
      if (!meta?.payload) return jsonError(404, 'status-unknown');
      let metaObj = null;
      try { metaObj = JSON.parse(meta.payload); } catch { metaObj = null; }
      if (!metaObj || Number(metaObj.expiresAt ?? 0) <= now) {
        await store.deleteBlob({ vaultId: mailboxId, blobKey: `pubstatusmeta:${submissionId}` });
        await store.deleteBlob({ vaultId: mailboxId, blobKey: `pubstatus:${submissionId}` });
        return jsonError(404, 'status-unknown');
      }
      if (!constantTimeEqual(auth, String(metaObj.statusAuth ?? ''))) {
        return jsonError(404, 'status-unknown');
      }
      const row = await store.getBlob({ vaultId: mailboxId, blobKey: `pubstatus:${submissionId}` });
      if (!row?.payload) return apiJson(200, { ok: true, pending: true, updatedAt: 0 });
      const updatedAt = Number(row.updatedAt ?? 0);
      const etag = updatedAt > 0 ? `"ps-${updatedAt}"` : '';
      if (etag) {
        const ifNoneMatch = String(request.headers.get('if-none-match') ?? '').trim();
        if (ifNoneMatch === etag || ifNoneMatch === `W/${etag}`) {
          return new Response(null, {
            status: 304,
            headers: {
              ...API_SECURITY_HEADERS,
              etag,
            },
          });
        }
      }
      let envelope = null;
      try { envelope = JSON.parse(row.payload); } catch { envelope = null; }
      if (!envelope || validateCipherBlob(envelope, 'status')) {
        return apiJson(200, { ok: true, pending: true, updatedAt: 0 });
      }
      return apiJson(200, { ok: true, envelope, updatedAt }, etag ? { etag } : {});
    }

    if (sub === '/public-inbox/messages' && method === 'GET') {
      const sess = await resolvePublicInboxSession();
      if (!sess) return jsonError(401, 'unauthorized');
      const includeEnvelopes = url.searchParams.get('include') === 'envelopes';
      const rows = await store.listBlobs({
        vaultId: sess.mailboxId,
        kind: 'public_inbox',
        includePayload: includeEnvelopes,
      });
      const expiryCutoff = now - PUBLIC_INBOX_TTL_MS;
      const files = [];
      const messages = includeEnvelopes ? [] : null;
      for (const row of rows) {
        if (Number(row.updatedAt ?? 0) < expiryCutoff) {
          await store.deleteBlob({ vaultId: sess.mailboxId, blobKey: row.blobKey });
          continue;
        }
        const name = parseBlobListKey(row.blobKey, 'pubinbox:');
        if (!name) continue;
        files.push(name);
        if (includeEnvelopes && typeof row.payload === 'string' && row.payload) {
          let envelope = null;
          try { envelope = JSON.parse(row.payload); } catch { envelope = null; }
          if (isPlainObject(envelope)) {
            messages.push({ file: name, envelope });
          }
        }
      }
      return apiJson(200, includeEnvelopes ? { ok: true, files, messages } : { ok: true, files });
    }

    const pubMsgMatch = /^\/public-inbox\/messages\/([A-Za-z0-9._-]+\.(?:enc|json))$/.exec(sub);
    if (pubMsgMatch) {
      const sess = await resolvePublicInboxSession();
      if (!sess) return jsonError(401, 'unauthorized');
      const file = decodeURIComponent(pubMsgMatch[1]);
      if (!SAFE_FILE_RE.test(file) || file.includes('..')) return jsonError(400, 'path-invalid');
      const blobKey = `pubinbox:${file}`;
      if (method === 'GET') {
        const row = await store.getBlob({ vaultId: sess.mailboxId, blobKey });
        if (!row?.payload) return jsonError(404, 'inbox-missing');
        if (Number(row.updatedAt ?? 0) < now - PUBLIC_INBOX_TTL_MS) {
          await store.deleteBlob({ vaultId: sess.mailboxId, blobKey });
          return jsonError(404, 'inbox-missing');
        }
        let envelope = null;
        try { envelope = JSON.parse(row.payload); } catch { envelope = null; }
        return apiJson(200, { ok: true, envelope });
      }
      if (method === 'DELETE') {
        await store.deleteBlob({ vaultId: sess.mailboxId, blobKey });
        return apiJson(200, { ok: true });
      }
    }

    return jsonError(404, 'not-found');
  }

  if (sub === '/enroll/start' && method === 'POST') {
    if (!pepper) return jsonError(503, 'remote-vault-pepper-missing');
    const ipLimit = await takeDurableRateLimit(env, 'remote-vault-enroll-ip', ip, { limit: 15, windowMs: 15 * 60_000, now });
    if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
    let body;
    try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
      return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
    }
    const email = normalizeEmail(body?.email);
    const vaultId = String(body?.vaultId ?? '').trim();
    if (!email) return jsonError(400, 'email-invalid');
    if (!VAULT_ID_RE.test(vaultId)) return jsonError(400, 'vault-id-invalid');

    const existingByVault = await store.getAccountByVaultId(vaultId);
    if (existingByVault) {
      const principal = await resolvePrincipal();
      if (!principal?.account || principal.account.vaultId !== vaultId) {
        return jsonError(401, 'reenroll-auth-required');
      }
    }

    const emailHash = await hashEmail(pepper, email);
    const emailLimit = await takeDurableRateLimit(env, 'remote-vault-enroll-email', emailHash, { limit: 5, windowMs: 15 * 60_000, now });
    if (!emailLimit.allowed) return jsonError(429, 'wait-before-resend', { retryAfterSec: emailLimit.retryAfterSec });

    const existing = await store.getAccountByEmailHash(emailHash);
    if (existing && existing.vaultId !== vaultId) {
      await sha256Hex(`${pepper}|dummy|${vaultId}|${emailHash}`);
      return apiJson(200, { ok: true, challengeId: hex(randomBytes(16)), simulated: false });
    }

    const code = generateSixDigitCode();
    const challengeId = hex(randomBytes(16));
    const codeHash = await sha256Hex(`${pepper}|code|${vaultId}|${emailHash}|${code}`);
    await store.saveChallenge({
      challengeId,
      vaultId,
      emailHash,
      codeHash,
      attempts: 0,
      expiresAt: now + CHALLENGE_TTL_MS,
      createdAt: now,
    });

    const mailRes = await sendRemoteAccessCodeEmail(env, {
      to: email,
      code,
      pharmacyName: String(body?.pharmacyName ?? ''),
      locale: body?.locale === 'en' ? 'en' : 'fr',
    }, fetchImpl);
    const devFlagEnabled = String(env?.REMOTE_VAULT_ALLOW_DEV_CODE || '').trim().toLowerCase() === 'true';
    const devAllowed = isDevOtpCodeAllowed(env, request);
    if (devFlagEnabled && !devAllowed) {
      console.error('[remote-vault] REMOTE_VAULT_ALLOW_DEV_CODE ignored: forbidden outside local dev host');
    }
    if (!mailRes.ok && mailRes.code === 'email-unavailable' && devAllowed) {
      return apiJson(200, { ok: true, challengeId, devCode: code, simulated: true });
    }
    if (!mailRes.ok) {
      return jsonError(mailRes.code === 'email-unavailable' ? 503 : 502, mailRes.code || 'email-failed');
    }
    return apiJson(200, { ok: true, challengeId, simulated: false });
  }

  if (sub === '/enroll/complete' && method === 'POST') {
    if (!pepper) return jsonError(503, 'remote-vault-pepper-missing');
    const ipLimit = await takeDurableRateLimit(env, 'remote-vault-enroll-complete', ip, { limit: 20, windowMs: 15 * 60_000, now });
    if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
    let body;
    try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
      return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
    }
    const email = normalizeEmail(body?.email);
    const code = String(body?.code ?? '').trim();
    const vaultId = String(body?.vaultId ?? '').trim();
    const authSalt = String(body?.authSalt ?? '').trim();
    const clientAuthKey = String(body?.clientAuthKey ?? '').trim();
    if (!email) return jsonError(400, 'email-invalid');
    if (!CODE_RE.test(code)) return jsonError(400, 'code-invalid');
    if (!VAULT_ID_RE.test(vaultId)) return jsonError(400, 'vault-id-invalid');

    const existingByVault = await store.getAccountByVaultId(vaultId);
    if (existingByVault) {
      const principal = await resolvePrincipal();
      if (!principal?.account || principal.account.vaultId !== vaultId) {
        return jsonError(401, 'reenroll-auth-required');
      }
    }

    if (!validateClientAuthInputs({ authSalt, clientAuthKey })) return jsonError(400, 'auth-params-invalid');

    const metaErr = validateRemoteMeta(body?.meta, vaultId);
    if (metaErr) return jsonError(400, metaErr);

    const emailHash = await hashEmail(pepper, email);
    const existing = await store.getAccountByEmailHash(emailHash);
    if (existing && existing.vaultId !== vaultId) return jsonError(400, 'code-invalid');

    const challenge = await store.getLatestChallenge(vaultId, emailHash);
    if (!challenge || challenge.expiresAt <= now) return jsonError(400, 'code-expired');
    if (challenge.attempts >= CHALLENGE_MAX_ATTEMPTS) return jsonError(429, 'code-locked');

    const presentedHash = await sha256Hex(`${pepper}|code|${vaultId}|${emailHash}|${code}`);
    if (!constantTimeEqual(presentedHash, challenge.codeHash)) {
      await store.incrementChallengeAttempts(challenge.challengeId);
      return jsonError(400, 'code-invalid');
    }
    await store.deleteChallengesForVault(vaultId);

    const serverSalt = toBase64Url(randomBytes(16));
    const authVerifierHash = await hashServerVerifier(clientAuthKey, serverSalt);
    const syncToken = hex(randomBytes(32));
    const syncTokenHash = await sha256Hex(syncToken);

    await store.saveAccount({
      vaultId,
      emailHash,
      authSalt,
      serverSalt,
      authVerifierHash,
      syncTokenHash,
      failedAttempts: 0,
      lockedUntil: 0,
      updatedAt: now,
      createdAt: existingByVault?.createdAt ?? existing?.createdAt ?? now,
    });
    await store.putBlob({
      vaultId,
      blobKey: 'meta',
      kind: 'meta',
      payloadText: JSON.stringify(body.meta),
      updatedAt: now,
    });

    const sessionToken = hex(randomBytes(32));
    const sessionHash = await sha256Hex(sessionToken);
    await store.createSession({ sessionHash, vaultId, expiresAt: now + SESSION_TTL_MS, createdAt: now });
    await recordUsageActor(env, USAGE_METRICS.PHARMACY_ACTIVE, vaultId, { now, waitUntil });
    await recordUsageCount(env, USAGE_METRICS.REMOTE_ENROLLMENTS, { now, waitUntil });
    if (emailConfigured(env)) {
      const notice = sendRemoteSecurityNoticeEmail(env, {
        to: email,
        event: 'enrolled',
        locale: body?.locale === 'en' ? 'en' : 'fr',
      }, fetchImpl).catch(() => null);
      if (typeof waitUntil === 'function') waitUntil(notice);
      else await notice;
    }

    return apiJson(200, { ok: true, vaultId, syncToken }, {
      'set-cookie': formatSessionCookie(url, sessionToken, Math.floor(SESSION_TTL_MS / 1000)),
    });
  }

  if (sub === '/auth-params' && method === 'POST') {
    if (!pepper) return jsonError(503, 'remote-vault-pepper-missing');
    const ipLimit = await takeDurableRateLimit(env, 'remote-vault-auth-params', ip, { limit: 60, windowMs: 60_000, now });
    if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
    let body;
    try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
      return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
    }
    const email = normalizeEmail(body?.email);
    if (!email) return jsonError(400, 'email-invalid');
    const emailHash = await hashEmail(pepper, email);
    const account = await store.getAccountByEmailHash(emailHash);
    const authSalt = account?.authSalt ?? (await deterministicFakeSalt(pepper, emailHash));
    return apiJson(200, { ok: true, authSalt });
  }

  if (sub === '/login' && method === 'POST') {
    if (!pepper) return jsonError(503, 'remote-vault-pepper-missing');
    const ipLimit = await takeDurableRateLimit(env, 'remote-vault-login', ip, { limit: 30, windowMs: 15 * 60_000, now });
    if (!ipLimit.allowed) return jsonError(429, 'signin-locked', { retryAfterSec: ipLimit.retryAfterSec });
    let body;
    try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
      return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
    }
    const email = normalizeEmail(body?.email);
    const clientAuthKey = String(body?.clientAuthKey ?? '').trim();
    if (!email || !clientAuthKey) return jsonError(401, 'credentials-invalid');

    const emailHash = await hashEmail(pepper, email);
    const failKey = await sha256Hex(`${pepper}|login-fail|${emailHash}|${normalizeRateKey(ip)}`);
    const failGate = await takeDurableRateLimit(env, 'remote-vault-login-fail', failKey, {
      limit: LOGIN_MAX_FAILURES - 1,
      windowMs: LOGIN_LOCKOUT_MS,
      now,
    });
    if (!failGate.allowed) return jsonError(429, 'signin-locked', { retryAfterSec: failGate.retryAfterSec });

    const account = await store.getAccountByEmailHash(emailHash);
    if (!account) {
      const dummySalt = await deterministicFakeSalt(pepper, 'srv|' + emailHash);
      await hashServerVerifier(clientAuthKey, dummySalt);
      return jsonError(401, 'credentials-invalid');
    }

    let computedHash = '';
    try {
      computedHash = await hashServerVerifier(clientAuthKey, account.serverSalt);
    } catch {
      return jsonError(401, 'credentials-invalid');
    }

    if (!constantTimeEqual(computedHash, account.authVerifierHash)) {
      return jsonError(401, 'credentials-invalid');
    }

    await releaseDurableRateLimit(env, 'remote-vault-login-fail', failKey, { windowMs: LOGIN_LOCKOUT_MS, now });
    await store.updateAccount(account.vaultId, { failedAttempts: 0, lockedUntil: 0, updatedAt: now });

    // Recognized trusted browser skips email OTP until revoked or expired (30d).
    const rawDeviceToken = parseDeviceCookie(request, url);
    if (rawDeviceToken) {
      const deviceHash = await sha256Hex(rawDeviceToken);
      const trusted = await store.getTrustedDevice(deviceHash);
      if (trusted && trusted.vaultId === account.vaultId && trusted.expiresAt > now) {
        await store.touchTrustedDevice(deviceHash, now);
        const sessionToken = hex(randomBytes(32));
        const sessionHash = await sha256Hex(sessionToken);
        await store.createSession({ sessionHash, vaultId: account.vaultId, expiresAt: now + SESSION_TTL_MS, createdAt: now });
        const metaBlob = await store.getBlob({ vaultId: account.vaultId, blobKey: 'meta' });
        let meta = null;
        try { meta = metaBlob?.payload ? JSON.parse(metaBlob.payload) : null; } catch { meta = null; }
        await recordUsageActor(env, USAGE_METRICS.PHARMACY_ACTIVE, account.vaultId, { now, waitUntil });
        await recordUsageCount(env, USAGE_METRICS.REMOTE_LOGINS, { now, waitUntil });
        maybeScheduleStorePrune(store, now, waitUntil);

        return apiJson(200, { ok: true, mfaRequired: false, trustedDevice: true, vaultId: account.vaultId, meta }, {
          'set-cookie': formatSessionCookie(url, sessionToken, Math.floor(SESSION_TTL_MS / 1000)),
        });
      }
    }

    // New/untrusted browser requires 6-digit email OTP verification before session issuance.
    const otpLimit = await takeDurableRateLimit(env, 'remote-vault-login-otp-email', emailHash, {
      limit: 5,
      windowMs: 15 * 60_000,
      now,
    });
    if (!otpLimit.allowed) {
      return jsonError(429, 'wait-before-resend', { retryAfterSec: otpLimit.retryAfterSec });
    }

    const code = generateSixDigitCode();
    const challengeId = hex(randomBytes(16));
    const mfaVaultKey = `${LOGIN_CHALLENGE_PREFIX}${account.vaultId}`;
    const codeHash = await sha256Hex(`${pepper}|login-mfa|${challengeId}|${account.vaultId}|${emailHash}|${code}`);
    await store.saveChallenge({
      challengeId,
      vaultId: mfaVaultKey,
      emailHash,
      codeHash,
      attempts: 0,
      expiresAt: now + CHALLENGE_TTL_MS,
      createdAt: now,
    });

    const mailRes = await sendRemoteLoginCodeEmail(env, {
      to: email,
      code,
      locale: body?.locale === 'en' ? 'en' : 'fr',
    }, fetchImpl);
    const devFlagEnabled = String(env?.REMOTE_VAULT_ALLOW_DEV_CODE || '').trim().toLowerCase() === 'true';
    const devAllowed = isDevOtpCodeAllowed(env, request);
    if (devFlagEnabled && !devAllowed) {
      console.error('[remote-vault] REMOTE_VAULT_ALLOW_DEV_CODE ignored: forbidden outside local dev host');
    }
    if (!mailRes.ok && mailRes.code === 'email-unavailable' && devAllowed) {
      return apiJson(200, {
        ok: true,
        mfaRequired: true,
        challengeId,
        expiresInSec: Math.floor(CHALLENGE_TTL_MS / 1000),
        devCode: code,
        simulated: true,
      });
    }
    if (!mailRes.ok) {
      return jsonError(mailRes.code === 'email-unavailable' ? 503 : 502, mailRes.code || 'email-failed');
    }
    return apiJson(200, {
      ok: true,
      mfaRequired: true,
      challengeId,
      expiresInSec: Math.floor(CHALLENGE_TTL_MS / 1000),
      simulated: false,
    });
  }

  if (sub === '/login/verify' && method === 'POST') {
    if (!pepper) return jsonError(503, 'remote-vault-pepper-missing');
    const ipLimit = await takeDurableRateLimit(env, 'remote-vault-login-verify', ip, { limit: 30, windowMs: 15 * 60_000, now });
    if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
    let body;
    try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
      return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
    }
    const email = normalizeEmail(body?.email);
    const challengeId = String(body?.challengeId ?? '').trim();
    const code = String(body?.code ?? '').trim();
    const trustDevice = body?.trustDevice === true;
    if (!email) return jsonError(400, 'email-invalid');
    if (!CHALLENGE_ID_RE.test(challengeId) || !CODE_RE.test(code)) return jsonError(400, 'code-invalid');

    const emailHash = await hashEmail(pepper, email);
    const account = await store.getAccountByEmailHash(emailHash);
    if (!account) {
      await sha256Hex(`${pepper}|login-mfa-dummy|${challengeId}|${emailHash}|${code}`);
      return jsonError(400, 'code-invalid');
    }

    const mfaVaultKey = `${LOGIN_CHALLENGE_PREFIX}${account.vaultId}`;
    const challenge = await store.getLatestChallenge(mfaVaultKey, emailHash);
    if (!challenge || challenge.challengeId !== challengeId || challenge.expiresAt <= now) {
      return jsonError(400, 'code-expired');
    }
    if (challenge.attempts >= CHALLENGE_MAX_ATTEMPTS) {
      return jsonError(429, 'code-locked');
    }

    const presentedHash = await sha256Hex(`${pepper}|login-mfa|${challengeId}|${account.vaultId}|${emailHash}|${code}`);
    if (!constantTimeEqual(presentedHash, challenge.codeHash)) {
      await store.incrementChallengeAttempts(challenge.challengeId);
      return jsonError(400, 'code-invalid');
    }
    await store.deleteChallengesForVault(mfaVaultKey);

    const failKey = await sha256Hex(`${pepper}|login-fail|${emailHash}|${normalizeRateKey(ip)}`);
    await releaseDurableRateLimit(env, 'remote-vault-login-fail', failKey, { windowMs: LOGIN_LOCKOUT_MS, now }).catch(() => null);

    const sessionToken = hex(randomBytes(32));
    const sessionHash = await sha256Hex(sessionToken);
    await store.createSession({ sessionHash, vaultId: account.vaultId, expiresAt: now + SESSION_TTL_MS, createdAt: now });

    const cookies = [formatSessionCookie(url, sessionToken, Math.floor(SESSION_TTL_MS / 1000))];
    if (trustDevice) {
      const deviceToken = hex(randomBytes(32));
      const deviceHash = await sha256Hex(deviceToken);
      await store.createTrustedDevice({
        deviceHash,
        vaultId: account.vaultId,
        expiresAt: now + TRUSTED_DEVICE_TTL_MS,
        lastUsedAt: now,
        createdAt: now,
      });
      cookies.push(formatDeviceCookie(url, deviceToken, Math.floor(TRUSTED_DEVICE_TTL_MS / 1000)));
    }

    const metaBlob = await store.getBlob({ vaultId: account.vaultId, blobKey: 'meta' });
    let meta = null;
    try { meta = metaBlob?.payload ? JSON.parse(metaBlob.payload) : null; } catch { meta = null; }
    await recordUsageActor(env, USAGE_METRICS.PHARMACY_ACTIVE, account.vaultId, { now, waitUntil });
    await recordUsageCount(env, USAGE_METRICS.REMOTE_LOGINS, { now, waitUntil });
    maybeScheduleStorePrune(store, now, waitUntil);

    return apiJsonWithCookies(200, {
      ok: true,
      vaultId: account.vaultId,
      meta,
      trustedDevice: trustDevice,
    }, cookies);
  }

  if (sub === '/logout' && method === 'POST') {
    const token = parseSessionCookie(request, url);
    if (token) await store.deleteSession(await sha256Hex(token));
    const parsed = await readBoundedJsonWithSize(request, MAX_SMALL_BODY, { optional: true }).catch(() => ({ data: {} }));
    const forgetDevice = parsed?.data?.forgetDevice === true;
    const cookies = [formatSessionCookie(url, '', 0)];
    if (forgetDevice) {
      const devToken = parseDeviceCookie(request, url);
      if (devToken) await store.deleteTrustedDevice(await sha256Hex(devToken));
      cookies.push(formatDeviceCookie(url, '', 0));
    }
    return apiJsonWithCookies(200, { ok: true }, cookies);
  }

  const principal = await resolvePrincipal();
  if (!principal) {
    return jsonError(401, 'unauthorized');
  }
  const { account } = principal;
  const vaultId = account.vaultId;

  if (sub === '/sessions' && method === 'GET') {
    const [activeSessions, trustedDevices] = await Promise.all([
      store.countActiveSessionsForVault(vaultId, { now }),
      store.countTrustedDevicesForVault(vaultId, { now }),
    ]);
    return apiJson(200, {
      ok: true,
      activeSessions,
      trustedDevices,
      currentKind: principal.kind,
    });
  }

  if (sub === '/sessions/revoke-all' && method === 'POST') {
    const ipLimit = await takeDurableRateLimit(env, 'remote-vault-revoke-all', ip, { limit: 15, windowMs: 15 * 60_000, now });
    if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
    const parsed = await readBoundedJsonWithSize(request, MAX_SMALL_BODY, { optional: true }).catch(() => ({ data: {} }));
    const body = parsed?.data ?? {};
    const includeCurrent = body?.includeCurrent === true;
    const exceptSessionHash = (!includeCurrent && principal.kind === 'session') ? principal.sessionHash : null;
    await store.deleteSessionsForVault(vaultId, { exceptSessionHash });
    await store.deleteTrustedDevicesForVault(vaultId);
    await maybeSendVerifiedSecurityNotice(env, account, pepper, body, 'sessions_revoked', fetchImpl, waitUntil);
    const activeSessions = await store.countActiveSessionsForVault(vaultId, { now });
    const cookies = (includeCurrent || principal.kind === 'sync')
      ? [formatSessionCookie(url, '', 0), formatDeviceCookie(url, '', 0)]
      : [formatDeviceCookie(url, '', 0)];
    return apiJsonWithCookies(200, {
      ok: true,
      revokedAll: true,
      activeSessions,
      trustedDevices: 0,
    }, cookies);
  }

  if (sub === '/password' && method === 'POST') {
    const ipLimit = await takeDurableRateLimit(env, 'remote-vault-password', ip, { limit: 15, windowMs: 15 * 60_000, now });
    if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
    let body;
    try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
      return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
    }
    const currentClientAuthKey = String(body?.currentClientAuthKey ?? '').trim();
    const newAuthSalt = String(body?.newAuthSalt ?? '').trim();
    const newClientAuthKey = String(body?.newClientAuthKey ?? '').trim();
    if (!currentClientAuthKey || !validateClientAuthInputs({ authSalt: newAuthSalt, clientAuthKey: newClientAuthKey })) {
      return jsonError(400, 'auth-params-invalid');
    }
    const metaErr = validateRemoteMeta(body?.meta, vaultId);
    if (metaErr) return jsonError(400, metaErr);

    const currentComputed = await hashServerVerifier(currentClientAuthKey, account.serverSalt).catch(() => '');
    if (!constantTimeEqual(currentComputed, account.authVerifierHash)) {
      return jsonError(401, 'credentials-invalid');
    }

    const newServerSalt = toBase64Url(randomBytes(16));
    const newAuthVerifierHash = await hashServerVerifier(newClientAuthKey, newServerSalt);
    await store.updateAccount(vaultId, {
      authSalt: newAuthSalt,
      serverSalt: newServerSalt,
      authVerifierHash: newAuthVerifierHash,
      updatedAt: now,
    });
    await store.putBlob({ vaultId, blobKey: 'meta', kind: 'meta', payloadText: JSON.stringify(body.meta), updatedAt: now });
    const exceptSessionHash = principal.kind === 'session' ? principal.sessionHash : null;
    await store.deleteSessionsForVault(vaultId, { exceptSessionHash });
    await store.deleteTrustedDevicesForVault(vaultId);
    await maybeSendVerifiedSecurityNotice(env, account, pepper, body, 'password_changed', fetchImpl, waitUntil);
    return apiJsonWithCookies(200, { ok: true, vaultId, revokedOtherSessions: true }, [formatDeviceCookie(url, '', 0)]);
  }

  if (sub === '/rotate-sync-token' && method === 'POST') {
    const ipLimit = await takeDurableRateLimit(env, 'remote-vault-rotate-sync', ip, { limit: 15, windowMs: 15 * 60_000, now });
    if (!ipLimit.allowed) return jsonError(429, 'rate-limited', { retryAfterSec: ipLimit.retryAfterSec });
    let body;
    try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
      return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
    }
    const currentClientAuthKey = String(body?.currentClientAuthKey ?? '').trim();
    if (!currentClientAuthKey) return jsonError(400, 'auth-params-invalid');
    const currentComputed = await hashServerVerifier(currentClientAuthKey, account.serverSalt).catch(() => '');
    if (!constantTimeEqual(currentComputed, account.authVerifierHash)) {
      return jsonError(401, 'credentials-invalid');
    }
    const syncToken = hex(randomBytes(32));
    const syncTokenHash = await sha256Hex(syncToken);
    await store.updateAccount(vaultId, { syncTokenHash, updatedAt: now });
    const exceptSessionHash = principal.kind === 'session' ? principal.sessionHash : null;
    await store.deleteSessionsForVault(vaultId, { exceptSessionHash });
    await store.deleteTrustedDevicesForVault(vaultId);
    return apiJsonWithCookies(200, { ok: true, syncToken, revokedOtherSessions: true }, [formatDeviceCookie(url, '', 0)]);
  }

  if (sub === '/account' && method === 'DELETE') {
    const parsed = await readBoundedJsonWithSize(request, MAX_SMALL_BODY, { optional: true }).catch(() => ({ data: {} }));
    await maybeSendVerifiedSecurityNotice(env, account, pepper, parsed?.data ?? {}, 'disabled', fetchImpl, waitUntil);
    await store.deleteVaultAccountAndAllBlobs(vaultId);
    return apiJsonWithCookies(200, { ok: true }, [
      formatSessionCookie(url, '', 0),
      formatDeviceCookie(url, '', 0),
    ]);
  }

  if (sub === '/meta') {
    if (method === 'GET') {
      const row = await store.getBlob({ vaultId, blobKey: 'meta' });
      if (!row?.payload) return jsonError(404, 'meta-missing');
      let meta = null;
      try { meta = JSON.parse(row.payload); } catch { meta = null; }
      return apiJson(200, { ok: true, meta });
    }
    if (method === 'PUT') {
      let body;
      try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
        return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
      }
      const meta = isPlainObject(body?.meta) ? body.meta : body;
      const metaErr = validateRemoteMeta(meta, vaultId);
      if (metaErr) return jsonError(400, metaErr);
      await store.putBlob({ vaultId, blobKey: 'meta', kind: 'meta', payloadText: JSON.stringify(meta), updatedAt: now });
      await store.updateAccount(vaultId, { updatedAt: now });
      return apiJson(200, { ok: true });
    }
  }

  if (sub === '/manifest' && method === 'GET') {
    if (typeof store.getManifestSummary === 'function') {
      const summary = await store.getManifestSummary({ vaultId });
      return apiJson(200, {
        ok: true,
        updatedAt: Math.max(account.updatedAt ?? 0, Number(summary?.updatedAt ?? 0)),
        hasSnapshot: Boolean(summary?.hasSnapshot),
        eventCount: Number(summary?.eventCount ?? 0),
        inboxCount: Number(summary?.inboxCount ?? 0),
      });
    }
    const all = await store.listBlobs({ vaultId });
    let updatedAt = account.updatedAt ?? 0;
    let hasSnapshot = false;
    let eventCount = 0;
    let inboxCount = 0;
    for (const row of all) {
      if (row.updatedAt > updatedAt) updatedAt = row.updatedAt;
      if (row.kind === 'snapshot') hasSnapshot = true;
      else if (row.kind === 'event') eventCount += 1;
      else if (row.kind === 'inbox') inboxCount += 1;
    }
    return apiJson(200, { ok: true, updatedAt, hasSnapshot, eventCount, inboxCount });
  }

  if (sub === '/events' && method === 'GET') {
    const monthsParam = url.searchParams.get('months');
    const filterMonths = monthsParam
      ? new Set(monthsParam.split(',').map((m) => m.trim()).filter((m) => MONTH_DIR_RE.test(m)))
      : null;
    const keyPrefixes = filterMonths && filterMonths.size > 0
      ? [...filterMonths].slice(0, 12).map((m) => `event:${m}/`)
      : null;
    const rows = await store.listBlobs({
      vaultId,
      kind: 'event',
      ...(keyPrefixes ? { keyPrefixes } : {}),
    });
    const files = [];
    for (const row of rows) {
      const rel = parseBlobListKey(row.blobKey, 'event:');
      if (!rel) continue;
      const [month] = rel.split('/');
      if (!filterMonths || filterMonths.has(month)) files.push(rel);
    }
    return apiJson(200, { ok: true, files });
  }

  const eventMatch = /^\/events\/(\d{4}-\d{2})\/([A-Za-z0-9._-]+\.(?:enc|json))$/.exec(sub);
  if (eventMatch) {
    const [, month, file] = eventMatch;
    if (!MONTH_DIR_RE.test(month) || !SAFE_FILE_RE.test(file) || file.includes('..')) {
      return jsonError(400, 'path-invalid');
    }
    const blobKey = `event:${month}/${file}`;
    if (method === 'GET') {
      const row = await store.getBlob({ vaultId, blobKey });
      if (!row?.payload) return jsonError(404, 'event-missing');
      let sealed = null;
      try { sealed = JSON.parse(row.payload); } catch { sealed = null; }
      return apiJson(200, { ok: true, sealed });
    }
    if (method === 'PUT') {
      const existing = await store.getBlob({ vaultId, blobKey });
      if (existing) return apiJson(200, { ok: true });
      let body;
      try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
        return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
      }
      const err = validateCipherBlob(body, 'event');
      if (err) return jsonError(400, err);
      await store.putBlob({ vaultId, blobKey, kind: 'event', payloadText: JSON.stringify(body), updatedAt: now });
      await store.updateAccount(vaultId, { updatedAt: now });
      return apiJson(201, { ok: true });
    }
  }

  if (sub === '/snapshot') {
    if (method === 'GET') {
      const row = await store.getBlob({ vaultId, blobKey: 'snapshot' });
      if (!row?.payload) return jsonError(404, 'snapshot-missing');
      let snapshot = null;
      try { snapshot = JSON.parse(row.payload); } catch { snapshot = null; }
      return apiJson(200, { ok: true, snapshot });
    }
    if (method === 'PUT') {
      let body;
      try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SNAPSHOT_BODY)); } catch (err) {
        return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
      }
      const err = validateCipherBlob(body, 'snapshot');
      if (err) return jsonError(400, err);
      await store.putBlob({ vaultId, blobKey: 'snapshot', kind: 'snapshot', payloadText: JSON.stringify(body), updatedAt: now });
      await store.updateAccount(vaultId, { updatedAt: now });
      return apiJson(200, { ok: true });
    }
  }

  if (sub === '/inbox' && method === 'GET') {
    const rows = await store.listBlobs({ vaultId, kind: 'inbox' });
    const files = rows.map((row) => parseBlobListKey(row.blobKey, 'inbox:')).filter(Boolean);
    return apiJson(200, { ok: true, files });
  }

  const inboxMatch = /^\/inbox\/([A-Za-z0-9._-]+\.(?:enc|json))$/.exec(sub);
  if (inboxMatch) {
    const file = decodeURIComponent(inboxMatch[1]);
    if (!SAFE_FILE_RE.test(file) || file.includes('..')) return jsonError(400, 'path-invalid');
    const blobKey = `inbox:${file}`;
    if (method === 'GET') {
      const row = await store.getBlob({ vaultId, blobKey });
      if (!row?.payload) return jsonError(404, 'inbox-missing');
      let envelope = null;
      try { envelope = JSON.parse(row.payload); } catch { envelope = null; }
      return apiJson(200, { ok: true, envelope });
    }
    if (method === 'PUT') {
      let body;
      try { ({ data: body } = await readBoundedJsonWithSize(request, MAX_SMALL_BODY)); } catch (err) {
        return jsonError(err?.message === 'body-too-large' ? 413 : 400, err?.message || 'body-invalid');
      }
      const err = validateCipherBlob(body, 'inbox');
      if (err) return jsonError(400, err);
      await store.putBlob({ vaultId, blobKey, kind: 'inbox', payloadText: JSON.stringify(body), updatedAt: now });
      await store.updateAccount(vaultId, { updatedAt: now });
      return apiJson(201, { ok: true });
    }
    if (method === 'DELETE') {
      await store.deleteBlob({ vaultId, blobKey });
      return apiJson(200, { ok: true });
    }
  }

  return jsonError(404, 'not-found');
}
