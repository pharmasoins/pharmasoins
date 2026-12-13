// HTTP boundary for the synthetic consultation module, mounted under /consultation on the existing
// collecte server. Two independent cookies: the patient session (opaque token, Path=/consultation)
// and a staff session using the same staff accounts and scrypt hashes as collecte, with its own
// cookie and a signature derived from a distinct purpose string. Mutations require origin + CSRF.
import express from 'express';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import { LOCALES, isLocale, PRIVATE_FIELDS, CONSULTATION_QUESTIONS, NEW_RX_QUESTIONS, questionsFor, NEW_RX_FORM_VERSION, CASE_KINDS, STATUSES, STATIC_QUESTION_ORDER } from './schema.mjs';
import { LAB_PANELS } from './calculators.mjs';
import { CATALOG, STAFF_EXTRA } from './i18n.mjs';
import { STAFF_PL67 } from './staff-pl67.mjs';
import { TURN_CAP, loadInstructions } from './assistant.mjs';
import { escapeHtml, renderPrintBody } from './print-document.mjs';
import { qrMatrix } from '../qr.mjs';
import { normalizeIpKey, verifyStaffPassword } from '../collecte-http.mjs';
import { DEFAULT_ENVIRONMENT, environmentStatus, resolveNonclinicalEnvironment } from '../shared/environment.mjs';
import { PATIENT_CONSENT_VERSION, PRIVACY_OFFICER_EMAIL } from '../shared/privacy-governance.mjs';

const PATIENT_COOKIE = 'consultation_patient';
const STAFF_COOKIE = 'consultation_staff';
const INVITE_COOKIE = 'consultation_invitation';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const BODY_LIMIT = 64 * 1024;
const PUBLIC_DIR = fileURLToPath(new URL('../public/consultation/', import.meta.url));
const HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const TRUSTED_PROXIES = new Set((process.env.AIPHARM_TRUSTED_PROXIES || '127.0.0.1,::1,::ffff:127.0.0.1')
  .split(',').map((value) => value.trim()).filter(Boolean));
const STATUS_SET = new Set(STATUSES);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const PRINT_MODULE = fileURLToPath(new URL('./print-document.mjs', import.meta.url));
// Shared RAMQ helpers (format/derive). Pure and browser-safe, so the staff app and the QR form use the
// same formatting and the same no-guess century rule.
const RAMQ_MODULE = fileURLToPath(new URL('../shared/ramq.mjs', import.meta.url));

function clientKey(req) {
  const peer = String(req.socket?.remoteAddress || '');
  const forwarded = req.headers?.['x-real-ip'];
  const raw = TRUSTED_PROXIES.has(peer) && typeof forwarded === 'string' && isIP(forwarded) ? forwarded : peer;
  return normalizeIpKey(raw);
}

export function createConsultationApp({
  store, service, staffAccounts, staffVerifyMiss = null, sessionKey, origin = 'https://aipharmagent.com',
  relayOrigin = null,
  now = () => new Date(), secureCookies = true, loginLimit = 10, patientLimit = 120, staffLimit = 300,
  backupLimit = 12, staffIdleTtlMs = 30 * 60 * 1000, intake = null, profile = null, analytics = null, staffAuth = null,
  environment = DEFAULT_ENVIRONMENT, mfaRequired = false,
} = {}) {
  if (!store || typeof store.tx !== 'function') throw new Error('Consultation store required');
  if (!service || typeof service.sessionFromToken !== 'function') throw new Error('Consultation service required');
  if (!isObject(staffAccounts) || Object.keys(staffAccounts).length === 0) throw new Error('Staff accounts required');
  for (const [username, account] of Object.entries(staffAccounts)) {
    if (!isObject(account) || typeof account.pharmacyId !== 'string') throw new Error('Staff account/pharmacy required');
    if (typeof account.verify !== 'function' && (typeof account.hash !== 'string' || (!account.hash.includes(':') && !account.hash.startsWith('scrypt$')))) {
      throw new Error('Staff credential hash required');
    }
    if (!username || username.length > 60) throw new Error('Invalid staff username');
  }
  if (!Buffer.isBuffer(sessionKey) || sessionKey.length < 32) throw new Error('Session signing key required');
  const httpLoopback = !secureCookies && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
  if (typeof origin !== 'string' || (!origin.startsWith('https://') && !httpLoopback)) throw new Error('HTTPS origin required');
  // A direct mount cannot become clinical by passing an option here, and it must agree with the
  // process's explicit AIPHARM_ENV instead of ignoring a conflicting ambient setting.
  const environmentName = resolveNonclinicalEnvironment({
    configured: environment, fromEnv: process.env.AIPHARM_ENV,
  });
  if (!staffAuth || typeof staffAuth.get !== 'function') {
    throw new Error('Staff auth authority required');
  }

  const patientKey = createHmac('sha256', sessionKey).update('aipharmagent-consultation-patient-session-v1').digest();  const staffKey = createHmac('sha256', sessionKey).update('aipharmagent-consultation-staff-session-v1').digest();
  // A second-factor challenge is a short-lived signed claim, never a staff session cookie.
  const mfaChallengeKey = createHmac('sha256', sessionKey).update('aipharmagent-consultation-staff-mfa-challenge-v1').digest();
  const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
  const buckets = new Map();
  const router = express.Router();
  const originHost = (() => {
    try { return new URL(origin).hostname.toLowerCase(); } catch { return ''; }
  })();
  const allowedHosts = new Set([originHost, '127.0.0.1', 'localhost', '::1'].filter(Boolean));
  router.use((req, res, next) => {
    const rawHost = String(req.headers.host || '').trim().toLowerCase();
    let hostname = '';
    if (rawHost.startsWith('[')) {
      const end = rawHost.indexOf(']');
      const tail = end > 1 ? rawHost.slice(end + 1) : '';
      if (end > 1 && (tail === '' || /^:\d+$/.test(tail))) hostname = rawHost.slice(1, end);
    } else if (rawHost) {
      const idx = rawHost.indexOf(':');
      if (idx === -1) hostname = rawHost;
      else if (/^\d+$/.test(rawHost.slice(idx + 1))) hostname = rawHost.slice(0, idx);
    }
    if (!hostname || !allowedHosts.has(hostname)) {
      return res.status(421).type('application/json').send(JSON.stringify({ ok: false, code: 'host-refused' }));
    }
    next();
  });

  const sign = (value, key) => createHmac('sha256', key).update(value).digest('base64url');
  const patientCookieValue = (token) => `${token}.${sign(token, patientKey)}`;

  function readCookie(req, name) {
    const header = req.headers.cookie || '';
    for (const part of header.split(';')) {
      const index = part.indexOf('=');
      if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
    }
    return null;
  }

  function readPatient(req) {
    const raw = readCookie(req, PATIENT_COOKIE);
    if (!raw) return null;
    const [token, signature] = raw.split('.');
    if (!token || !signature) return null;
    const expected = sign(token, patientKey);
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return service.sessionFromToken(token);
  }

  // A scanned QR phone gets its own bounded cookie: one case, form-only, no dossier and no account.
  // The CSRF value is derived from the same opaque token, so no extra server row is needed.
  const inviteKey = createHmac('sha256', sessionKey).update('aipharmagent-consultation-invitation-session-v1').digest();
  const inviteCsrfKey = createHmac('sha256', sessionKey).update('aipharmagent-consultation-invitation-csrf-v1').digest();
  const inviteCsrf = (token) => sign(token, inviteCsrfKey);

  function readInvite(req) {
    const raw = readCookie(req, INVITE_COOKIE);
    if (!raw) return null;
    const [token, signature] = raw.split('.');
    if (!token || !signature) return null;
    const a = Buffer.from(signature);
    const b = Buffer.from(sign(token, inviteKey));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return token;
  }

  function inviteCsrfValid(req, token) {
    return sameSecret(req.headers['x-consultation-csrf'], inviteCsrf(token));
  }

  // The local account directory is authoritative at request time: a disabled account or a bumped
  // session epoch (password reset, disable) refuses a cookie that was valid when it was issued.
  const resolveStaff = (name) => (staffAuth
    ? staffAuth.get(name)
    : (Object.hasOwn(staffAccounts, name) ? { ...staffAccounts[name], disabled: false, epoch: 0 } : null));
  // Clinical and administrative authority are separate capabilities. Actions listed as pharmacist-only
  // are enforced here on the server fail-closed; a technician keeps the preparatory workflow.
  const strictRoles = true;
  const isPharmacist = (session) => resolveStaff(session.uid)?.role === 'pharmacist';

  function readStaff(req) {
    const raw = readCookie(req, STAFF_COOKIE);
    if (!raw) return null;
    const [payload, signature] = raw.split('.');
    if (!payload || !signature) return null;
    const a = Buffer.from(signature);
    const b = Buffer.from(sign(payload, staffKey));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    let session;
    try { session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
    if (!session || typeof session.sid !== 'string' || typeof session.uid !== 'string'
      || typeof session.pid !== 'string' || typeof session.csrf !== 'string'
      || !Number.isInteger(session.ep) || !Number.isFinite(session.exp) || session.exp <= now().getTime()) return null;
    const account = resolveStaff(session.uid);
    if (!account || account.disabled || account.pharmacyId !== session.pid) return null;
    if (Number(session.ep) !== Number(account.epoch)) return null;
    if (store.isStaffSessionRevoked(session.sid)) return null;
    if (typeof store.touchStaffSession === 'function'
      && !store.touchStaffSession(session.sid, now().getTime(), staffIdleTtlMs, session.exp)) {
      return null;
    }
    return session;
  }

  function sameSecret(given, expected) {
    if (typeof given !== 'string' || !given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // A signature-verified staff cookie whose session is no longer valid (expired, revoked epoch, disabled
  // account) still names its own pharmacy: that is enough to record the denial without trusting input.
  function staffCookieClaims(req) {
    const raw = readCookie(req, STAFF_COOKIE);
    if (!raw) return null;
    const [payload, signature] = raw.split('.');
    if (!payload || !signature || !sameSecret(signature, sign(payload, staffKey))) return null;
    try {
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return claims && typeof claims.pid === 'string' && typeof claims.uid === 'string' ? claims : null;
    } catch { return null; }
  }

  // Every 401/403 on a staff API route is an access denial worth recording. The handler-level audit
  // covers successful operations and role refusals of a live session; this hook catches the rest.
  router.use((req, res, next) => {
    if (!req.path.startsWith('/api/staff')) return next();
    res.on('finish', () => {
      if (res.statusCode !== 401 && res.statusCode !== 403) return;
      const claims = staffCookieClaims(req);
      if (!claims) return;
      recordAccess({
        session: { pid: claims.pid, uid: claims.uid },
        action: 'access-denied',
        objectType: 'route',
        objectId: `${req.method} ${req.path}`.slice(0, 120),
        outcome: `denied:${res.statusCode}`,
      });
    });
    next();
  });

  function cookie(name, value, maxAge) {
    const parts = [`${name}=${value}`, 'Path=/consultation', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAge}`];
    if (secureCookies) parts.push('Secure');
    return parts.join('; ');
  }

  function json(res, status, body) {
    res.set(HEADERS).status(status).json(body);
  }

  function statusFor(result) {
    if (!result || result.ok) return 200;
    if (['unauthenticated', 'invalid-credentials', 'current-password-invalid', 'mfa-invalid'].includes(result.code)) return 401;
    if (['csrf-refused', 'origin-refused', 'role-unverified', 'mfa-required', 'mfa-enrollment-required'].includes(result.code)) return 403;
    if (['mfa-challenge-locked'].includes(result.code)) return 429;
    if (['consultation-not-found', 'account-not-found', 'pharmacy-unavailable', 'slot-not-found',
      'follow-up-not-found', 'lab-not-found', 'vital-not-found', 'document-not-found',
      'patient-not-found', 'invitation-invalid', 'invitation-expired', 'hold-not-found',
      'intake-not-found', 'intake-invalid'].includes(result.code)) return 404;
    if (['account-exists', 'reset-invalid', 'note-required', 'not-submittable', 'already-submitted',
      'turn-in-progress', 'submission-conflict', 'operation-conflict', 'operation-already-used',
      'revision-conflict', 'slot-taken', 'slot-exists', 'block-unavailable', 'hold-expired', 'not-bookable',
      'interview-complete', 'review-stale', 'review-evidence-missing', 'delete-not-allowed',
      'cancel-not-allowed', 'backup-unavailable', 'restore-unconfirmed', 'document-limit',
      'extension-limit', 'tracking-unavailable', 'analytics-low-count', 'document-storage-full',
      'consent-required', 'last-pharmacist-required', 'legal-hold-active', 'erase-unconfirmed',
      'retention-unconfirmed', 'mfa-replay', 'mfa-already-enabled', 'mfa-not-enrolled'].includes(result.code)) return 409;
    if (['document-too-large', 'body-too-large', 'backup-too-large'].includes(result.code)) return 413;
    if (['document-type-refused', 'document-content-refused'].includes(result.code)) return 415;
    if (result.code === 'backup-foreign' || result.code === 'role-unverified' || result.code === 'analytics-unauthorized') return 403;
    if (result.code === 'mail-unavailable') return 409;
    return 400;
  }

  function authenticatedPatient(req) {
    return readPatient(req);
  }

  // Buckets live in SQLite so a restart does not wipe login/MFA throttling; a read-only volume falls
  // back to the in-memory map instead of failing open silently.
  function rateLimited(req, res, bucket, limit, { key: customKey = null, windowMs = 60_000 } = {}) {
    const at = Date.now();
    const key = customKey ? `${bucket}:${customKey}` : `${bucket}:${clientKey(req)}`;
    let limited;
    try {
      limited = typeof store.rateLimited === 'function'
        ? store.rateLimited({ key, limit, windowMs, atMs: at })
        : null;
    } catch {
      limited = null;
    }
    if (limited === null) {
      if (!buckets.has(key) && buckets.size >= 2000) {
        for (const [entry, value] of buckets) {
          if (value.until <= at) buckets.delete(entry);
        }
        while (buckets.size >= 2000) {
          const oldest = buckets.keys().next().value;
          if (oldest === undefined) break;
          buckets.delete(oldest);
        }
      }
      const current = buckets.get(key);
      const slot = !current || current.until <= at ? { count: 0, until: at + windowMs } : current;
      if (slot.count >= limit) {
        json(res, 429, { ok: false, code: 'rate-limited' });
        return true;
      }
      slot.count += 1;
      buckets.delete(key);
      buckets.set(key, slot);
      return false;
    }
    if (limited) {
      json(res, 429, { ok: false, code: 'rate-limited' });
      return true;
    }
    return false;
  }

  // Clinical access/disclosure audit. The actor, role and tenant come from the resolved staff session,
  // never from the request body. A failed audit write must not turn a clinical read into an error, and
  // the chain verifier reports any gap.
  function recordAccess({ session, action, objectType, objectId = null, patientId = null, outcome = 'success' }) {
    if (!session || !session.pid) return;
    try {
      store.insertClinicalAudit({
        id: randomBytes(16).toString('hex'),
        at: now().toISOString(),
        pharmacyId: session.pid,
        actor: session.uid ?? null,
        actorRole: resolveStaff(session.uid)?.role ?? null,
        action,
        objectType,
        objectId,
        patientId,
        purpose: null,
        outcome,
      });
    } catch { /* best effort: verification exposes a missing or broken chain */ }
  }

  // The object a staff route acts on, derived from the route parameters only.
  function auditTarget(req, action) {
    if (req.params?.patientId) {
      return { action, objectType: 'patient', objectId: req.params.patientId, patientId: req.params.patientId };
    }
    if (req.params?.id) {
      return { action, objectType: 'consultation', objectId: req.params.id, patientId: null };
    }
    return { action, objectType: 'list', objectId: null, patientId: null };
  }

  const originAllowed = (req) => (
    req.headers.origin === origin
    || (req.headers.origin === undefined && req.headers['sec-fetch-site'] === 'same-origin')
  );

  // A scannable QR is rendered by the existing encoder; the SVG is data-URL only, so the image needs
  // no third-party request and the capability travels in the fragment, never in a server URL.
  function qrSvg(value) {
    const { size, rows } = qrMatrix(String(value));
    // Four quiet modules on every side: a scanner needs that margin, and an edge-to-edge matrix is
    // the classic "valid SVG, undecodable QR" defect.
    const quiet = 4;
    const total = size + quiet * 2;
    const path = rows.map((row, y) => [...row].map((cell, x) => (
      cell === '1' ? `M${x + quiet},${y + quiet}h1v1h-1z` : ''
    )).join('')).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  }

  function page(res, file) {
    res.set({ ...HEADERS, 'content-security-policy': CSP }).sendFile(`${PUBLIC_DIR}${file}`);
  }

  // A document upload carries base64 file content; its own parser enforces the larger bound.
  const documentsPath = /^\/api\/staff\/consultations\/[^/]+\/documents$/;
  const largeBodyPath = (path) => path === '/api/staff/backup/restore' || documentsPath.test(path);
  router.use((req, res, next) => {
    // A restore upload carries the encrypted envelope; its own parser enforces the larger bound.
    const restoring = largeBodyPath(req.path);
    if (!restoring && req.headers['content-length'] && Number(req.headers['content-length']) > BODY_LIMIT) {
      return json(res, 413, { ok: false, code: 'body-too-large' });
    }
    if (req.path.startsWith('/api/') && req.method === 'POST'
      && !String(req.headers['content-type'] || '').startsWith('application/json')) {
      return json(res, 415, { ok: false, code: 'content-type-required' });
    }
    next();
  });
  const jsonParser = express.json({ limit: BODY_LIMIT, strict: true, type: 'application/json' });
  router.use((req, res, next) => (largeBodyPath(req.path) ? next() : jsonParser(req, res, next)));
  router.use((req, res, next) => {
    if (req.path.startsWith('/api/') && req.method !== 'POST' && req.method !== 'GET') {
      return json(res, 405, { ok: false, code: 'method-not-allowed' });
    }
    next();
  });

  // ---- patient accounts ----
  function patientWrite(handler) {
    return (req, res) => {
      if (rateLimited(req, res, 'patient', patientLimit)) return;
      if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
      const session = authenticatedPatient(req);
      if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
      if (!sameSecret(req.headers['x-consultation-csrf'], session.session.csrf)) {
        return json(res, 403, { ok: false, code: 'csrf-refused' });
      }
      const result = handler({ account: session.account, session: session.session, body: isObject(req.body) ? req.body : {}, req });
      json(res, statusFor(result), result);
    };
  }

  router.post('/api/accounts/register', async (req, res, next) => {
    try {
      if (rateLimited(req, res, 'register', loginLimit)) return;
      if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
      const body = isObject(req.body) ? req.body : {};
      const result = typeof service.registerAsync === 'function'
        ? await service.registerAsync({ email: body.email, password: body.password, locale: body.locale })
        : service.register({ email: body.email, password: body.password, locale: body.locale });
      if (result.ok) res.append('Set-Cookie', cookie(PATIENT_COOKIE, patientCookieValue(result.token), Math.floor(SESSION_TTL_MS / 1000)));
      return json(res, statusFor(result), result.ok ? { ok: true, csrf: result.csrf, account: result.account } : result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/api/accounts/login', async (req, res, next) => {
    try {
      if (rateLimited(req, res, 'login', loginLimit)) return;
      if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
      const body = isObject(req.body) ? req.body : {};
      const result = typeof service.loginAsync === 'function'
        ? await service.loginAsync({ email: body.email, password: body.password })
        : service.login({ email: body.email, password: body.password });
      if (result.ok) res.append('Set-Cookie', cookie(PATIENT_COOKIE, patientCookieValue(result.token), Math.floor(SESSION_TTL_MS / 1000)));
      return json(res, statusFor(result), result.ok ? { ok: true, csrf: result.csrf, account: result.account } : result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/api/accounts/logout', (req, res) => {
    if (rateLimited(req, res, 'patient', patientLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const session = authenticatedPatient(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!sameSecret(req.headers['x-consultation-csrf'], session.session.csrf)) {
      return json(res, 403, { ok: false, code: 'csrf-refused' });
    }
    const result = service.logout({ session: session.session });
    if (result.ok) res.append('Set-Cookie', cookie(PATIENT_COOKIE, '', 0));
    json(res, statusFor(result), result);
  });

  router.post('/api/accounts/forgot', (req, res) => {
    if (rateLimited(req, res, 'forgot', loginLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    // No mailer: refuse explicitly, create nothing, echo nothing.
    const result = service.requestReset();
    json(res, statusFor(result), result);
  });

  router.post('/api/accounts/reset', (req, res) => {
    if (rateLimited(req, res, 'reset', loginLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const body = isObject(req.body) ? req.body : {};
    const result = service.resetPassword({ token: body.token, password: body.password });
    json(res, statusFor(result), result);
  });

  router.get('/api/session', (req, res) => {
    if (rateLimited(req, res, 'patient', patientLimit)) return;
    const session = authenticatedPatient(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    json(res, 200, {
      ok: true, csrf: session.session.csrf,
      account: {
        locale: session.account.locale, email: session.account.emailNormalized,
        notifyEmail: session.account.notifyEmail ?? null,
        notifyEmailVerified: Boolean(session.account.notifyEmailVerifiedAt),
        emailDelivery: 'unconfigured',
      },
    });
  });

  // A notification address is private account data, stored unverified; nothing is ever sent from it.
  router.post('/api/account/notify-email', patientWrite(({ account, body }) => service.setNotifyEmail({
    accountId: account.id, email: body.email,
  })));

  router.get('/api/status', (_req, res) => {
    const assistant = service.assistantStatus();
    json(res, 200, {
      ok: true, mode: 'synthetic-test', ...environmentStatus(environmentName),
      assistant: assistant.assistant, provider: assistant.provider, instructions: assistant.instructions,
      mail: 'unavailable', email: { configured: false, delivery: 'unconfigured' },
      translation: { review: 'draft-unreviewed', locales: LOCALES },
      graph: { patientWrites: false }, loi25: 'not-certified',
    });
  });

  router.get('/api/pharmacies', (req, res) => {
    if (rateLimited(req, res, 'patient', patientLimit)) return;
    const result = service.listPharmacies();
    json(res, statusFor(result), result);
  });

  router.get('/api/consultations', (req, res) => {
    if (rateLimited(req, res, 'patient', patientLimit)) return;
    const session = authenticatedPatient(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    const result = service.listConsultations({ accountId: session.account.id });
    json(res, statusFor(result), result);
  });

  router.post('/api/consultations', patientWrite(({ account, body }) => service.createConsultation({ accountId: account.id, locale: body.locale })));

  router.get('/api/consultations/hidden', (req, res) => {
    if (rateLimited(req, res, 'patient', patientLimit)) return;
    const session = authenticatedPatient(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    const result = service.listHiddenConsultations({ accountId: session.account.id });
    json(res, statusFor(result), result);
  });

  router.get('/api/consultations/:id', (req, res) => {
    if (rateLimited(req, res, 'patient', patientLimit)) return;
    const session = authenticatedPatient(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    const result = service.getConsultation({ accountId: session.account.id, consultationId: req.params.id });
    json(res, statusFor(result), result);
  });

  router.post('/api/consultations/:id/hide', patientWrite(({ account, req }) => service.patientHide({
    accountId: account.id, consultationId: req.params.id,
  })));

  router.post('/api/consultations/:id/restore', patientWrite(({ account, req }) => service.patientRestore({
    accountId: account.id, consultationId: req.params.id,
  })));

  router.post('/api/consultations/:id/delete', patientWrite(({ account, req }) => service.patientDeleteDraft({
    accountId: account.id, consultationId: req.params.id,
  })));

  router.post('/api/consultations/:id/cancel-draft', patientWrite(({ account, req }) => service.patientCancelDraft({
    accountId: account.id, consultationId: req.params.id,
  })));

  router.post('/api/consultations/:id/save', patientWrite(({ account, body, req }) => service.saveConsultation({
    accountId: account.id, consultationId: req.params.id, revision: body.revision,
    publicAnswers: body.publicAnswers, privateAnswers: body.privateAnswers, operationId: body.operationId,
    locale: body.locale,
  })));

  router.post('/api/consultations/:id/submit', patientWrite(({ account, body, req }) => service.submitConsultation({
    accountId: account.id, consultationId: req.params.id, revision: body.revision,
    pharmacyId: body.pharmacyId, publicAnswers: body.publicAnswers, privateAnswers: body.privateAnswers,
    submissionId: body.submissionId, consentDetails: body.consentDetails, privacyConsent: body.privacyConsent,
  })));

  router.post('/api/consultations/:id/assistant/start', patientWrite(({ account, req }) => service.startInterview({
    accountId: account.id, consultationId: req.params.id,
  })));

  router.post('/api/consultations/:id/assistant/turn', (req, res) => {
    if (rateLimited(req, res, 'assistant', patientLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const session = authenticatedPatient(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!sameSecret(req.headers['x-consultation-csrf'], session.session.csrf)) {
      return json(res, 403, { ok: false, code: 'csrf-refused' });
    }
    const body = isObject(req.body) ? req.body : {};
    service.assistantTurn({
      accountId: session.account.id, consultationId: req.params.id, message: body.message,
      operationId: body.operationId,
    })
      .then((result) => json(res, statusFor(result), result))
      .catch(() => json(res, 500, { ok: false, code: 'internal-error' }));
  });

  // ---- staff (same staff accounts as collecte, separate cookie path) ----
  function issueStaffSession({ res, account, username }) {
    const atMs = now().getTime();
    const session = {
      sid: randomBytes(18).toString('base64url'), pid: account.pharmacyId, uid: username,
      csrf: randomBytes(18).toString('base64url'), ep: Number(account.epoch ?? 0),
      exp: atMs + SESSION_TTL_MS,
    };
    if (typeof store.recordStaffSession === 'function') {
      store.recordStaffSession(session.sid, atMs, session.exp);
    }
    const payload = Buffer.from(JSON.stringify(session)).toString('base64url');
    res.append('Set-Cookie', cookie(STAFF_COOKIE, `${payload}.${sign(payload, staffKey)}`, Math.floor(SESSION_TTL_MS / 1000)));
    return session;
  }

  // One signed-claim helper for both the second-factor challenge and the pre-session enrollment token.
  // The token only carries an id: the server-side row decides single use, the attempt cap and expiry.
  function signStaffClaims(claims) {
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return `${payload}.${sign(payload, mfaChallengeKey)}`;
  }

  function readStaffClaims(raw, purpose) {
    const [payload, signature] = String(raw ?? '').split('.');
    if (!payload || !signature || !sameSecret(signature, sign(payload, mfaChallengeKey))) return null;
    let claims;
    try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
    if (!claims || typeof claims.uid !== 'string' || typeof claims.pid !== 'string'
      || !Number.isFinite(claims.exp) || claims.exp <= now().getTime()) return null;
    if (purpose === 'enroll' ? claims.p !== 'enroll' : claims.p === 'enroll') return null;
    const account = resolveStaff(claims.uid);
    if (!account || account.disabled || account.pharmacyId !== claims.pid) return null;
    if (Number(claims.ep) !== Number(account.epoch ?? 0)) return null;
    return { claims, account };
  }

  const CHALLENGE_STATE = (token) => createHash('sha256').update(String(token)).digest('hex');

  function mfaChallengeToken(username, account) {
    const id = randomBytes(16).toString('hex');
    const token = signStaffClaims({
      uid: username, pid: account.pharmacyId, ep: Number(account.epoch ?? 0),
      exp: now().getTime() + MFA_CHALLENGE_TTL_MS, jti: id,
    });
    if (typeof store.insertMfaChallenge === 'function') {
      store.insertMfaChallenge({
        id, pharmacyId: account.pharmacyId, username, tokenHash: CHALLENGE_STATE(token), purpose: 'mfa',
        createdAt: now().toISOString(), expiresAt: new Date(now().getTime() + MFA_CHALLENGE_TTL_MS).toISOString(),
      });
    }
    return token;
  }

  function mfaEnrollmentToken(username, account) {
    const id = randomBytes(16).toString('hex');
    const token = signStaffClaims({
      uid: username, pid: account.pharmacyId, ep: Number(account.epoch ?? 0),
      exp: now().getTime() + MFA_CHALLENGE_TTL_MS, jti: id, p: 'enroll',
    });
    if (typeof store.insertMfaChallenge === 'function') {
      store.insertMfaChallenge({
        id, pharmacyId: account.pharmacyId, username, tokenHash: CHALLENGE_STATE(token), purpose: 'enroll',
        createdAt: now().toISOString(), expiresAt: new Date(now().getTime() + MFA_CHALLENGE_TTL_MS).toISOString(),
      });
    }
    return token;
  }

  function readMfaChallenge(req) {
    const body = isObject(req.body) ? req.body : {};
    const raw = typeof body.challengeToken === 'string' ? body.challengeToken : '';
    const parsed = readStaffClaims(raw, 'mfa');
    if (!parsed) return null;
    const tokenHash = CHALLENGE_STATE(raw);
    if (typeof store.findMfaChallenge === 'function') {
      const record = store.findMfaChallenge(tokenHash);
      if (!record || (record.purpose && record.purpose !== 'mfa')
        || record.used_at || String(record.expires_at) <= now().toISOString()) return null;
      if (Number(record.attempts) >= Number(record.max_attempts)) return { locked: true };
    }
    return { ...parsed, tokenHash, code: typeof body.code === 'string' ? body.code : '' };
  }

  function readMfaEnrollment(req) {
    const body = isObject(req.body) ? req.body : {};
    const raw = typeof body.enrollmentToken === 'string' ? body.enrollmentToken : '';
    const parsed = readStaffClaims(raw, 'enroll');
    if (!parsed) return null;
    const tokenHash = CHALLENGE_STATE(raw);
    if (typeof store.findMfaChallenge === 'function') {
      const record = store.findMfaChallenge(tokenHash);
      if (!record || (record.purpose && record.purpose !== 'enroll')
        || record.used_at || String(record.expires_at) <= now().toISOString()) return null;
      if (Number(record.attempts) >= Number(record.max_attempts)) return { locked: true };
    }
    return { ...parsed, tokenHash, code: typeof body.code === 'string' ? body.code : '' };
  }

  router.post('/api/staff/login', async (req, res, next) => {
    try {
      if (rateLimited(req, res, 'staff-login', loginLimit)) return;
      if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
      const body = isObject(req.body) ? req.body : {};
      // Usernames are case-insensitive like the source service; the tenant is never taken from input.
      const entered = typeof body.username === 'string' ? body.username.trim() : '';
      const username = Object.hasOwn(staffAccounts, entered) ? entered : entered.toLowerCase();
      if (username && rateLimited(req, res, 'staff-login-acct', loginLimit, { key: username })) return;
      const account = username ? resolveStaff(username) : null;
      const valid = account
        ? (typeof staffAuth.verifyAccountAsync === 'function'
          ? await staffAuth.verifyAccountAsync(account, body.password)
          : staffAuth.verifyAccount(account, body.password))
        : (typeof staffAuth.verifyAccountAsync === 'function'
          ? await staffAuth.verifyAccountAsync(null, body.password)
          : (typeof staffVerifyMiss === 'function' ? staffVerifyMiss(body.password) : false));
      if (!account || account.disabled || !valid) {
        return json(res, 401, { ok: false, code: 'invalid-credentials' });
      }
      // A second factor is required when the account enrolled one, or when the deployment's policy asks
      // for it. The password alone then yields a short-lived claim, never a session cookie.
      const mfa = staffAuth.mfaState(username);
      if (mfa?.enabled || mfaRequired) {
        if (!mfa?.enabled) {
          // Not enrolled while the policy demands a factor: the password is proven, so the account may
          // enroll here rather than being locked out (even if an earlier setup was abandoned).
          return json(res, 200, {
            ok: true,
            mfaEnrollmentRequired: true,
            enrollmentToken: mfaEnrollmentToken(username, account),
            username,
          });
        }
        return json(res, 200, {
          ok: true, mfaRequired: true, challengeToken: mfaChallengeToken(username, account), username,
        });
      }
      const session = issueStaffSession({ res, account, username });
      json(res, 200, {
        ok: true, csrf: session.csrf, pharmacyId: session.pid, username,
        pharmacyName: account.pharmacyName ?? null,
        role: account.role ?? null, mfaEnabled: false,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/api/staff/mfa/verify', (req, res) => {
    if (rateLimited(req, res, 'staff-mfa', loginLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    if (!staffAuth) return json(res, 409, { ok: false, code: 'mfa-unavailable' });
    const challenge = readMfaChallenge(req);
    // One bounded answer for a bad, expired, replayed or locked challenge: no account state disclosure.
    if (!challenge) return json(res, 401, { ok: false, code: 'mfa-invalid' });
    if (challenge.locked) return json(res, 429, { ok: false, code: 'mfa-challenge-locked' });
    if (rateLimited(req, res, 'staff-mfa-acct', Math.max(loginLimit, 12), { key: challenge.claims.uid, windowMs: 15 * 60_000 })) return;
    const verified = staffAuth.verifyMfa({ username: challenge.claims.uid, code: challenge.code });
    if (!verified.ok) {
      if (typeof store.failMfaChallenge === 'function') {
        const state = store.failMfaChallenge({ tokenHash: challenge.tokenHash, at: now().toISOString() });
        if (state.locked) return json(res, 429, { ok: false, code: 'mfa-challenge-locked' });
      }
      return json(res, verified.code === 'mfa-replay' ? 409 : 401, verified);
    }
    // The token is single use: a second request with the same token (even with another valid factor)
    // must not open a second session.
    if (typeof store.consumeMfaChallenge === 'function'
      && !store.consumeMfaChallenge({ tokenHash: challenge.tokenHash, purpose: 'mfa', at: now().toISOString() })) {
      return json(res, 401, { ok: false, code: 'mfa-invalid' });
    }
    const { account } = challenge;
    const session = issueStaffSession({ res, account, username: challenge.claims.uid });
    json(res, 200, {
      ok: true, csrf: session.csrf, pharmacyId: session.pid, username: challenge.claims.uid,
      pharmacyName: account.pharmacyName ?? null, role: account.role ?? null,
      mfaEnabled: true, method: verified.method,
    });
  });

  // Pre-session enrollment: proven password, no session yet. The secret and its one-time backup codes
  // are shown once; enabling verifies a code, burns the single-use enrollment token, and issues the session.
  router.post('/api/staff/mfa/enroll', (req, res) => {
    if (rateLimited(req, res, 'staff-mfa', loginLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    if (!staffAuth) return json(res, 409, { ok: false, code: 'mfa-unavailable' });
    const body = isObject(req.body) ? req.body : {};
    const parsed = readStaffClaims(body.enrollmentToken, 'enroll');
    if (!parsed) return json(res, 401, { ok: false, code: 'mfa-invalid' });
    const state = staffAuth.mfaState(parsed.claims.uid);
    if (!state || state.enabled) return json(res, 409, { ok: false, code: 'mfa-already-enabled' });
    const enrollment = readMfaEnrollment(req);
    if (!enrollment) return json(res, 401, { ok: false, code: 'mfa-invalid' });
    if (enrollment.locked) return json(res, 429, { ok: false, code: 'mfa-challenge-locked' });
    const result = staffAuth.beginMfaSetup({ username: enrollment.claims.uid });
    if (!result.ok) return json(res, statusFor(result), result);
    return json(res, 200, { ok: true, ...result, qrSvg: qrSvg(result.otpauth) });
  });

  router.post('/api/staff/mfa/enroll/enable', (req, res) => {
    if (rateLimited(req, res, 'staff-mfa', loginLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    if (!staffAuth) return json(res, 409, { ok: false, code: 'mfa-unavailable' });
    const body = isObject(req.body) ? req.body : {};
    const parsed = readStaffClaims(body.enrollmentToken, 'enroll');
    if (!parsed) return json(res, 401, { ok: false, code: 'mfa-invalid' });
    const state = staffAuth.mfaState(parsed.claims.uid);
    if (state?.enabled) return json(res, 409, { ok: false, code: 'mfa-already-enabled' });
    const enrollment = readMfaEnrollment(req);
    if (!enrollment) return json(res, 401, { ok: false, code: 'mfa-invalid' });
    if (enrollment.locked) return json(res, 429, { ok: false, code: 'mfa-challenge-locked' });
    if (rateLimited(req, res, 'staff-mfa-acct', Math.max(loginLimit, 12), { key: enrollment.claims.uid, windowMs: 15 * 60_000 })) return;
    if (!state?.secret) return json(res, 409, { ok: false, code: 'mfa-not-enrolled' });
    const enabled = staffAuth.enableMfa({
      username: enrollment.claims.uid, code: enrollment.code,
    });
    if (!enabled.ok) {
      if (typeof store.failMfaChallenge === 'function') {
        const failState = store.failMfaChallenge({ tokenHash: enrollment.tokenHash, at: now().toISOString() });
        if (failState.locked) return json(res, 429, { ok: false, code: 'mfa-challenge-locked' });
      }
      return json(res, statusFor(enabled), enabled);
    }
    if (typeof store.consumeMfaChallenge === 'function'
      && !store.consumeMfaChallenge({ tokenHash: enrollment.tokenHash, purpose: 'enroll', at: now().toISOString() })) {
      return json(res, 401, { ok: false, code: 'mfa-invalid' });
    }
    const account = resolveStaff(enrollment.claims.uid);
    if (!account) return json(res, 401, { ok: false, code: 'unauthenticated' });
    const session = issueStaffSession({ res, account, username: enrollment.claims.uid });
    return json(res, 200, {
      ok: true, csrf: session.csrf, pharmacyId: session.pid, username: enrollment.claims.uid,
      pharmacyName: account.pharmacyName ?? null, role: account.role ?? null, mfaEnabled: true,
    });
  });

  // Enrollment from an authenticated session (self-service) is refused while a factor is active: the
  // only way to replace it is disable-then-setup with its own proof.
  router.post('/api/staff/mfa/setup', staffWrite((session) => {
    if (!staffAuth) return { ok: false, code: 'mfa-unavailable' };
    if (staffAuth.mfaState(session.uid)?.enabled) return { ok: false, code: 'mfa-already-enabled' };
    const result = staffAuth.beginMfaSetup({ username: session.uid });
    if (!result.ok) return result;
    return { ...result, qrSvg: qrSvg(result.otpauth) };
  }, { audit: 'mfa-setup' }));

  router.post('/api/staff/mfa/enable', staffWrite((session, _req, body) => (
    staffAuth ? staffAuth.enableMfa({ username: session.uid, code: body.code }) : { ok: false, code: 'mfa-unavailable' }
  ), { audit: 'mfa-enable' }));

  router.post('/api/staff/mfa/disable', staffWrite((session, _req, body) => {
    // A deployment that requires a second factor cannot have one account turn it off.
    if (mfaRequired) return { ok: false, code: 'mfa-required' };
    return staffAuth
      ? staffAuth.disableMfa({ username: session.uid, password: body.password, code: body.code })
      : { ok: false, code: 'mfa-unavailable' };
  }, { audit: 'mfa-disable' }));

  router.post('/api/staff/logout', (req, res) => {
    if (rateLimited(req, res, 'staff', staffLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!sameSecret(req.headers['x-consultation-csrf'], session.csrf)) return json(res, 403, { ok: false, code: 'csrf-refused' });
    store.revokeStaffSession(session.sid, now().toISOString());
    res.append('Set-Cookie', cookie(STAFF_COOKIE, '', 0));
    json(res, 200, { ok: true });
  });

  router.get('/api/staff/session', (req, res) => {
    if (rateLimited(req, res, 'staff', staffLimit)) return;
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    json(res, 200, {
      ok: true, csrf: session.csrf, pharmacyId: session.pid, username: session.uid,
      pharmacyName: resolveStaff(session.uid)?.pharmacyName ?? null,
      role: resolveStaff(session.uid)?.role ?? null,
      // Whether this account has a second factor. A deployment without the local authority has none.
      mfaEnabled: Boolean(staffAuth ? staffAuth.mfaState(session.uid)?.enabled : false),
      mfaRequired: mfaRequired === true,
    });
  });

  // Forgotten password: a pharmacist authorizes one single-use expiring code for another staff
  // member of the same pharmacy; the recipient chooses the new password. There is no mailer and no
  // central reset endpoint, and the UI says to contact the pharmacy administrator.
  router.post('/api/staff/password-resets', (req, res) => {
    if (rateLimited(req, res, 'staff-reset-issue', backupLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!sameSecret(req.headers['x-consultation-csrf'], session.csrf)) return json(res, 403, { ok: false, code: 'csrf-refused' });
    if (!staffAuth) return json(res, 409, { ok: false, code: 'reset-unavailable' });
    if (strictRoles && !isPharmacist(session)) return json(res, 403, { ok: false, code: 'role-unverified' });
    const body = isObject(req.body) ? req.body : {};
    const result = staffAuth.issueReset({ actor: session.uid, target: body.username });
    json(res, result.ok ? 200 : (result.code === 'reset-refused' ? 403 : 400), result);
  });

  router.post('/api/staff/password-resets/redeem', (req, res) => {
    if (rateLimited(req, res, 'staff-reset-redeem', loginLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    if (!staffAuth) return json(res, 409, { ok: false, code: 'reset-unavailable' });
    const body = isObject(req.body) ? req.body : {};
    const result = staffAuth.redeemReset({ token: body.token, password: body.password });
    // One bounded answer for a bad, used or expired code: no account or state disclosure.
    json(res, statusFor(result), result);
  });

  // Own-password change. The current password is verified, the new one is bounded, and a refreshed
  // session cookie keeps this browser signed in while every earlier cookie fails the new epoch.
  router.post('/api/staff/password-change', (req, res) => {
    if (rateLimited(req, res, 'staff-password-change', backupLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!sameSecret(req.headers['x-consultation-csrf'], session.csrf)) return json(res, 403, { ok: false, code: 'csrf-refused' });
    if (!staffAuth) return json(res, 409, { ok: false, code: 'reset-unavailable' });
    const body = isObject(req.body) ? req.body : {};
    const result = staffAuth.changeOwnPassword({
      username: session.uid, currentPassword: body.currentPassword, newPassword: body.newPassword,
    });
    if (!result.ok) return json(res, statusFor(result), result);
    const account = resolveStaff(session.uid);
    if (!account) return json(res, 401, { ok: false, code: 'unauthenticated' });
    const fresh = issueStaffSession({ res, account, username: account.username });
    store.revokeStaffSession(session.sid, now().toISOString());
    json(res, 200, { ok: true, csrf: fresh.csrf, username: fresh.uid, role: account.role ?? null });
  });

  router.get('/api/staff/accounts', (req, res) => {
    if (rateLimited(req, res, 'staff', staffLimit)) return;
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    const account = resolveStaff(session.uid);
    if (!staffAuth || account?.role !== 'pharmacist') return json(res, 403, { ok: false, code: 'role-unverified' });
    json(res, 200, { ok: true, accounts: staffAuth.listAccounts(session.pid) });
  });

  router.post('/api/staff/accounts/:username', (req, res) => {
    if (rateLimited(req, res, 'staff', staffLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!sameSecret(req.headers['x-consultation-csrf'], session.csrf)) return json(res, 403, { ok: false, code: 'csrf-refused' });
    if (!staffAuth) return json(res, 409, { ok: false, code: 'reset-unavailable' });
    if (!isPharmacist(session)) return json(res, 403, { ok: false, code: 'role-unverified' });
    const body = isObject(req.body) ? req.body : {};
    const result = staffAuth.setDisabled({
      actor: session.uid, target: req.params.username, disabled: body.disabled === true,
    });
    json(res, result.ok ? 200 : (result.code === 'last-pharmacist-required' ? 409 : 403), result);
  });

  // One local account in this pharmacy, created by a pharmacist. The username is stored lowercase and
  // is globally unique among imported and local accounts; the password is stored one-way only.
  router.post('/api/staff/accounts', (req, res) => {
    if (rateLimited(req, res, 'staff', staffLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!sameSecret(req.headers['x-consultation-csrf'], session.csrf)) return json(res, 403, { ok: false, code: 'csrf-refused' });
    if (!staffAuth) return json(res, 409, { ok: false, code: 'reset-unavailable' });
    if (!isPharmacist(session)) return json(res, 403, { ok: false, code: 'role-unverified' });
    const body = isObject(req.body) ? req.body : {};
    const result = staffAuth.createAccount({
      actor: session.uid, username: body.username, role: body.role, password: body.password,
    });
    json(res, statusFor(result), result);
  });

  // Role succession: a pharmacist appoints a technician or another pharmacist of the same pharmacy.
  // The last enabled pharmacist can never be demoted.
  router.post('/api/staff/accounts/:username/role', (req, res) => {
    if (rateLimited(req, res, 'staff', staffLimit)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!sameSecret(req.headers['x-consultation-csrf'], session.csrf)) return json(res, 403, { ok: false, code: 'csrf-refused' });
    if (!staffAuth) return json(res, 409, { ok: false, code: 'reset-unavailable' });
    if (!isPharmacist(session)) return json(res, 403, { ok: false, code: 'role-unverified' });
    const body = isObject(req.body) ? req.body : {};
    const result = staffAuth.setRole({ actor: session.uid, target: req.params.username, role: body.role });
    json(res, statusFor(result), result);
  });

  // Redacted local authentication audit for this pharmacy: action, account and actor only. It never
  // contains a password, a reset code, a recovery credential or a clinical payload.
  router.get('/api/staff/audit', (req, res) => {
    if (rateLimited(req, res, 'staff', staffLimit)) return;
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!staffAuth || !isPharmacist(session)) return json(res, 403, { ok: false, code: 'role-unverified' });
    json(res, 200, { ok: true, audit: store.listStaffAuthAudit(session.pid) });
  });

  // The clinical access/disclosure log, pharmacist-only. The chain is recomputed on every read, so a
  // modified or deleted entry is visible instead of being presented as a complete history.
  router.get('/api/staff/clinical-audit', (req, res) => {
    if (rateLimited(req, res, 'staff', staffLimit)) return;
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    if (!isPharmacist(session)) return json(res, 403, { ok: false, code: 'role-unverified' });
    const limit = Number(req.query.limit ?? 50);
    const offset = Number(req.query.offset ?? 0);
    const chain = store.verifyClinicalAuditChain(session.pid);
    json(res, 200, {
      ok: true,
      entries: store.listClinicalAudit({ pharmacyId: session.pid, limit, offset }),
      chainValid: chain.ok,
      total: store.countClinicalAudit(session.pid),
    });
  });

  // The audit action of a staff route is derived from its registered path, not from caller input, so a
  // route cannot be added with the wrong or a client-chosen action.
  const AUDIT_ACTIONS = {
    'GET /api/staff/consultations/:id': 'case-read',
    'GET /api/staff/patients': 'patient-list',
    'GET /api/staff/patients/:patientId': 'patient-dossier',
    'GET /api/staff/consultations/:id/preview': 'preview-read',
    'GET /api/staff/consultations/:id/documents/:docId': 'document-download',
    'POST /api/staff/consultations/:id/notes': 'note-add',
    'POST /api/staff/consultations/:id/complete': 'complete',
    'POST /api/staff/consultations/:id/assign': 'assign',
    'POST /api/staff/consultations/:id/contact-attempt': 'contact-attempt',
    'POST /api/staff/consultations/:id/assist': 'assist',
    'POST /api/staff/cases': 'case-create',
    'POST /api/staff/consultations/:id/labs': 'lab-add',
    'POST /api/staff/consultations/:id/labs/:labId/remove': 'lab-remove',
    'POST /api/staff/consultations/:id/vitals': 'vital-add',
    'POST /api/staff/consultations/:id/vitals/:vitalId/remove': 'vital-remove',
    'POST /api/staff/consultations/:id/documents': 'document-upload',
    'POST /api/staff/consultations/:id/documents/:docId/remove': 'document-remove',
    'POST /api/staff/consultations/:id/clinical-meta': 'clinical-meta-update',
    'POST /api/staff/consultations/:id/next-action': 'next-action-update',
    'POST /api/staff/consultations/:id/worksheet': 'worksheet-save',
    'POST /api/staff/consultations/:id/worksheet/confirm': 'worksheet-confirm',
    'POST /api/staff/consultations/:id/status': 'cancel',
    'POST /api/staff/consultations/:id/review': 'review-attest',
    'POST /api/staff/consultations/:id/assisted-submit': 'assisted-submit',
    'POST /api/staff/consultations/:id/patient': 'patient-associate',
    'POST /api/staff/consultations/:id/patient/split': 'patient-split',
    'POST /api/staff/consultations/:id/hold': 'hold-place',
    'POST /api/staff/holds/:holdId/release': 'hold-release',
    'GET /api/staff/patients/:patientId/export': 'patient-export',
    'POST /api/staff/consultations/:id/correction': 'correction-add',
    'POST /api/staff/patients/:patientId/erase': 'patient-erase',
    'POST /api/staff/retention/preview': 'retention-preview',
    'POST /api/staff/retention/run': 'retention-run',
    'POST /api/staff/retention/policy': 'retention-policy',
    'POST /api/staff/backup/export': 'backup-export',
    'POST /api/staff/backup/restore': 'backup-restore',
  };
  const auditAction = (req) => AUDIT_ACTIONS[`${req.method} ${req.route?.path ?? ''}`] ?? null;

  function staffRead(handler, audit = null, { pharmacist = false } = {}) {
    return (req, res) => {
      if (rateLimited(req, res, 'staff', staffLimit)) return;
      const session = readStaff(req);
      if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
      if (pharmacist && strictRoles && !isPharmacist(session)) {
        const action = audit ?? auditAction(req);
        if (action) recordAccess({ session, ...auditTarget(req, action), outcome: 'refused' });
        return json(res, 403, { ok: false, code: 'role-unverified' });
      }
      const result = handler(session, req);
      const action = audit ?? auditAction(req);
      if (action) recordAccess({ session, ...auditTarget(req, action), outcome: result?.ok ? 'success' : 'refused' });
      json(res, statusFor(result), result);
    };
  }

  // Clinical and administrative authority are separate capabilities. When this deployment has a
  // local account authority, an action listed as pharmacist-only is enforced here on the server:
  // a technician keeps the preparatory workflow and the UI only hides/disables what it cannot do.
  function staffWrite(handler, { pharmacist = false, audit = null } = {}) {
    return (req, res) => {
      if (rateLimited(req, res, 'staff', staffLimit)) return;
      if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
      const session = readStaff(req);
      if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
      if (!sameSecret(req.headers['x-consultation-csrf'], session.csrf)) return json(res, 403, { ok: false, code: 'csrf-refused' });
      if (pharmacist && strictRoles && !isPharmacist(session)) {
        const action = audit ?? auditAction(req);
        if (action) recordAccess({ session, ...auditTarget(req, action), outcome: 'refused' });
        return json(res, 403, { ok: false, code: 'role-unverified' });
      }
      const result = handler(session, req, isObject(req.body) ? req.body : {});
      const action = audit ?? auditAction(req);
      if (action) recordAccess({ session, ...auditTarget(req, action), outcome: result?.ok ? 'success' : 'refused' });
      json(res, statusFor(result), result);
    };
  }

  // Backups are cheap for a pharmacy but not free; a separate small bucket caps accidental loops.
  function staffBackup(handler, options = {}) {
    return (req, res) => {
      if (rateLimited(req, res, 'backup', backupLimit)) return;
      staffWrite(handler, options)(req, res);
    };
  }

  router.get('/api/staff/backup/status', staffRead(() => service.backupStatus()));
  router.post('/api/staff/backup/export', staffBackup((session) => service.createBackup({ pharmacyId: session.pid }), { pharmacist: true }));
  // The envelope parser is mounted here with the larger upload bound; the global JSON parser skips
  // this path so a restore is not rejected at 64 KiB.
  router.post('/api/staff/backup/restore',
    express.json({ limit: '6mb', strict: true, type: 'application/json' }),
    staffBackup((session, _req, body) => service.restoreBackup({
      pharmacyId: session.pid, envelope: body.envelope, confirm: body.confirm === true,
      preview: body.preview === true,
    }), { pharmacist: true }));

  router.get('/api/staff/queue', staffRead((session, req) => {
    const statuses = String(req.query.status || '').split(',').map((value) => value.trim()).filter((value) => STATUS_SET.has(value));
    return service.staffQueue({
      pharmacyId: session.pid, statuses,
      followUp: req.query.followUp === '1' || req.query.followUp === 'true',
      kind: typeof req.query.kind === 'string' ? req.query.kind : null,
      channel: typeof req.query.channel === 'string' ? req.query.channel : null,
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });
  }));

  router.get('/api/staff/consultations/:id', staffRead((session, req) => service.staffCase({
    pharmacyId: session.pid, consultationId: req.params.id,
  })));

  router.post('/api/staff/consultations/:id/notes', staffWrite((session, req, body) => service.staffAddNote({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid, body: body.body,
  })));

  router.post('/api/staff/consultations/:id/complete', staffWrite((session, req, body) => service.staffComplete({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
    note: body.note, followUp: body.followUp === true, closureKind: body.closureKind,
  }), { pharmacist: true }));

  // Explicit responsible-pharmacist acknowledgement (distinct from reading the notification).
  router.post('/api/staff/consultations/:id/assign', staffWrite((session, req) => service.staffAssign({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
  })));

  // A recorded contact attempt. The outcome and note are staff-private; the patient tracking page only
  // receives the attempt count and the last outcome.
  router.post('/api/staff/consultations/:id/contact-attempt', staffWrite((session, req, body) => service.staffContactAttempt({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
    outcome: body.outcome, note: body.note,
  })));

  // ---- new-Rx case, technician assistance, laboratories, pharmacist review ----
  // A staff amendment is a different operation from the patient's save: it is authorised by the
  // staff session, attributed to the staff username, and keeps the original submission intact.
  router.post('/api/staff/consultations/:id/assist', staffWrite((session, req, body) => service.staffAssist({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
    revision: body.revision, publicAnswers: body.publicAnswers, privateAnswers: body.privateAnswers,
    operationId: body.operationId, finalComment: body.finalComment,
  })));
  router.post('/api/staff/cases', staffWrite((session, _req, body) => service.staffCreateCase({
    pharmacyId: session.pid, staffUser: session.uid, locale: body.locale,
    kind: body.kind, channel: body.channel, urgency: body.urgency, publicAnswers: body.publicAnswers,
    privateAnswers: body.privateAnswers, blockId: body.blockId, startsAt: body.startsAt, consent: body.consent,
  })));

  router.get('/api/staff/opening-hours', staffRead((session) => service.staffGetOpeningHours({
    pharmacyId: session.pid,
  })));

  router.post('/api/staff/opening-hours', staffWrite((session, _req, body) => service.staffSetOpeningHours({
    pharmacyId: session.pid, hours: body.openingHours ?? body.hours ?? body,
  }), { pharmacist: true }));

  router.post('/api/staff/consultations/:id/progress', staffWrite((session, req, body) => service.staffUpdateProgressStep({
    pharmacyId: session.pid, consultationId: req.params.id, step: body.step, done: body.done,
  })));

  router.post('/api/staff/consultations/:id/urgency', staffWrite((session, req, body) => service.staffSetUrgency({
    pharmacyId: session.pid, consultationId: req.params.id, urgency: body.urgency,
  })));

  router.post('/api/staff/follow-ups', staffWrite((session, _req, body) => service.staffCreateStandaloneFollowUp({
    pharmacyId: session.pid, staffUser: session.uid, locale: body.locale,
    firstName: body.firstName, lastName: body.lastName, phone: body.phone, ramq: body.ramq,
    rxNumber: body.rxNumber, rxRef: body.rxRef, actType: body.actType,
    firstDueOn: body.firstDueOn, intervalDays: body.intervalDays, plannedCount: body.plannedCount,
    urgency: body.urgency, initials: body.initials, note: body.note, scheduledAt: body.scheduledAt,
  })));

  // The complete pharmacy-software copy and the de-identified copy are computed from the same server
  // state, so a browser cannot assemble a "de-identified" text that still carries an identifier.
  router.get('/api/staff/consultations/:id/preview', staffRead((session, req) => service.staffPreview({
    pharmacyId: session.pid, consultationId: req.params.id,
  })));

  router.get('/api/staff/consultations/:id/documents/:docId', (req, res) => {
    if (rateLimited(req, res, 'staff', staffLimit)) return;
    const session = readStaff(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    const result = service.staffGetDocument({
      pharmacyId: session.pid, consultationId: req.params.id, documentId: req.params.docId,
    });
    recordAccess({
      session, ...auditTarget(req, 'document-download'),
      outcome: result.ok ? 'success' : 'refused',
    });
    if (!result.ok) return json(res, statusFor(result), result);
    const { document } = result;
    const bytes = Buffer.from(document.dataBase64, 'base64');
    const ascii = document.filename.replace(/[^\x20-\x7e]/gu, '_').replace(/["\\]/gu, '_');
    // Always an attachment, never an inline render: a stored HTML-looking text file cannot become a
    // same-origin document. The bytes are the validated bytes from the store.
    res.set({
      ...HEADERS, 'cache-control': 'no-store', 'content-type': document.mimeType,
      'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(document.filename)}`,
      'content-length': String(bytes.length),
    }).status(200).send(bytes);
  });

  router.post('/api/staff/consultations/:id/labs', staffWrite((session, req, body) => service.staffAddLab({
    pharmacyId: session.pid, consultationId: req.params.id, actor: session.uid,
    analyte: body.analyte, value: body.value, unit: body.unit, collectedOn: body.collectedOn,
    referenceRange: body.referenceRange, source: body.source, availability: body.availability,
    note: body.note,
  })));

  router.post('/api/staff/consultations/:id/labs/:labId/remove', staffWrite((session, req) => service.staffRemoveLab({
    pharmacyId: session.pid, consultationId: req.params.id, labId: req.params.labId,
  })));

  // ---- vital signs, bounded documents, channel/consent/assessment ----
  router.post('/api/staff/consultations/:id/vitals', staffWrite((session, req, body) => service.staffAddVital({
    pharmacyId: session.pid, consultationId: req.params.id, actor: session.uid,
    kind: body.kind, measuredOn: body.measuredOn, sbp: body.sbp, dbp: body.dbp, pulse: body.pulse,
    glycemia: body.glycemia, note: body.note,
  })));

  router.post('/api/staff/consultations/:id/vitals/:vitalId/remove', staffWrite((session, req) => service.staffRemoveVital({
    pharmacyId: session.pid, consultationId: req.params.id, vitalId: req.params.vitalId,
  })));

  // 3 MiB of JSON is the ceiling: a 2 MiB file is ~2.8 MiB once base64-encoded, and the decoded size
  // is checked again against the per-file bound.
  router.post('/api/staff/consultations/:id/documents',
    express.json({ limit: '3mb', strict: true, type: 'application/json' }),
    staffWrite((session, req, body) => service.staffAddDocument({
      pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
      filename: body.filename, mimeType: body.mimeType, dataBase64: body.dataBase64,
      contextNote: body.contextNote,
    })));

  router.post('/api/staff/consultations/:id/documents/:docId/remove', staffWrite((session, req) => service.staffRemoveDocument({
    pharmacyId: session.pid, consultationId: req.params.id, documentId: req.params.docId,
  })));

  router.post('/api/staff/consultations/:id/clinical-meta', staffWrite((session, req, body) => service.staffUpdateClinicalMeta({
    pharmacyId: session.pid, consultationId: req.params.id,
    clinicalMeta: body.clinicalMeta, consent: body.consent, channel: body.channel,
  })));

  router.post('/api/staff/consultations/:id/next-action', staffWrite((session, req, body) => service.staffSetNextAction({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
    role: resolveStaff(session.uid)?.role ?? null, nextAction: body.nextAction,
  }), { pharmacist: true }));

  router.post('/api/staff/consultations/:id/worksheet', staffWrite((session, req, body) => service.saveWorksheet({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
    role: resolveStaff(session.uid)?.role ?? null, patch: body,
  })));

  router.post('/api/staff/consultations/:id/worksheet/confirm', staffWrite((session, req, body) => service.confirmWorksheet({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
    role: resolveStaff(session.uid)?.role ?? null, patch: body,
  }), { pharmacist: true }));

  // Only an explicit cancellation of a confirmed encounter is supported here; every other state has
  // its own audited route, so a generic status write cannot skip a transition.
  router.post('/api/staff/consultations/:id/status', staffWrite((session, req, body) => service.staffSetStatus({
    pharmacyId: session.pid, consultationId: req.params.id, status: body.status,
  }), { pharmacist: true }));

  // ---- patient dossiers (one tenant) ----
  router.get('/api/staff/patients', staffRead((session, req) => service.staffPatientList({
    pharmacyId: session.pid, q: typeof req.query.q === 'string' ? req.query.q : '',
  })));

  router.get('/api/staff/patients/:patientId', staffRead((session, req) => service.staffPatientDossier({
    pharmacyId: session.pid, patientId: req.params.patientId,
  })));

  // A dossier association is an explicit staff decision; the route cannot merge across tenants and
  // matches identity fields are never used to group automatically.
  router.post('/api/staff/consultations/:id/patient', staffWrite((session, req, body) => service.staffAssociatePatient({
    pharmacyId: session.pid, consultationId: req.params.id, patientId: body.patientId,
  })));

  // Undo an automatic same-RAMQ association: this case returns to its own dossier. Staff-only, same
  // tenant, and it never touches another case.
  router.post('/api/staff/consultations/:id/patient/split', staffWrite((session, req) => service.staffSplitPatient({
    pharmacyId: session.pid, consultationId: req.params.id,
  })));

  // ---- legal holds, patient rights and retention (pharmacist-only) ----
  // A hold freezes retention and erasure for the case (and its dossier); erasure is refused while one is
  // active. Every action is recorded in the clinical access audit by the routes above.
  router.post('/api/staff/consultations/:id/hold', staffWrite((session, req, body) => service.staffPlaceHold({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid, reason: body.reason,
  }), { pharmacist: true }));

  router.post('/api/staff/holds/:holdId/release', staffWrite((session, req) => service.staffReleaseHold({
    pharmacyId: session.pid, holdId: req.params.holdId, staffUser: session.uid,
  }), { pharmacist: true }));

  router.get('/api/staff/holds', staffRead((session, req) => service.staffListHolds({
    pharmacyId: session.pid,
    patientId: typeof req.query.patientId === 'string' ? req.query.patientId : null,
    consultationId: typeof req.query.consultationId === 'string' ? req.query.consultationId : null,
  }), 'hold-list'));

  // Access/portability export: the dossier as structured JSON plus a readable text summary.
  router.get('/api/staff/patients/:patientId/export', staffRead((session, req) => service.staffExportPatient({
    pharmacyId: session.pid, patientId: req.params.patientId,
  }), 'patient-export', { pharmacist: true }));

  // A patient-requested correction is an annotation; the original submission is never overwritten.
  router.post('/api/staff/consultations/:id/correction', staffWrite((session, req, body) => service.staffCorrection({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid, note: body.note,
  }), { pharmacist: true }));

  // Lawful erasure requires an explicit confirm. A legal hold answers 409 without touching a row.
  router.post('/api/staff/patients/:patientId/erase', staffWrite((session, req, body) => service.staffErasePatient({
    pharmacyId: session.pid, patientId: req.params.patientId, confirm: body.confirm === true,
  }), { pharmacist: true }));

  router.post('/api/staff/retention/preview', staffWrite((session) => service.staffRetentionPreview({
    pharmacyId: session.pid,
  }), { pharmacist: true }));

  router.post('/api/staff/retention/policy', staffWrite((session, _req, body) => service.staffSetRetention({
    pharmacyId: session.pid, clinicalRetentionDays: body.clinicalRetentionDays,
  }), { pharmacist: true }));

  router.post('/api/staff/retention/run', staffWrite((session, _req, body) => service.staffRetentionRun({
    pharmacyId: session.pid, staffUser: session.uid, confirm: body.confirm === true,
  }), { pharmacist: true }));

  // The clinical role is never taken from the request: it comes from the protected staff mapping,
  // resolved through the same local authority every other route uses.
  router.post('/api/staff/consultations/:id/review', staffWrite((session, req) => service.staffAttestReview({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
    role: resolveStaff(session.uid)?.role ?? null,
  }), { pharmacist: true }));

  // A patient unable to use the QR form is served by an authenticated staff member who enters the
  // answers with them and records their consent. The actor is the session identity, never a body field.
  router.post('/api/staff/consultations/:id/assisted-submit', staffWrite((session, req, body) => service.staffAssistedSubmit({
    pharmacyId: session.pid, staffUser: session.uid, consultationId: req.params.id,
    revision: body.revision, publicAnswers: body.publicAnswers, privateAnswers: body.privateAnswers,
    operationId: body.operationId, consentDetails: body.consentDetails,
  })));

  // ---- follow-up children ----
  router.post('/api/staff/consultations/:id/follow-ups', staffWrite((session, req, body) => service.staffCreateFollowUp({
    pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
    dueOn: body.dueOn, priority: body.priority, note: body.note,
  })));

  router.post('/api/staff/follow-ups/:id/update', staffWrite((session, req, body) => service.staffUpdateFollowUp({
    pharmacyId: session.pid, followUpId: req.params.id, revision: body.revision,
    dueOn: body.dueOn, priority: body.priority, note: body.note,
  })));

  router.post('/api/staff/follow-ups/:id/complete', staffWrite((session, req, body) => service.staffCompleteFollowUp({
    pharmacyId: session.pid, followUpId: req.params.id, revision: body.revision, note: body.note,
  }), { pharmacist: true }));

  router.post('/api/staff/follow-ups/:id/cancel', staffWrite((session, req, body) => service.staffCancelFollowUp({
    pharmacyId: session.pid, followUpId: req.params.id, revision: body.revision,
  }), { pharmacist: true }));

  router.post('/api/staff/follow-ups/:id/book', staffWrite((session, req, body) => service.staffBookFollowUp({
    pharmacyId: session.pid, staffUser: session.uid, followUpId: req.params.id,
    blockId: body.blockId, startsAt: body.startsAt,
  })));

  router.post('/api/staff/consultations/:id/book', staffWrite((session, req, body) => service.staffBookConsultation({
    pharmacyId: session.pid, staffUser: session.uid, consultationId: req.params.id,
    blockId: body.blockId, startsAt: body.startsAt,
  })));

  // ---- QR invitation for a staff-created new-Rx case ----
  // The link carries the token in the fragment, so neither the server route nor its logs see it.
  router.post('/api/staff/consultations/:id/invitations', staffWrite((session, req) => {
    const result = service.staffCreateInvitation({
      pharmacyId: session.pid, consultationId: req.params.id, staffUser: session.uid,
    });
    if (!result.ok) return result;
    const url = `${origin}/consultation/invitation#${result.token}`;
    return { ...result, path: `/consultation/invitation#${result.token}`, url, qrSvg: qrSvg(url) };
  }));

  router.post('/api/staff/consultations/:id/invitations/revoke', staffWrite((session, req) => service.staffRevokeInvitation({
    pharmacyId: session.pid, consultationId: req.params.id,
  })));

  // Local equivalents of the central profile and reporting operations. A deployment without the
  // relay keeps a read-only profile and still gets local workflow reports.
  if (profile) {
    router.get('/api/staff/profile', staffRead((session) => profile.get(session)));
    router.post('/api/staff/profile', staffWrite((session, _req, body) => profile.update(session, body.profile), { pharmacist: true }));
  }
  if (analytics) {
    router.get('/api/staff/analytics', staffRead((session, req) => analytics.report(session, {
      day: typeof req.query.day === 'string' ? req.query.day : null,
      from: req.query.from, to: req.query.to,
    })));
    router.post('/api/staff/analytics/export', staffWrite((session, _req, body) => analytics.export(session, body), { pharmacist: true }));
  }

  // Accountless public intake: staff can see the bounded list of open/submitted temporary forms and
  // perform the only allowed interventions (explicit extension with a fresh capability, revocation, or
  // a new read-only tracking link). No answers are exposed here; assistance on the clinical case
  // happens after submission through the normal staff case view.
  if (intake) {
    router.get('/api/staff/intake/cases', staffRead((session) => intake.staffList({ pharmacyId: session.pid })));
    router.post('/api/staff/intake/cases/:caseId/extend', staffWrite((session, req, body) => intake.staffExtend({
      pharmacyId: session.pid, caseId: req.params.caseId, ttlMs: body.ttlMs,
    })));
    router.post('/api/staff/intake/cases/:caseId/revoke', staffWrite((session, req) => intake.staffRevoke({
      pharmacyId: session.pid, caseId: req.params.caseId,
    })));
    router.post('/api/staff/intake/cases/:caseId/tracking', staffWrite((session, req) => intake.staffReissueTracking({
      pharmacyId: session.pid, caseId: req.params.caseId,
    })));
  }

  router.get('/api/staff/notifications/count', staffRead((session) => service.notificationCount({ pharmacyId: session.pid })));
  router.get('/api/staff/notifications', staffRead((session) => ({ ok: true, notifications: store.listNotifications(session.pid) })));
  router.post('/api/staff/notifications/read', staffWrite((session, req, body) => service.markNotificationsRead({
    pharmacyId: session.pid, consultationId: body.consultationId,
  })));

  // ---- callback calendar ----
  // A block id is never enough on its own: every handler re-derives the pharmacy or the account from
  // the session, and the service re-checks that the block, the consultation and the caller agree.
  router.get('/api/calendar/patient/blocks', (req, res) => {
    if (rateLimited(req, res, 'patient', patientLimit)) return;
    const session = authenticatedPatient(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    const result = service.patientCalendar({
      accountId: session.account.id, consultationId: String(req.query.consultationId || ''),
    });
    json(res, statusFor(result), result);
  });

  router.post('/api/calendar/patient/blocks/:id/hold', patientWrite(({ account, body, req }) => service.patientHoldBlock({
    accountId: account.id, consultationId: body.consultationId, blockId: req.params.id,
  })));

  router.post('/api/calendar/patient/blocks/:id/confirm', patientWrite(({ account, body, req }) => service.patientConfirmBlock({
    accountId: account.id, consultationId: body.consultationId, blockId: req.params.id,
  })));

  router.post('/api/calendar/patient/consultations/:id/cancel', patientWrite(({ account, req }) => service.patientCancelBooking({
    accountId: account.id, consultationId: req.params.id,
  })));

  router.get('/api/calendar/patient/notifications', (req, res) => {
    if (rateLimited(req, res, 'patient', patientLimit)) return;
    const session = authenticatedPatient(req);
    if (!session) return json(res, 401, { ok: false, code: 'unauthenticated' });
    const result = service.patientNotifications({ accountId: session.account.id });
    json(res, statusFor(result), result);
  });

  router.post('/api/calendar/patient/notifications/read', patientWrite(({ account }) => (
    service.markPatientNotificationsRead({ accountId: account.id })
  )));

  router.get('/api/calendar/staff/blocks', staffRead((session, req) => service.staffBlocks({
    pharmacyId: session.pid, from: Number(req.query.from) || undefined, to: Number(req.query.to) || undefined,
  })));

  // Per-day appointment badges for the interactive month calendar.
  router.get('/api/calendar/staff/month', staffRead((session, req) => service.staffMonthCalendar({
    pharmacyId: session.pid, month: typeof req.query.month === 'string' ? req.query.month : '',
  })));

  router.post('/api/calendar/staff/blocks', staffWrite((session, req, body) => service.staffCreateBlocks({
    pharmacyId: session.pid, staffUser: session.uid, startsAt: body.startsAt, count: body.count,
  })));

  router.post('/api/calendar/staff/blocks/:id/cancel', staffWrite((session, req) => service.staffCancelBlock({
    pharmacyId: session.pid, blockId: req.params.id,
  })));

  router.post('/api/calendar/staff/consultations/:id/move', staffWrite((session, req, body) => service.staffMoveBooking({
    pharmacyId: session.pid, staffUser: session.uid, consultationId: req.params.id,
    blockId: body.blockId, startsAt: body.startsAt,
  })));

  // ---- QR invitation redemption (phone, no account) ----
  router.post('/api/invitations/redeem', (req, res) => {
    if (rateLimited(req, res, 'invite', 20)) return;
    if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
    const body = isObject(req.body) ? req.body : {};
    const result = service.redeemInvitation({ token: body.token });
    if (result.ok) {
      res.append('Set-Cookie', cookie(INVITE_COOKIE, `${result.sessionToken}.${sign(result.sessionToken, inviteKey)}`, 2 * 60 * 60));
      return json(res, 200, {
        ok: true, csrf: inviteCsrf(result.sessionToken), expiresAt: result.expiresAt,
        consultation: result.consultation, pharmacyName: result.pharmacyName,
      });
    }
    json(res, statusFor(result), result);
  });

  // A scanned phone can only reach the form bound to its own invitation session.
  function inviteRead(handler) {
    return (req, res) => {
      if (rateLimited(req, res, 'invite', patientLimit)) return;
      const token = readInvite(req);
      if (!token) return json(res, 401, { ok: false, code: 'invitation-invalid' });
      const result = handler({ sessionToken: token, req });
      json(res, statusFor(result), result);
    };
  }

  function inviteWrite(handler) {
    return (req, res) => {
      if (rateLimited(req, res, 'invite', patientLimit)) return;
      if (!originAllowed(req)) return json(res, 403, { ok: false, code: 'origin-refused' });
      const token = readInvite(req);
      if (!token) return json(res, 401, { ok: false, code: 'invitation-invalid' });
      if (!inviteCsrfValid(req, token)) return json(res, 403, { ok: false, code: 'csrf-refused' });
      const result = handler({ sessionToken: token, body: isObject(req.body) ? req.body : {}, req });
      json(res, statusFor(result), result);
    };
  }

  router.get('/api/invite/case', inviteRead(({ sessionToken }) => service.invitationCase({ sessionToken })));

  router.post('/api/invite/save', inviteWrite(({ sessionToken, body }) => service.invitationSave({
    sessionToken, revision: body.revision, publicAnswers: body.publicAnswers,
    privateAnswers: body.privateAnswers, operationId: body.operationId, finalComment: body.finalComment,
  })));

  router.post('/api/invite/submit', inviteWrite(({ sessionToken, body, req }) => {
    const result = service.invitationSubmit({
      sessionToken, revision: body.revision, publicAnswers: body.publicAnswers,
      privateAnswers: body.privateAnswers, submissionId: body.submissionId,
      finalComment: body.finalComment, consentDetails: body.consentDetails,
    });
    if (result.ok) req.res?.append?.('Set-Cookie', cookie(INVITE_COOKIE, '', 0));
    return result;
  }));

  // ---- print / PDF ----
  // Patient-authored content only: consultation answers, fixed question labels, red-flag labels
  // rendered from the stored codes, dates, pharmacy and the unverified notice. No assistant prose,
  // no summary narrative and never the private layer. The booked window is a fixed label plus the
  // patient's own booking time, so it is allowed. The body itself comes from the shared renderer the
  // guest browser view also uses; `?lang=` localizes fixed labels only and never mutates anything.
  function printDocument({ consultation, pharmacyName, locale }) {
    const c = CATALOG[isLocale(locale) ? locale : 'fr'];
    const summary = consultation.summary ?? { redFlags: [], missing: [], unverified: true };
    const body = renderPrintBody({
      c, questions: questionsFor(consultation.formVersion), publicAnswers: consultation.publicAnswers ?? {},
      // A draft has no submission date; the document date falls back to the saved update so a manual
      // PDF is never dated blank. Nothing is mutated.
      summary, submittedAt: consultation.submittedAt ?? consultation.updatedAt ?? '', pharmacyName, locale,
      booking: store.bookedBlockForConsultation(consultation.id),
      finalComment: consultation.finalComment ?? '',
      assisted: Boolean(consultation.amended),
    });
    return `<!doctype html><html lang="${escapeHtml(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(c.print.title)}</title><link rel="stylesheet" href="/consultation/assets/consultation.css">
</head><body class="print-page">
${body}
<p class="no-print"><button type="button" id="print-trigger">${escapeHtml(c.print.printAction)}</button></p>
<script src="/consultation/assets/print.js" defer></script>
</body></html>`;
  }

  router.get(['/impression/:id', '/print/:id'], (req, res) => {
    if (rateLimited(req, res, 'patient', patientLimit)) return;
    const requested = isLocale(req.query.lang) ? req.query.lang : null;
    const pharmacyName = (id) => store.getPharmacy(id)?.name ?? '';
    const send = (consultation, pharmacyId) => res.set({ ...HEADERS, 'content-security-policy': CSP })
      .type('text/html; charset=utf-8')
      .send(printDocument({
        consultation, pharmacyName: pharmacyName(pharmacyId),
        locale: requested ?? consultation.locale,
      }));
    const patient = authenticatedPatient(req);
    if (patient) {
      const result = service.getConsultation({ accountId: patient.account.id, consultationId: req.params.id });
      if (result.ok) return send(result.consultation, result.consultation.pharmacyId);
    }
    const staff = readStaff(req);
    if (staff) {
      const result = service.staffCase({ pharmacyId: staff.pid, consultationId: req.params.id });
      recordAccess({
        session: staff, action: 'print', objectType: 'consultation', objectId: req.params.id,
        outcome: result.ok ? 'success' : 'refused',
      });
      if (result.ok) return send(result.consultation, staff.pid);
    }
    res.set({ ...HEADERS, 'content-security-policy': CSP }).status(404).type('text/plain; charset=utf-8')
      .send('Not found');
  });

  // ---- native fallback (no JavaScript) ----
  router.all('/native-refusal', (req, res) => {
    if (rateLimited(req, res, 'native', 30)) return;
    if (req.method !== 'POST') return res.set(HEADERS).status(405).type('text/plain; charset=utf-8').send('Method not allowed');
    req.resume();
    res.set({ ...HEADERS, 'content-security-policy': CSP }).status(200).type('text/html; charset=utf-8')
      .sendFile(`${PUBLIC_DIR}native-refusal.html`);
  });

  // ---- pages and static assets ----
  // The pharmacist workspace only ever uses fr/en. Serving the two authored catalogs instead of all
  // eight keeps the login boot roughly a quarter of the size; patient pages keep `/i18n.js`. Four
  // patient-only sections are never read by the workspace and stay out of the boot module, which
  // leaves room under the 64 KiB constant without weakening any label the staff UI uses.
  const STAFF_OMITTED = new Set(['steps', 'patientConsultation', 'lifecycle', 'contact']);
  const staffCatalog = Object.fromEntries(['fr', 'en'].map((locale) => [
    locale, Object.fromEntries(Object.entries(CATALOG[locale]).filter(([key]) => !STAFF_OMITTED.has(key))),
  ]));
  const staffI18nModule = `export const CATALOG = ${JSON.stringify(staffCatalog)};\nexport const LOCALES = ["fr","en"];\n`;
  const centralOrigin = typeof relayOrigin === 'string' && relayOrigin ? relayOrigin : origin;
  router.get('/definition.js', (_req, res) => {
    const definition = {
      locales: LOCALES,
      statuses: STATUSES,
      privateFields: Object.fromEntries(Object.entries(PRIVATE_FIELDS).map(([id, definitionValue]) => [id, definitionValue])),
      questions: CONSULTATION_QUESTIONS,
      caseKinds: CASE_KINDS,
      newRx: { formVersion: NEW_RX_FORM_VERSION, questions: NEW_RX_QUESTIONS },
      // The browser shows the pending static question in the selected language from the same
      // deterministic position the server would use, without asking the assistant for a turn.
      staticOrder: STATIC_QUESTION_ORDER,
      turnCap: TURN_CAP,
      // The eight laboratory panels travel with the definition so the workspace renders one canonical
      // inventory instead of a second copy that can drift.
      labPanels: LAB_PANELS,
      closing: loadInstructions().closing,
      opening: loadInstructions().opening,
      // Registration and public tracking pages live on the central directory, not on this
      // pharmacy-local origin: a relative link would 404 on a staff-only deployment.
      relay: { origin: centralOrigin },
      privacyGovernance: {
        consentVersion: PATIENT_CONSENT_VERSION,
        officerEmail: PRIVACY_OFFICER_EMAIL,
      },
    };
    res.type('application/javascript').set({ ...HEADERS, 'content-security-policy': CSP })
      .send(`export const DEFINITION = ${JSON.stringify(definition)};\n`);
  });
  // The shared print body renderer, served verbatim to the browser guest view. One escaping
  // implementation for the server document and the local print view.
  router.get('/print-document.js', (_req, res) => {
    res.type('application/javascript').set({ ...HEADERS, 'content-security-policy': CSP })
      .sendFile(PRINT_MODULE);
  });
  router.get('/ramq.js', (_req, res) => {
    res.type('application/javascript').set({ ...HEADERS, 'content-security-policy': CSP })
      .sendFile(RAMQ_MODULE);
  });
  router.get('/i18n.js', (_req, res) => {
    res.type('application/javascript').set({ ...HEADERS, 'content-security-policy': CSP })
      .send(`export const CATALOG = ${JSON.stringify(CATALOG)};\nexport const LOCALES = ${JSON.stringify(LOCALES)};\n`);
  });
  // A versioned, cacheable module: the URL carries the build id, so a bounded private cache can
  // never serve a stale label set across a release.
  router.get('/staff-i18n.js', (_req, res) => {
    res.type('application/javascript')
      .set({ ...HEADERS, 'cache-control': 'private, max-age=3600', 'content-security-policy': CSP })
      .send(staffI18nModule);
  });
  // The C3/C4 staff labels travel in their own small module so the boot catalog keeps its 64 KiB bound.
  const staffExtraModule = `export const STAFF_EXTRA = ${JSON.stringify(STAFF_EXTRA)};\n`;
  router.get('/staff-pl67.js', (_req, res) => {
    res.type('application/javascript')
      .set({ ...HEADERS, 'cache-control': 'private, max-age=3600', 'content-security-policy': CSP })
      .send(`export const STAFF_PL67 = ${JSON.stringify(STAFF_PL67)};\n`);
  });
  router.get('/staff-c34.js', (_req, res) => {
    res.type('application/javascript')
      .set({ ...HEADERS, 'cache-control': 'private, max-age=3600', 'content-security-policy': CSP })
      .send(staffExtraModule);
  });
  router.use('/assets', express.static(PUBLIC_DIR, {
    index: false, dotfiles: 'deny', etag: false, maxAge: 0,
    setHeaders(res) {
      res.set({
        ...HEADERS,
        // CSS/JS only: pages, API, print, definition and backups stay no-store. The HTML references
        // each asset with a `?v=` build id, so an hour is a safe upper bound.
        'cache-control': 'public, max-age=3600',
        'content-security-policy': CSP,
      });
    },
  }));
  router.get('/', (_req, res) => page(res, 'patient.html'));
  router.get('/patient', (_req, res) => page(res, 'patient.html'));
  router.get(['/equipe', '/staff'], (_req, res) => page(res, 'staff.html'));
  router.get(['/invitation', '/invite'], (_req, res) => page(res, 'invite.html'));

  router.use((_req, res) => json(res, 404, { ok: false, code: 'not-found' }));
  router.use((error, req, res, _next) => {
    // A tagged write lock is a retryable conflict, not a malformed request: nothing was written.
    if (error?.busy === true) return json(res, 409, { ok: false, code: 'busy' });
    if (error?.type === 'entity.too.large') return json(res, 413, { ok: false, code: 'body-too-large' });
    if (error?.type === 'entity.parse.failed' || error?.status === 400 || error instanceof SyntaxError) {
      return json(res, 400, { ok: false, code: 'invalid-request' });
    }
    console.error(JSON.stringify({
      code: 'internal-error',
      method: req?.method ?? null,
      path: req?.path ?? null,
      errCode: error?.code ?? null,
    }));
    return json(res, 500, { ok: false, code: 'internal-error' });
  });
  return router;
}

// Mount the module on the existing collecte app without changing /collecte/.
export function mountConsultation(app, options) {
  const router = createConsultationApp(options);
  app.use((req, res, next) => {
    if (req.path === '/consultation') return res.redirect(308, '/consultation/');
    next();
  });
  app.use('/consultation', router);
  return app;
}
