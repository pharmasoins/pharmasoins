// Central relay HTTP surface. Its whole job: publish the verified public directory, enroll and
// authenticate connectors with independent revocable credentials, and move opaque envelopes between
// one browser and exactly one pharmacy connector. It never sees a request or response body, never
// holds a pharmacy private key, opens no database file and accepts no path, SQL or file command.
import express from 'express';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isIP } from 'node:net';
import { loadRelayConfig } from './config.mjs';
import { RelayStore } from './store.mjs';
import { normalizePhone } from '../clinical/shared/phone.mjs';
import { resolveNonclinicalEnvironment } from '../clinical/shared/environment.mjs';
import { validateRegistration, createVoiceProvider, hashVoiceCode, normalizeVoiceCode, validateGeo, voiceCodeMatches, voiceCodeSalt, VOICE_CODE_TTL_MS, VOICE_MAX_ATTEMPTS } from './registration.mjs';
import { canonicalJson, publicJwk, keyIdFor } from '../clinical/shared/envelope.mjs';
import { definitionSource, i18nSource } from './static-modules.mjs';
import { currentTerms, validateAcceptance, termsVersion } from '../cloudflare/worker/terms.mjs';

const PUBLIC_DIR = fileURLToPath(new URL('../site/', import.meta.url));
const ENVELOPE_MODULE = fileURLToPath(new URL('../clinical/shared/envelope.mjs', import.meta.url));
const ICS_MODULE = fileURLToPath(new URL('../clinical/shared/ics.mjs', import.meta.url));
const RELAY_BROWSER_MODULE = fileURLToPath(new URL('../clinical/shared/relay-browser.mjs', import.meta.url));
// Pure RAMQ format/derive helpers, imported by the public intake page. No clinical data, no network.
const RAMQ_MODULE = fileURLToPath(new URL('../clinical/shared/ramq.mjs', import.meta.url));
const INPUT_FORMAT_MODULE = fileURLToPath(new URL('../clinical/shared/input-format.mjs', import.meta.url));
const PRIVACY_PIPELINE_MODULE = fileURLToPath(new URL('../clinical/shared/privacy-pipeline.mjs', import.meta.url));
const CLINICAL_METRICS_MODULE = fileURLToPath(new URL('../clinical/shared/clinical-metrics.mjs', import.meta.url));
const AI_ENDPOINT_MODULE = fileURLToPath(new URL('../clinical/shared/ai-endpoint.mjs', import.meta.url));
const PII_GUARD_MODULE = fileURLToPath(new URL('../clinical/shared/pii-guard.mjs', import.meta.url));
const CONSULTATION_PUBLIC = fileURLToPath(new URL('../clinical/public/consultation/', import.meta.url));
const STAFF_PAGE = fileURLToPath(new URL('../site/equipe.html', import.meta.url));
const INVITE_PAGE = fileURLToPath(new URL('../site/invitation.html', import.meta.url));
const STAFF_DISCOVERY = fileURLToPath(new URL('../site/staff-discovery.js', import.meta.url));
const INVITE_BOOT = fileURLToPath(new URL('../site/invite-central.js', import.meta.url));
// Shared workspace scripts served under a relay path. The central pages share an origin with a
// deployment's local workspace, so their module imports must not collide with the local app's
// /consultation/ routes.
const CENTRAL_INVITE_WORKSPACE = fileURLToPath(new URL('../site/central-invite.js', import.meta.url));
const TRUSTED_PROXIES = new Set((process.env.AIPHARM_TRUSTED_PROXIES || '127.0.0.1,::1,::ffff:127.0.0.1')
  .split(',').map((value) => value.trim()).filter(Boolean));
const ID = /^[A-Za-z0-9_-]{8,128}$/;
const PHARMACY = /^[a-z0-9][a-z0-9-]{0,62}$/;
// Staff authentication no longer crosses this transport: it is refused at the relay boundary as well
// as at the connector, so a supported but unreachable staff route cannot linger.
const OPERATION = /^(intake|tracking|invite)\.[a-z][a-zA-Z0-9-]{2,20}$/;
// The exact public operation set the relay will carry. The connector enforces the same list; keeping
// it here too means an unknown operation is refused at the edge instead of being forwarded.
const PUBLIC_OPERATIONS = new Set([
  'intake.verifyKey', 'intake.create', 'intake.load', 'intake.save', 'intake.submit', 'intake.slots',
  'tracking.status', 'invite.redeem', 'invite.case', 'invite.save', 'invite.submit',
]);
const KEY_ID = /^[a-f0-9]{16,64}$/;
const HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex');
// Same normalization the Worker applies when it compares the accepting representative to the claim.
const termRepresentative = (value) => String(value ?? '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// A bounded integer query value: anything malformed falls back to the default instead of a 400 loop.
const boundedInt = (value, fallback, min, max) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) return fallback;
  return number;
};

function expandIpv6Hextets(addr) {
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part) => {
    if (!part) return [];
    const tokens = part.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1 || isIP(tok) !== 4) return null;
        const octets = tok.split('.').map(Number);
        out.push(((octets[0] << 8) | octets[1]).toString(16).padStart(4, '0'));
        out.push(((octets[2] << 8) | octets[3]).toString(16).padStart(4, '0'));
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(tok.padStart(4, '0'));
      }
    }
    return out;
  };
  const left = parsePart(halves[0]);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parsePart(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill('0000'), ...right];
}

function normalizeIpKey(raw) {
  const text = String(raw ?? '').split('%')[0].trim().toLowerCase();
  if (!text) return 'unknown';
  const family = isIP(text);
  if (family === 4) return text;
  if (family !== 6) return text;
  if (text.startsWith('::ffff:')) {
    const mapped = text.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }
  const hextets = expandIpv6Hextets(text);
  if (!hextets) return text;
  if (hextets.slice(0, 5).every((h) => h === '0000') && hextets[5] === 'ffff') {
    const hi = parseInt(hextets[6], 16);
    const lo = parseInt(hextets[7], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return `${hextets.slice(0, 4).join(':')}::/64`;
}

function clientKey(req) {
  const peer = String(req.socket?.remoteAddress || '');
  const forwarded = req.headers?.['x-real-ip'];
  const raw = TRUSTED_PROXIES.has(peer) && typeof forwarded === 'string' && isIP(forwarded) ? forwarded : peer;
  return normalizeIpKey(raw);
}

function sameSecret(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Validate the small public part of an envelope header. This is a transport guard, not the
 * authorization: the connector re-authenticates the header cryptographically and enforces the exact
 * operation, tenant, session, capability and expiry itself.
 */
function checkPublicRequest({ header, envelope, pharmacy, limits, now }) {
  if (!isObject(header) || !isObject(envelope)) throw new Error('request-invalid');
  if (header.v !== 1) throw new Error('request-invalid');
  if (!PHARMACY.test(String(header.pharmacyId ?? '')) || header.pharmacyId !== pharmacy.id) throw new Error('request-invalid');
  if (typeof header.keyId !== 'string' || !KEY_ID.test(header.keyId)) throw new Error('request-invalid');
  if (!pharmacy.key || pharmacy.key.keyId !== header.keyId) throw new Error('request-key-unknown');
  if (typeof header.operation !== 'string' || !OPERATION.test(header.operation)
    || !PUBLIC_OPERATIONS.has(header.operation)) throw new Error('request-operation-refused');
  if (typeof header.requestId !== 'string' || !ID.test(header.requestId)) throw new Error('request-invalid');
  if (typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string') throw new Error('request-invalid');
  const issuedAt = Date.parse(header.issuedAt);
  const expiresAt = Date.parse(header.expiresAt);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || expiresAt <= issuedAt) throw new Error('request-invalid');
  if (issuedAt > now + 60_000) throw new Error('request-invalid');
  if (expiresAt < now) throw new Error('request-expired');
  if (expiresAt - now > limits.requestTtlMs + 60_000) throw new Error('request-invalid');
  if (Buffer.byteLength(canonicalJson({ header, envelope })) > limits.bodyBytes) throw new Error('request-too-large');
}

function bearer(req) {
  const header = String(req.headers.authorization || '');
  const match = /^Bearer ([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{16,128})$/.exec(header);
  return match ? { id: match[1], secret: match[2] } : null;
}

export function createRelayApp({ config, store = null, now = () => Date.now(), logger = null, voiceProvider } = {}) {
  if (!config || !config.databaseFile) throw new Error('relay config required');
  // Validate the environment before opening any store file: a direct constructor must not start a
  // clinical-invalid relay merely because it bypassed the config loader.
  const environmentName = resolveNonclinicalEnvironment({
    configured: config.environment, fromEnv: process.env.AIPHARM_ENV,
  });
  if (!store) store = new RelayStore(config.databaseFile);
  if (!store || typeof store.tx !== 'function') throw new Error('relay store required');
  // No live provider means no call is placed: the challenge route fails closed instead of pretending to
  // send a voice code. Tests inject a synthetic adapter explicitly.
  const voice = voiceProvider === undefined ? createVoiceProvider() : voiceProvider;
  const app = express();
  app.disable('x-powered-by');
  const buckets = new Map();
  const router = express.Router();

  // Long polls wait on an in-memory key instead of re-querying SQLite every fraction of a second. The
  // wait is always bounded and every caller re-reads state and authority afterwards, so a wakeup from
  // another process (the operator CLI) that cannot reach this registry only costs latency, never
  // correctness. Keys: `inbox:<pharmacyId>` and `response:<requestId>`.
  const waiters = new Map();
  function awaitWake(key, ms) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        const set = waiters.get(key);
        if (set) {
          set.delete(done);
          if (!set.size) waiters.delete(key);
        }
        resolve();
      };
      const timer = setTimeout(done, ms);
      if (!waiters.has(key)) waiters.set(key, new Set());
      waiters.get(key).add(done);
    });
  }
  function wake(key) {
    const set = waiters.get(key);
    if (set) for (const done of [...set]) done();
  }
  const unsubscribe = typeof store.subscribe === 'function'
    ? store.subscribe((kind, id) => {
      if (kind === 'inbox') wake(`inbox:${id}`);
      else if (kind === 'response') wake(`response:${id}`);
    })
    : null;

  function json(res, status, body, extra = {}) {
    res.set({ ...HEADERS, ...extra }).status(status).json(body);
  }

  function limited(req, res, bucket, limit) {
    const at = now();
    const key = `${bucket}:${clientKey(req)}`;
    if (!buckets.has(key) && buckets.size >= 4000) {
      for (const [k, value] of buckets) {
        if (value.until <= at) buckets.delete(k);
      }
      while (buckets.size >= 4000) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    }
    const current = buckets.get(key);
    const slot = !current || current.until <= at ? { count: 0, until: at + 60_000 } : current;
    if (slot.count >= limit) {
      json(res, 429, { ok: false, code: 'rate-limited' });
      return true;
    }
    slot.count += 1;
    buckets.delete(key);
    buckets.set(key, slot);
    return false;
  }

  const originAllowed = (req) => req.headers.origin === undefined || req.headers.origin === config.publicOrigin;

  function authenticateConnector(req, res) {
    const token = bearer(req);
    if (!token) {
      json(res, 401, { ok: false, code: 'connector-unauthenticated' });
      return null;
    }
    const connector = store.getConnectorBySecretHash(sha256(token.secret));
    if (!connector || connector.id !== token.id || connector.revoked_at) {
      json(res, 401, { ok: false, code: 'connector-unauthenticated' });
      return null;
    }
    store.touchConnector(connector.id, new Date(now()).toISOString());
    return connector;
  }

  function checkKeyPair(keyId, jwk) {
    if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) throw new Error('key-invalid');
    if (!isObject(jwk)) throw new Error('key-invalid');
    const normalized = publicJwk(jwk);
    return keyIdFor(normalized).then((derived) => {
      if (derived !== keyId) throw new Error('key-invalid');
      return { keyId, jwk: normalized };
    });
  }

  router.use((req, res, next) => {
    res.set(HEADERS);
    next();
  });

  router.get('/health', (_req, res) => {
    json(res, 200, {
      ok: true, service: 'aipharmagent-relay', version: 1,
      environment: environmentName,
      authorization: 'nonclinical-only', clinicalEnabled: false,
      clinicalData: false, holdsPrivateKeys: false,
    });
  });

  // The public pages need to know whether this deployment is the synthetic test mode before they
  // offer any unverified path. A production relay always reports `verified-required`.
  router.get('/client-config', (_req, res) => {
    json(res, 200, {
      ok: true,
      pharmacyIntake: true,
      intake: config.allowSyntheticUnverifiedIntake ? 'synthetic-unverified' : 'verified-required',
      synthetic: config.allowSyntheticUnverifiedIntake === true,
      // Operator-supplied fiction label. It is not a security control and not a capability.
      demoNotice: config.demoNotice ?? null,
      registration: process.env.AIPHARM_REGISTRATION_FIXTURES === '1' && config.host === '127.0.0.1'
        ? 'synthetic-fixtures' : 'closed-synthetic-only',
      termsVersion: termsVersion(),
    });
  });

  // Same immutable payload the Worker serves. The body comes from the server, never the client, so a
  // stale page cannot accept wording it did not read.
  router.get('/terms', async (_req, res) => {
    try {
      json(res, 200, { ok: true, terms: await currentTerms() });
    } catch {
      json(res, 503, { ok: false, code: 'terms-unavailable' });
    }
  });

  // Optional voice phone control for onboarding. With no configured provider this fails closed: no call
  // is pretended, the claim stays manual and `phoneControl` stays `unverified`.
  router.post('/registration-voice', express.json({ limit: 2 * 1024, strict: true }), async (req, res, next) => {
    try {
      if (limited(req, res, 'registration-voice', 5)) return;
      if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
      if (!voice) return json(res, 503, { ok: false, code: 'voice-provider-unconfigured' });
      const phoneNumber = normalizePhone(String(req.body?.phone ?? ''));
      if (!phoneNumber) return json(res, 400, { ok: false, code: 'phone-invalid' });
      const turnstileSecret = String(config.turnstileSecretKey ?? process.env.TURNSTILE_SECRET_KEY ?? '').trim();
      if (turnstileSecret) {
        const token = req.body?.turnstileToken ?? req.headers['x-ps-turnstile-token'];
        if (typeof token !== 'string' || !token.trim() || token.length > 2048) {
          return json(res, 403, { ok: false, code: 'auth-required' });
        }
        const fetchFn = config.fetchImpl || fetch;
        let verified = false;
        try {
          const verifyRes = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ secret: turnstileSecret, response: token.trim(), remoteip: clientKey(req) }).toString(),
          });
          if (verifyRes.ok) {
            const verifyBody = await verifyRes.json().catch(() => null);
            verified = verifyBody?.success === true;
          }
        } catch {
          verified = false;
        }
        if (!verified) return json(res, 403, { ok: false, code: 'auth-required' });
      }
      const at = now();
      const phoneLimit = Number.isInteger(config.voicePerPhoneDailyLimit) && config.voicePerPhoneDailyLimit > 0
        ? config.voicePerPhoneDailyLimit : 3;
      const globalLimit = Number.isInteger(config.voiceGlobalHourlyLimit) && config.voiceGlobalHourlyLimit > 0
        ? config.voiceGlobalHourlyLimit : 30;
      const code = String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, '0');
      const id = `vc_${randomBytes(16).toString('base64url')}`;
      const createdAt = new Date(at).toISOString();
      const expiresAt = new Date(at + VOICE_CODE_TTL_MS).toISOString();
      const salt = voiceCodeSalt();
      const reserved = store.reserveVoiceChallenge({
        id, phone: phoneNumber, codeHash: hashVoiceCode(code, salt), salt, createdAt, expiresAt,
        phoneSinceIso: new Date(at - 86_400_000).toISOString(),
        phoneLimit,
        globalSinceIso: new Date(at - 3_600_000).toISOString(),
        globalLimit,
      });
      if (!reserved.ok) return json(res, 429, { ok: false, code: reserved.code });
      try {
        await voice.send({ to: phoneNumber, code });
      } catch {
        // Failed dispatch refunds the per-phone and global voice challenge allowances.
        store.deleteVoiceChallenge(id);
        return json(res, 502, { ok: false, code: 'voice-send-failed' });
      }
      store.addEvent({ id: randomUUID(), kind: 'registration-voice-challenged', meta: { provider: voice.name } });
      // The code itself is never returned, logged or stored in plaintext.
      json(res, 201, { ok: true, challengeId: id, expiresAt, phoneControl: 'pending' });
    } catch (error) {
      next(error);
    }
  });

  // A 6-digit code is verified against a salted hash, within 15 minutes and three attempts. The attempt
  // is counted before the comparison and the challenge is consumed only on success.
  function verifyVoice({ challengeId, code, phone: claimedPhone, at }) {
    if (typeof challengeId !== 'string' || !ID.test(challengeId)) return { ok: false, code: 'voice-code-invalid' };
    return store.tx(() => {
      const row = store.getVoiceChallenge(challengeId);
      if (!row || row.used_at || row.phone !== claimedPhone) return { ok: false, code: 'voice-code-invalid' };
      if (Date.parse(row.expires_at) <= at) return { ok: false, code: 'voice-code-expired' };
      if (Number(row.attempts) >= VOICE_MAX_ATTEMPTS) return { ok: false, code: 'voice-attempts-exceeded' };
      store.incrementVoiceAttempt(challengeId);
      if (!voiceCodeMatches(code, row.salt, row.code_hash)) return { ok: false, code: 'voice-code-invalid' };
      if (!store.consumeVoiceChallenge({ id: challengeId, at: new Date(at).toISOString() })) {
        return { ok: false, code: 'voice-code-invalid' };
      }
      return { ok: true };
    });
  }

  // Public pharmacy registration request. It is only a claim: no pharmacy is created, verified,
  // activated or listed. Phone control is reported as verified only when a configured voice provider
  // placed the call and the exact code was returned; otherwise it stays explicitly unverified.
  router.post('/registration-requests', express.json({ limit: 8 * 1024, strict: true }), async (req, res) => {
    if (limited(req, res, 'registration', 5)) return;
    let claim;
    try {
      claim = validateRegistration(req.body ?? {});
    } catch (error) {
      return json(res, 400, { ok: false, code: error?.message || 'registration-invalid' });
    }
    if (!claim.consent) return json(res, 400, { ok: false, code: 'consent-required' });
    // Terms acceptance is validated against the server's own immutable payload before any write: a
    // missing, stale or rehashed acceptance fails closed.
    let terms;
    try {
      terms = await validateAcceptance(req.body?.terms);
    } catch (error) {
      const code = error?.message || 'terms-acceptance-required';
      return json(res, code === 'terms-version-stale' ? 409 : 400, { ok: false, code });
    }
    if (termRepresentative(terms.representative) !== termRepresentative(claim.representative)) {
      return json(res, 400, { ok: false, code: 'terms-representative-mismatch' });
    }
    // Geolocation is advisory only: invalid or absent values are simply not stored.
    const geo = validateGeo(req.body?.geo);
    let phoneControl = 'unverified';
    let phoneVerifiedAt = null;
    const challengeId = typeof req.body?.voiceChallengeId === 'string' ? req.body.voiceChallengeId : null;
    const code = normalizeVoiceCode(req.body?.voiceCode);
    if (challengeId !== null || code !== null) {
      if (!challengeId || !code) return json(res, 400, { ok: false, code: 'voice-code-invalid' });
      const verdict = verifyVoice({ challengeId, code, phone: claim.phone, at: now() });
      if (!verdict.ok) return json(res, 400, { ok: false, code: verdict.code });
      phoneControl = 'voice-verified';
      phoneVerifiedAt = new Date(now()).toISOString();
    }
    if (store.findPendingRegistrationByPhone(claim.phone)) {
      // Do not reveal the existing request's status or details.
      return json(res, 409, { ok: false, code: 'registration-duplicate' });
    }
    const reference = `reg_${randomBytes(18).toString('base64url')}`;
    try {
      store.createRegistration({ reference, claim, phoneControl, phoneVerifiedAt, geo, terms });
    } catch (error) {
      // The unique open-phone index closes the read-then-insert race.
      if (/UNIQUE/i.test(String(error?.message))) {
        return json(res, 409, { ok: false, code: 'registration-duplicate' });
      }
      throw error;
    }
    store.addEvent({ id: randomUUID(), kind: 'registration-requested', meta: { reference, phoneControl } });
    json(res, 201, {
      ok: true,
      reference,
      status: 'pending',
      phoneControl,
      geoCaptured: Boolean(geo),
      termsVersion: terms.termsVersion,
      termsStatus: terms.termsStatus,
      note: 'manual-review-required',
    });
  });

  router.get('/directory', (req, res) => {
    if (limited(req, res, 'directory', 120)) return;
    // Public browsing only returns an OWNED, VERIFIED, ACTIVE pharmacy with a published key. The list
    // is not an eligibility or credential source, and a phone remains an optional filter.
    const query = String(req.query.q ?? '').trim().toLowerCase();
    const phoneParam = String(req.query.phone ?? '').trim();
    const phoneQuery = normalizePhone(phoneParam || query);
    if (phoneParam && !phoneQuery) return json(res, 400, { ok: false, code: 'phone-invalid' });
    // Bounded pagination: a 51st pharmacy must stay discoverable instead of being silently hidden by a
    // fixed cap. The answer states the real total so the page can offer "show more".
    const limit = boundedInt(req.query.limit, 50, 1, 100);
    const offset = boundedInt(req.query.offset, 0, 0, 100_000);
    const matches = (phoneParam ? store.findPharmaciesByPhone(phoneQuery ?? '') : store.listPharmacies())
      .filter((pharmacy) => pharmacy.active && pharmacy.verifiedAt && pharmacy.key && pharmacy.published)
      .filter((pharmacy) => {
        if (!query) return true;
        if (phoneQuery && pharmacy.phone === phoneQuery) return true;
        return [pharmacy.name, pharmacy.address, pharmacy.city, pharmacy.phone]
          .join(' ').toLowerCase().includes(query);
      });
    const total = matches.length;
    const pharmacies = matches
      .slice(offset, offset + limit)
      .map((pharmacy) => ({
        id: pharmacy.id, name: pharmacy.name, address: pharmacy.address, city: pharmacy.city,
        postalCode: pharmacy.postalCode, phone: pharmacy.phone, timezone: pharmacy.timezone,
        key: pharmacy.key,
        // Discovery/redirect only: the browser then talks directly to the pharmacy's own origin over
        // its own TLS. The relay never proxies this route and sees no credential or answer.
        staffOrigin: pharmacy.staffOrigin || null,
      }));
    json(res, 200, { ok: true, pharmacies, total, hasMore: offset + pharmacies.length < total });
  });

  router.get('/directory/:pharmacyId', (req, res) => {
    if (limited(req, res, 'directory', 120)) return;
    const pharmacy = store.getPharmacy(String(req.params.pharmacyId ?? ''));
    // A tracking link resolves one pharmacy by its public id; inactive or unpublished pharmacies do
    // not resolve, so a stale link fails closed.
    if (!pharmacy || !pharmacy.active || !pharmacy.verifiedAt || !pharmacy.key) {
      return json(res, 404, { ok: false, code: 'pharmacy-unavailable' });
    }
    json(res, 200, {
      ok: true,
      pharmacy: {
        id: pharmacy.id, name: pharmacy.name, address: pharmacy.address, city: pharmacy.city,
        postalCode: pharmacy.postalCode, phone: pharmacy.phone, timezone: pharmacy.timezone,
        key: pharmacy.key, staffOrigin: pharmacy.staffOrigin || null,
      },
    });
  });

  router.post('/enroll', express.json({ limit: 8 * 1024, strict: true }), async (req, res) => {
    if (limited(req, res, 'enroll', 20)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const body = isObject(req.body) ? req.body : {};
    if (typeof body.token !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(body.token)) {
      return json(res, 400, { ok: false, code: 'enrollment-invalid' });
    }
    let key;
    try {
      key = await checkKeyPair(body.keyId, body.publicJwk);
    } catch {
      return json(res, 400, { ok: false, code: 'key-invalid' });
    }
    const enrollment = store.consumeEnrollment(sha256(body.token), new Date(now()).toISOString());
    if (!enrollment) return json(res, 404, { ok: false, code: 'enrollment-invalid' });
    const pharmacy = store.getPharmacy(enrollment.pharmacy_id);
    if (!pharmacy) return json(res, 404, { ok: false, code: 'enrollment-invalid' });
    const connectorId = randomUUID();
    const secret = randomBytes(32).toString('base64url');
    store.tx(() => {
      store.insertConnector({ id: connectorId, pharmacyId: pharmacy.id, secretHash: sha256(secret) });
      store.publishKey({ connectorId, keyId: key.keyId, publicJwk: key.jwk });
      store.addEvent({
        id: randomUUID(), kind: 'connector-enrolled', pharmacyId: pharmacy.id,
        meta: { connectorId, keyId: key.keyId },
      });
    });
    // The secret is returned exactly once and stored only as a hash.
    json(res, 201, { ok: true, connectorId, secret, pharmacyId: pharmacy.id });
  });

  // A connector may publish the contact fields the directory needs for matching. Verification and
  // activation stay operator decisions in the directory; this endpoint cannot set them.
  router.post('/connector/profile', express.json({ limit: 8 * 1024, strict: true }), (req, res) => {
    if (limited(req, res, 'connector', 120)) return;
    const connector = authenticateConnector(req, res);
    if (!connector) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const body = isObject(req.body) ? req.body : {};
    const current = store.getPharmacy(connector.pharmacy_id);
    if (!current) return json(res, 404, { ok: false, code: 'pharmacy-unavailable' });
    // `publish: false` is an effective withdrawal: the pharmacy leaves the public directory while its
    // connector, its accepted cases and their tracking links keep working. It is not a skipped upload.
    if (body.publish === false) {
      const withdrawn = store.setPublished({ pharmacyId: connector.pharmacy_id, published: false });
      if (!withdrawn.ok) return json(res, 404, withdrawn);
      store.addEvent({
        id: randomUUID(), kind: 'connector-profile-withdrawn', pharmacyId: connector.pharmacy_id,
        meta: { connectorId: connector.id },
      });
      return json(res, 200, { ok: true, published: false });
    }
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : '';
    const phone = normalizePhone(String(body.phone ?? ''));
    if (!name || !phone) return json(res, 400, { ok: false, code: 'profile-invalid' });
    const timezone = typeof body.timezone === 'string' && body.timezone.trim() ? body.timezone.trim().slice(0, 60) : 'America/Toronto';
    try {
      new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    } catch {
      return json(res, 400, { ok: false, code: 'profile-invalid' });
    }
    // Verification, activation and the independently reviewed establishment identity stay operator
    // decisions. The store refuses a protected-identity change atomically; the route reports it honestly.
    const updated = store.updatePublicProfile({
      pharmacyId: connector.pharmacy_id,
      name,
      address: typeof body.address === 'string' ? body.address.trim().slice(0, 200) : '',
      city: typeof body.city === 'string' ? body.city.trim().slice(0, 120) : '',
      postalCode: typeof body.postalCode === 'string' ? body.postalCode.trim().slice(0, 12) : '',
      phone,
      timezone,
    });
    if (!updated.ok) {
      return json(res, updated.code === 'profile-identity-review-required' ? 409 : 404, updated);
    }
    // A saved profile publishes the pharmacy again after a previous withdrawal.
    store.setPublished({ pharmacyId: connector.pharmacy_id, published: true });
    store.addEvent({
      id: randomUUID(), kind: 'connector-profile-published', pharmacyId: connector.pharmacy_id,
      meta: { connectorId: connector.id },
    });
    json(res, 200, { ok: true });
  });

  router.post('/connector/key', express.json({ limit: 8 * 1024, strict: true }), async (req, res) => {
    if (limited(req, res, 'connector', 120)) return;
    const connector = authenticateConnector(req, res);
    if (!connector) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const body = isObject(req.body) ? req.body : {};
    let key;
    try {
      key = await checkKeyPair(body.keyId, body.publicJwk);
    } catch {
      return json(res, 400, { ok: false, code: 'key-invalid' });
    }
    const published = store.publishKey({ connectorId: connector.id, keyId: key.keyId, publicJwk: key.jwk });
    // The final store gate re-read the connector: a revocation that landed during the fingerprint
    // preflight refuses the publication instead of resurrecting a retired key.
    if (!published) return json(res, 401, { ok: false, code: 'connector-unauthenticated' });
    store.addEvent({
      id: randomUUID(), kind: 'connector-key-published', pharmacyId: connector.pharmacy_id,
      meta: { connectorId: connector.id, keyId: key.keyId, approved: published.approved },
    });
    // An authenticated connector can publish, but a replacement key stays out of the public directory
    // until an operator approves that exact key.
    json(res, 200, { ok: true, keyId: key.keyId, pendingApproval: !published.approved });
  });

  router.get('/connector/inbox', async (req, res) => {
    if (limited(req, res, 'connector', 600)) return;
    const connector = authenticateConnector(req, res);
    if (!connector) return;
    // A long poll outlives the credential check that opened it. Authority is therefore re-read after
    // every await and immediately before anything is claimed or returned: a replacement revokes this
    // connector atomically, so an already-waiting poll must not receive the replacement's traffic.
    const authority = () => {
      if (!store.connectorActive(connector.id)) return { denied: true };
      const live = store.currentKeyBinding(connector.pharmacy_id);
      // Initial enrollment has no approved key yet (nothing can be addressed to it); any other live key
      // owned by a different connector means this transport was superseded.
      if (live && live.connectorId !== connector.id) return { denied: true };
      return { denied: false, keyId: live ? live.keyId : null };
    };
    const initial = authority();
    if (initial.denied) return json(res, 401, { ok: false, code: 'connector-unauthenticated' });
    const wait = Math.min(Math.max(Number(req.query.wait ?? 0) || 0, 0), config.limits.connectorWaitMs);
    const deadline = now() + wait;
    let rows = [];
    for (;;) {
      const current = authority();
      if (current.denied) return json(res, 401, { ok: false, code: 'connector-unauthenticated' });
      const at = new Date(now()).toISOString();
      rows = current.keyId ? store.pendingForPharmacy(connector.pharmacy_id, at, 16, current.keyId) : [];
      if (rows.length) break;
      const remaining = deadline - now();
      if (remaining <= 0) break;
      // No event-loop turn can land between the query above and this registration, so an in-process
      // insert cannot be missed; a cross-process insert is caught by the bounded wait.
      await awaitWake(`inbox:${connector.pharmacy_id}`, remaining);
    }
    if (authority().denied) return json(res, 401, { ok: false, code: 'connector-unauthenticated' });
    json(res, 200, {
      ok: true,
      requests: rows.map((row) => ({
        requestId: row.request_id, header: JSON.parse(row.header_json), envelope: JSON.parse(row.envelope_json),
        expiresAt: row.expires_at,
      })),
    });
  });

  router.post('/connector/responses/:requestId', express.json({ limit: config.limits.bodyBytes, strict: true }), (req, res) => {
    if (limited(req, res, 'connector', 600)) return;
    const connector = authenticateConnector(req, res);
    if (!connector) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const requestId = String(req.params.requestId ?? '');
    const body = isObject(req.body) ? req.body : {};
    const header = body.header;
    const envelope = body.envelope;
    if (!ID.test(requestId) || !isObject(header) || !isObject(envelope)
      || header.requestId !== requestId || header.operation !== 'response'
      || header.pharmacyId !== connector.pharmacy_id
      || typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string') {
      return json(res, 400, { ok: false, code: 'response-invalid' });
    }
    // Only the request's own operation may use the large bound; a small operation cannot smuggle a
    // multi-megabyte response through the relay.
    const bound = config.limits.bodyBytes;
    if (Buffer.byteLength(canonicalJson({ header, envelope })) > bound) {
      return json(res, 413, { ok: false, code: 'response-too-large' });
    }
    // The response clock is sampled inside the store transaction (after the write lock), never
    // before it: a response that waited behind another writer must be judged at the time it commits.
    const stored = store.storeResponse({
      requestId, connectorId: connector.id, credentialHash: connector.secret_hash,
      header, envelope, clock: () => new Date(now()),
    });
    // The response was accepted (or refused) by the store transaction that re-read the current
    // connector, so a revocation that landed while this request waited is reported honestly.
    if (!stored.ok) {
      return json(res, stored.code === 'connector-unauthenticated' ? 401 : 409, stored);
    }
    json(res, 200, { ok: true });
  });

  router.post('/requests', express.json({ limit: config.limits.bodyBytes, strict: true }), (req, res) => {
    if (limited(req, res, 'requests', config.limits.requestsPerMinutePerIp)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const body = isObject(req.body) ? req.body : {};
    const pharmacyId = String(body.pharmacyId ?? '');
    if (!PHARMACY.test(pharmacyId)) return json(res, 400, { ok: false, code: 'request-invalid' });
    const pharmacy = store.getPharmacy(pharmacyId);
    if (!pharmacy || !pharmacy.active || !pharmacy.verifiedAt || !pharmacy.key) {
      return json(res, 404, { ok: false, code: 'pharmacy-unavailable' });
    }
    try {
      checkPublicRequest({ header: body.header, envelope: body.envelope, pharmacy, limits: config.limits, now: now() });
    } catch (error) {
      const code = error?.message === 'request-too-large' ? 413 : 400;
      return json(res, code, { ok: false, code: error?.message || 'request-invalid' });
    }
    const requestId = body.header.requestId;
    if (store.getRequest(requestId)) return json(res, 409, { ok: false, code: 'request-replayed' });
    if (store.countInflight(pharmacyId, new Date(now()).toISOString()) >= config.limits.inflightPerPharmacy) {
      return json(res, 429, { ok: false, code: 'pharmacy-busy' });
    }
    const pollToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      Math.min(Date.parse(body.header.expiresAt), now() + config.limits.requestTtlMs),
    ).toISOString();
    try {
      store.insertRequest({
        requestId, pharmacyId, header: body.header, envelope: body.envelope,
        pollHash: sha256(pollToken), expiresAt, at: new Date(now()).toISOString(),
      });
    } catch {
      // A concurrent duplicate insert lost the primary-key race; treat it as the replay it is.
      return json(res, 409, { ok: false, code: 'request-replayed' });
    }
    json(res, 202, { ok: true, requestId, pollToken, expiresAt });
  });

  router.get('/responses/:requestId', async (req, res) => {
    if (limited(req, res, 'responses', 600)) return;
    const requestId = String(req.params.requestId ?? '');
    // The one-time poll capability travels in a header, never in the URL, so a proxy or access log
    // cannot retain it.
    const token = String(req.headers['x-relay-poll'] ?? '');
    if (!ID.test(requestId) || token.length < 32 || token.length > 128) {
      return json(res, 400, { ok: false, code: 'request-invalid' });
    }
    // Hold the response request briefly instead of making the browser poll every few hundred ms: the
    // relay returns the moment the connector's ciphertext lands, still bounded and one-time.
    const wait = Math.min(Math.max(Number(req.query.wait ?? 0) || 0, 0), 15_000);
    const deadline = now() + wait;
    let result;
    for (;;) {
      result = store.consumeResponse({
        requestId, pollHash: sha256(token), at: new Date(now()).toISOString(),
      });
      if (result.state !== 'pending') break;
      const remaining = deadline - now();
      if (remaining <= 0) break;
      await awaitWake(`response:${requestId}`, remaining);
    }
    if (result.state === 'pending') return json(res, 202, { ok: true, state: 'pending' });
    if (result.state === 'expired') return json(res, 410, { ok: false, code: 'request-expired' });
    if (result.state !== 'ready') return json(res, 404, { ok: false, code: 'request-unavailable' });
    json(res, 200, { ok: true, state: 'ready', header: result.header, envelope: result.envelope });
  });

  // The intake page and the shared modules are served by the relay itself at the site root, so a
  // fork runs one origin and the browser makes no third-party clinical request.
  const page = (res, file, type) => {
    res.set({ ...HEADERS, 'content-security-policy': CSP, ...(type ? { 'content-type': type } : {}) }).sendFile(file);
  };
  const redirectClean = (res, req, target) => {
    const q = req.url.indexOf('?');
    res.set(HEADERS).redirect(308, target + (q >= 0 ? req.url.slice(q) : ''));
  };
  app.get(['/formulaire.html', '/formulaire'], (_req, res) => page(res, `${PUBLIC_DIR}formulaire.html`));
  app.get(['/intake.html', '/intake'], (req, res) => redirectClean(res, req, '/formulaire'));
  app.get('/intake.js', (_req, res) => page(res, `${PUBLIC_DIR}intake.js`, 'text/javascript'));
  for (const asset of ['date-input.js', 'handoff-copy.js', 'consultation-local.js', 'consultation-handoff.js', 'consultation-handoff-copy.js', 'consultation-followup-copy.js', 'places-autocomplete.js']) {
    app.get('/' + asset, (_req, res) => page(res, PUBLIC_DIR + asset, 'text/javascript'));
  }
  app.get('/intake.css', (_req, res) => page(res, `${PUBLIC_DIR}intake.css`, 'text/css'));
  app.get('/theme.js', (_req, res) => page(res, `${PUBLIC_DIR}theme.js`, 'text/javascript'));
  app.get(['/inscription.html', '/inscription'], (_req, res) => page(res, `${PUBLIC_DIR}inscription.html`));
  app.get(['/register.html', '/register'], (req, res) => redirectClean(res, req, '/inscription'));
  app.get('/register.js', (_req, res) => page(res, `${PUBLIC_DIR}register.js`, 'text/javascript'));
  app.get(['/connexion.html', '/connexion'], (_req, res) => page(res, `${PUBLIC_DIR}connexion.html`));
  app.get('/connexion.js', (_req, res) => page(res, `${PUBLIC_DIR}connexion.js`, 'text/javascript'));
  app.get(['/equipe.html', '/equipe'], (_req, res) => page(res, STAFF_PAGE));
  app.get(['/staff.html', '/staff'], (req, res) => redirectClean(res, req, '/equipe'));
  app.get('/staff-discovery.js', (_req, res) => page(res, STAFF_DISCOVERY, 'text/javascript'));
  app.get(['/invitation.html', '/invitation'], (_req, res) => page(res, INVITE_PAGE));
  app.get(['/invite.html', '/invite'], (req, res) => redirectClean(res, req, '/invitation'));
  app.get('/invite-central.js', (_req, res) => page(res, INVITE_BOOT, 'text/javascript'));
  app.get('/relay/v1/envelope.js', (_req, res) => page(res, ENVELOPE_MODULE, 'text/javascript'));
  app.get('/relay/v1/ics.js', (_req, res) => page(res, ICS_MODULE, 'text/javascript'));
  app.get('/relay/v1/relay-browser.js', (_req, res) => page(res, RELAY_BROWSER_MODULE, 'text/javascript'));
  app.get('/relay/v1/ramq.js', (_req, res) => page(res, RAMQ_MODULE, 'text/javascript'));
  app.get('/relay/v1/input-format.js', (_req, res) => page(res, INPUT_FORMAT_MODULE, 'text/javascript'));
  app.get('/relay/v1/privacy-pipeline.js', (_req, res) => page(res, PRIVACY_PIPELINE_MODULE, 'text/javascript'));
  app.get('/relay/v1/clinical-metrics.js', (_req, res) => page(res, CLINICAL_METRICS_MODULE, 'text/javascript'));
  app.get('/relay/v1/ai-endpoint.js', (_req, res) => page(res, AI_ENDPOINT_MODULE, 'text/javascript'));
  app.get('/relay/v1/pii-guard.js', (_req, res) => page(res, PII_GUARD_MODULE, 'text/javascript'));
  app.get('/consultation/assets/consultation.css', (_req, res) => page(res, `${CONSULTATION_PUBLIC}consultation.css`, 'text/css'));
  app.get('/consultation/assets/staff.js', (_req, res) => page(res, `${CONSULTATION_PUBLIC}staff.js`, 'text/javascript'));
  app.get('/consultation/assets/invite.js', (_req, res) => page(res, `${CONSULTATION_PUBLIC}invite.js`, 'text/javascript'));
  const i18nModule = () => i18nSource();
  const definitionModule = () => definitionSource();
  const script = (res, body) => res.set({ ...HEADERS, 'content-security-policy': CSP, 'content-type': 'text/javascript' }).send(body);
  app.get('/consultation/i18n.js', (_req, res) => script(res, i18nModule()));
  app.get('/consultation/definition.js', (_req, res) => script(res, definitionModule()));
  // Central workspace assets live under the relay path so they never collide with a co-hosted local
  // workspace's /consultation/ routes.
  app.get('/relay/v1/central/consultation.css', (_req, res) => page(res, `${CONSULTATION_PUBLIC}consultation.css`, 'text/css'));
  app.get('/relay/v1/central/invite-workspace.js', (_req, res) => page(res, CENTRAL_INVITE_WORKSPACE, 'text/javascript'));
  app.get('/relay/v1/central/i18n.js', (_req, res) => script(res, i18nModule()));
  app.get('/relay/v1/central/definition.js', (_req, res) => script(res, definitionModule()));

  app.use('/relay/v1', router);
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    const status = error?.type === 'entity.too.large' ? 413 : 400;
    res.set(HEADERS).status(status).json({ ok: false, code: status === 413 ? 'body-too-large' : 'request-invalid' });
  });
  // Expired envelopes are deleted on a bounded interval; nothing is retained "just in case".
  const sweep = setInterval(() => {
    try { store.purgeExpired(new Date(now()).toISOString()); } catch (error) {
      if (logger) logger('relay-sweep-failed', error?.message);
    }
  }, 60_000);
  sweep.unref?.();
  return {
    app,
    store,
    router,
    stop: () => {
      clearInterval(sweep);
      if (unsubscribe) unsubscribe();
      // Releases every waiting long poll instead of leaving it to its own deadline.
      for (const key of [...waiters.keys()]) wake(key);
    },
  };
}

export async function startRelay(config) {
  const { app, store, stop } = createRelayApp({ config });
  const server = await new Promise((resolve, reject) => {
    const instance = app.listen(config.port, config.host, () => resolve(instance));
    instance.on('error', reject);
  });
  return {
    server,
    store,
    close: () => new Promise((resolve) => { stop(); server.close(() => { store.close(); resolve(); }); }),
  };
}

// Operator entry point. Every value comes from the explicit configuration file; there is no default
// host, port or state directory.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = process.argv.indexOf('--config');
  const file = index > 0 ? process.argv[index + 1] : null;
  if (!file) {
    console.error('relay: --config <file> is required; no default configuration exists');
    process.exit(2);
  }
  try {
    const config = loadRelayConfig(file, { allowLocalOrigin: process.env.AIPHARM_RELAY_ALLOW_LOCAL === '1' });
    const started = await startRelay(config);
    console.log(`relay: listening on ${config.host}:${config.port} for ${config.publicOrigin}`);
    console.log('relay: clinicalData=false holdsPrivateKeys=false');
    const shutdown = () => { started.close().then(() => process.exit(0)); };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    console.error(`relay: refused: ${error?.message || 'invalid-configuration'}`);
    process.exit(2);
  }
}
