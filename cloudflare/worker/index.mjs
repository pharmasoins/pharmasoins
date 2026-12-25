// Pharmasoins central relay on Cloudflare Workers. Public static pages remain on Pages; this Worker
// owns the API, D1 authority and per-pharmacy Durable Objects. It holds no clinical database, no
// pharmacy private key and no plaintext envelope: requests and responses are opaque ciphertext.
//
// Browser API names and status codes are preserved. The connector keeps an explicit transport choice:
// the existing HTTP inbox remains for compatibility, and `GET /relay/v1/connector/socket` is the
// hibernating WebSocket path. A socket is authenticated with connector-side headers, never a URL
// capability, and its authority is re-read from D1 on connect, before delivery and on every response.
import { canonicalJson, keyIdFor, publicJwk } from '../../clinical/shared/envelope.mjs';
import { normalizePhone } from '../../clinical/shared/phone.mjs';
import { validateRegistration, validateReviewEvidence, validateApproval, compareClaimToEvidence } from '../../relay/registration-core.mjs';
import { validateStaffOrigin } from '../../relay/registration-core.mjs';
import {
  listPharmacies, findPharmaciesByPhone, getPharmacy, authenticateConnector, verifyOperator,
  upsertPharmacy, operatorUpdateIdentity, updatePublicProfile, setPublished, setStaffOrigin,
  createEnrollment, consumeEnrollment, enrollConnector, publishKey, revokeConnector, approveKey,
  activationBinding, activateVerified, deactivatePharmacy, getRegistration, listRegistrations,
  findPendingRegistrationByPhone, createRegistration, reviewRegistration, approveRegistration,
  denyRegistration, listEvents, listTermsAcceptances, addEvent, getPendingKey, listConnectors,
  demoTenant, isDemoTenant, demoCookieEntry, demoWindowActive, checkPollAuthority,
} from './authority.mjs';
import { readiness } from './readiness.mjs';
import { currentTerms, validateAcceptance, termsVersion } from './terms.mjs';
import {
  ID, KEY_ID, PHARMACY, SECURITY_HEADERS, bearerToken, bodyLimit, boundedInt, clientKey, isObject, isWrite,
  json, limited, originAllowed, readJson, sha256, hmacSha256, constantTimeEqual,
} from './util.mjs';

export { PharmacyRelay } from './pharmacy.mjs';
export { PublicInboxHub } from './public-inbox-hub.mjs';

const PUBLIC_OPERATIONS = new Set([
  'intake.verifyKey', 'intake.create', 'intake.load', 'intake.save', 'intake.submit', 'intake.slots',
  'tracking.status', 'invite.redeem', 'invite.case', 'invite.save', 'invite.submit',
]);
const OPERATION = /^(intake|tracking|invite)\.[a-z][a-zA-Z0-9-]{2,20}$/;

function publicOrigin(env) {
  return String(env.PUBLIC_ORIGIN || 'https://pharmasoins.ca').replace(/\/+$/, '');
}

function stubFor(env, pharmacyId) {
  return env.PHARMACY.get(env.PHARMACY.idFromName(String(pharmacyId)));
}

function publicInboxStubFor(env, mailboxId) {
  const ns = env?.PUBLIC_INBOX;
  if (!ns || typeof ns.idFromName !== 'function') return null;
  return ns.get(ns.idFromName(String(mailboxId)));
}

async function doJson(stub, path, body) {
  const response = await stub.fetch(`https://do${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function resolveDemoScope(request, env, now = Date.now()) {
  const cookie = demoCookieEntry(request);
  const hasDemoHeader = request.headers.has('x-demo-access');
  const expected = String(env?.DEMO_ACCESS_TOKEN ?? '');
  const header = String(request.headers.get('authorization') ?? '');
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  const suppliedBootstrap = expected.length >= 32 && bearer.length >= 32 && constantTimeEqual(bearer, expected);
  if (!cookie.present && !hasDemoHeader && !suppliedBootstrap) {
    return { status: 'none', tenant: null, tokenHash: null };
  }
  // Bootstrap secrets and custom demo headers never authorize data routes or fall back to public traffic.
  if (hasDemoHeader || suppliedBootstrap || !cookie.present || cookie.token.length < 32) {
    return { status: 'invalid', tenant: null, tokenHash: null };
  }
  if (!demoWindowActive(env, now)) {
    return { status: 'invalid', tenant: null, tokenHash: null };
  }
  const tenant = demoTenant(env);
  const tokenHash = await sha256(cookie.token);
  try {
    const session = await doJson(stubFor(env, tenant), '/demo-session/check', { tokenHash });
    if (session.status !== 200) return { status: 'invalid', tenant: null, tokenHash: null };
    return { status: 'valid', tenant, tokenHash };
  } catch {
    return { status: 'invalid', tenant: null, tokenHash: null };
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function requestTtl(env) {
  const value = Number(env.REQUEST_TTL_MS ?? 120_000);
  return Number.isInteger(value) && value >= 5_000 && value <= 15 * 60_000 ? value : 120_000;
}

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
  if (new TextEncoder().encode(canonicalJson({ header, envelope })).byteLength > limits.bodyBytes) throw new Error('request-too-large');
}

async function checkKeyPair(keyId, jwk) {
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId) || !isObject(jwk)) throw new Error('key-invalid');
  const normalized = publicJwk(jwk);
  if (await keyIdFor(normalized) !== keyId) throw new Error('key-invalid');
  return { keyId, jwk: normalized };
}

async function admin(request, env) {
  if (typeof env.OPERATOR_TOKEN !== 'string' || env.OPERATOR_TOKEN.length < 32) {
    return json(503, { ok: false, code: 'operator-not-configured' });
  }
  if (!(await verifyOperator(env, request))) return json(401, { ok: false, code: 'operator-unauthenticated' });
  return null;
}

function requireMethod(request, allowed) {
  if (allowed.includes(request.method)) return null;
  return json(405, { ok: false, code: 'method-not-allowed' }, { allow: allowed.join(', ') });
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = requireMethod(request, ['GET', 'HEAD', 'POST', 'DELETE', 'OPTIONS']);
  if (method && request.method !== 'OPTIONS') return method;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, allow: 'GET,HEAD,POST,DELETE' } });
  // HEAD mirrors GET on the read-only public routes; the fetch wrapper drops the body.
  const readOnly = request.method === 'GET' || request.method === 'HEAD';

  // ---- public status ----
  if (path === '/relay/v1/health' && readOnly) {
    return json(200, {
      ok: true, service: 'pharmasoins-relay-cloudflare', version: 1,
      environment: 'demonstration', authorization: 'nonclinical-only', clinicalEnabled: false,
      clinicalData: false, holdsPrivateKeys: false, realPatientData: false,
      readiness: readiness(env),
    });
  }
  if (path === '/relay/v1/client-config' && readOnly) {
    return json(200, {
      ok: true, intake: 'verified-required', synthetic: false,
      registration: 'closed-synthetic-only',
      demoNotice: typeof env.DEMO_NOTICE === 'string' && env.DEMO_NOTICE.trim() ? env.DEMO_NOTICE.trim().slice(0, 240) : null,
      termsVersion: termsVersion(),
      readiness: readiness(env),
    });
  }
  if (path === '/relay/v1/terms' && readOnly) {
    return json(200, { ok: true, terms: await currentTerms() });
  }

  // ---- founder demo session (HD2) ----
  // The bootstrap secret is used strictly to mint a revocable HttpOnly session cookie here;
  // it never authorizes data routes or falls back to public traffic.
  if (path === '/relay/v1/demo/session' && request.method === 'POST') {
    if (await limited(env, request, 'demo-session', 10)) return json(429, { ok: false, code: 'rate-limited' });
    if (!originAllowed(request, publicOrigin(env))) return json(403, { ok: false, code: 'origin-refused' });
    const tenant = demoTenant(env);
    const expected = String(env.DEMO_ACCESS_TOKEN ?? '');
    const expiresAt = Date.parse(String(env.DEMO_EXPIRES_AT ?? ''));
    if (!tenant || expected.length < 32 || !Number.isFinite(expiresAt)) {
      return json(404, { ok: false, code: 'demo-unavailable' });
    }
    if (Date.now() >= expiresAt) return json(403, { ok: false, code: 'demo-expired' });
    const header = String(request.headers.get('authorization') ?? '');
    const supplied = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (supplied.length < 32 || !constantTimeEqual(supplied, expected)) {
      return json(403, { ok: false, code: 'demo-unauthorized' });
    }
    const maxAge = Math.max(1, Math.floor((expiresAt - Date.now()) / 1000));
    const secure = publicOrigin(env).startsWith('https://') ? '; Secure' : '';
    const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, '');
    // Also adopt existing pharmacy rows created before the demo binding was configured.
    const isolated = await setPublished(env.DB, { pharmacyId: tenant, published: false, demoOnly: true });
    if (!isolated.ok || !isolated.active || !isolated.verifiedAt) {
      return json(404, { ok: false, code: 'demo-unavailable' });
    }
    const session = await doJson(stubFor(env, tenant), '/demo-session/create', {
      tokenHash: await sha256(token), expiresAt,
    });
    if (session.status !== 200) return json(session.status, session.body);
    return new Response(JSON.stringify({ ok: true, tenant, expiresAt: new Date(expiresAt).toISOString() }), {
      status: 200,
      headers: {
        ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
        'set-cookie': `ps_demo=${token}; Path=/relay/v1; HttpOnly; SameSite=Strict${secure}; Max-Age=${maxAge}`,
      },
    });
  }
  if (path === '/relay/v1/demo/session' && request.method === 'DELETE') {
    if (await limited(env, request, 'demo-session', 10)) return json(429, { ok: false, code: 'rate-limited' });
    if (!originAllowed(request, publicOrigin(env))) return json(403, { ok: false, code: 'origin-refused' });
    const secure = publicOrigin(env).startsWith('https://') ? '; Secure' : '';
    const cookie = demoCookieEntry(request);
    const tenant = demoTenant(env);
    if (tenant && cookie.token.length >= 32) {
      const result = await doJson(stubFor(env, tenant), '/demo-session/revoke', { tokenHash: await sha256(cookie.token) });
      if (result.status !== 200) return json(result.status, result.body);
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
        'set-cookie': `ps_demo=; Path=/relay/v1; HttpOnly; SameSite=Strict${secure}; Max-Age=0`,
      },
    });
  }

  // ---- directory ----
  if (path === '/relay/v1/directory' && readOnly) {
    if (await limited(env, request, 'directory', 120)) return json(429, { ok: false, code: 'rate-limited' });
    const scope = await resolveDemoScope(request, env);
    if (scope.status === 'invalid') return json(401, { ok: false, code: 'demo-session-invalid' });
    const demoAllowed = scope.status === 'valid';
    const query = String(url.searchParams.get('q') ?? '').trim().toLowerCase();
    const phoneParam = String(url.searchParams.get('phone') ?? '').trim();
    const phoneQuery = normalizePhone(phoneParam || query);
    if (phoneParam && !phoneQuery) return json(400, { ok: false, code: 'phone-invalid' });
    const limit = boundedInt(url.searchParams.get('limit'), 50, 1, 100);
    const offset = boundedInt(url.searchParams.get('offset'), 0, 0, 100_000);
    const all = phoneParam ? await findPharmaciesByPhone(env.DB, phoneQuery) : await listPharmacies(env.DB);
    const matches = all
      .filter((pharmacy) => pharmacy.active && pharmacy.verifiedAt && pharmacy.key
        && (demoAllowed ? isDemoTenant(env, pharmacy.id) : (pharmacy.published && !pharmacy.demoOnly && !isDemoTenant(env, pharmacy.id))))
      .filter((pharmacy) => {
        if (!query) return true;
        if (phoneQuery && pharmacy.phone === phoneQuery) return true;
        return [pharmacy.name, pharmacy.address, pharmacy.city, pharmacy.phone].join(' ').toLowerCase().includes(query);
      });
    const total = matches.length;
    const pharmacies = matches.slice(offset, offset + limit).map((pharmacy) => ({
      id: pharmacy.id, name: pharmacy.name, address: pharmacy.address, city: pharmacy.city,
      postalCode: pharmacy.postalCode, phone: pharmacy.phone, timezone: pharmacy.timezone,
      key: pharmacy.key, staffOrigin: (isDemoTenant(env, pharmacy.id) || pharmacy.demoOnly) ? null : (pharmacy.staffOrigin || null),
    }));
    return json(200, { ok: true, pharmacies, total, hasMore: offset + pharmacies.length < total });
  }
  const directoryId = /^\/relay\/v1\/directory\/([a-z0-9][a-z0-9-]{0,62})$/.exec(path);
  if (directoryId && readOnly) {
    if (await limited(env, request, 'directory', 120)) return json(429, { ok: false, code: 'rate-limited' });
    const scope = await resolveDemoScope(request, env);
    if (scope.status === 'invalid') return json(401, { ok: false, code: 'demo-session-invalid' });
    const demoAllowed = scope.status === 'valid';
    const targetIsDemo = isDemoTenant(env, directoryId[1]);
    if ((demoAllowed && !targetIsDemo) || (!demoAllowed && targetIsDemo)) {
      return json(404, { ok: false, code: 'pharmacy-unavailable' });
    }
    const pharmacy = await getPharmacy(env.DB, directoryId[1]);
    if (!pharmacy || !pharmacy.active || !pharmacy.verifiedAt || !pharmacy.key
      || (!demoAllowed && (!pharmacy.published || pharmacy.demoOnly))) {
      return json(404, { ok: false, code: 'pharmacy-unavailable' });
    }
    return json(200, {
      ok: true,
      pharmacy: {
        id: pharmacy.id, name: pharmacy.name, address: pharmacy.address, city: pharmacy.city,
        postalCode: pharmacy.postalCode, phone: pharmacy.phone, timezone: pharmacy.timezone,
        key: pharmacy.key, staffOrigin: (targetIsDemo || pharmacy.demoOnly) ? null : (pharmacy.staffOrigin || null),
      },
    });
  }

  // ---- registration ----
  if (path === '/relay/v1/registration-voice' && request.method === 'POST') {
    return json(503, { ok: false, code: 'voice-provider-unconfigured' });
  }
  if (path === '/relay/v1/registration-requests' && request.method === 'POST') {
    if (await limited(env, request, 'registration', 5)) return json(429, { ok: false, code: 'rate-limited' });
    if (!originAllowed(request, publicOrigin(env))) return json(403, { ok: false, code: 'origin-refused' });
    // Synthetic-only build: public pharmacy registration is closed. A real pharmacy or representative
    // cannot create a pending registration here; only an explicitly authorized fixture mode may.
    // Fixture writes require an isolated test key in addition to the operator token, so no normal
    // operator session can create arbitrary registrations in a synthetic build.
    const fixtureKey = String(env.FIXTURE_WRITE_KEY ?? '');
    const suppliedKey = String(request.headers.get('x-fixture-key') ?? '');
    const fixtureMode = String(env.REGISTRATION_REQUESTS_MODE ?? '') === 'synthetic-fixtures'
      && fixtureKey.length >= 32
      && fixtureKey.length === suppliedKey.length
      && constantTimeEqual(fixtureKey, suppliedKey)
      && await verifyOperator(env, request);
    if (!fixtureMode) {
      return json(409, {
        ok: false, code: 'registration-synthetic-only',
        note: 'This build accepts synthetic demonstration fixtures only. Real pharmacy registration is closed.',
      });
    }
    let body;
    try { body = await readJson(request, 8 * 1024); } catch (error) {
      return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message });
    }
    let claim;
    try { claim = validateRegistration(body ?? {}); } catch (error) {
      return json(400, { ok: false, code: error?.message || 'registration-invalid' });
    }
    if (!claim.consent) return json(400, { ok: false, code: 'consent-required' });
    // Fixture mode accepts only NANPA's fictional 555-0100–555-0199 block on the test area code.
    if (fixtureMode && !/^51455501[0-9]{2}$/.test(String(claim.phone ?? ''))) {
      return json(400, { ok: false, code: 'registration-fixture-only' });
    }
    let terms;
    try { terms = await validateAcceptance(body?.terms); } catch (error) {
      return json(error.message === 'terms-version-stale' ? 409 : 400, { ok: false, code: error?.message || 'terms-acceptance-required' });
    }
    if (termRepresentative(terms.representative) !== termRepresentative(claim.representative)) {
      return json(400, { ok: false, code: 'terms-representative-mismatch' });
    }
    if (await findPendingRegistrationByPhone(env.DB, claim.phone)) {
      return json(409, { ok: false, code: 'registration-duplicate' });
    }
    const reference = `reg_${crypto.randomUUID().replace(/-/g, '')}`;
    try {
      const registration = await createRegistration(env.DB, { reference, claim, terms, at: new Date().toISOString() });
      return json(201, {
        ok: true, reference, status: 'pending', phoneControl: 'unverified', termsVersion: terms.termsVersion,
        termsStatus: terms.termsStatus, note: 'manual-review-required',
      });
    } catch (error) {
      if (String(error?.message) === 'registration-duplicate') return json(409, { ok: false, code: 'registration-duplicate' });
      return json(503, { ok: false, code: 'registration-unavailable' });
    }
  }

  // ---- connector enrollment ----
  if (path === '/relay/v1/enroll' && request.method === 'POST') {
    if (await limited(env, request, 'enroll', 20)) return json(429, { ok: false, code: 'rate-limited' });
    if (!originAllowed(request, publicOrigin(env))) return json(403, { ok: false, code: 'origin-refused' });
    let body;
    try { body = await readJson(request, 8 * 1024); } catch (error) {
      return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message });
    }
    if (typeof body?.token !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(body.token)) {
      return json(400, { ok: false, code: 'enrollment-invalid' });
    }
    let key;
    try { key = await checkKeyPair(body.keyId, body.publicJwk); } catch { return json(400, { ok: false, code: 'key-invalid' }); }
    const enrollment = await consumeEnrollment(env.DB, await sha256(body.token)).catch(() => null);
    if (!enrollment) return json(404, { ok: false, code: 'enrollment-invalid' });
    const pharmacy = await getPharmacy(env.DB, enrollment.pharmacy_id);
    if (!pharmacy) return json(404, { ok: false, code: 'enrollment-invalid' });
    const connectorId = crypto.randomUUID();
    const secret = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
    try {
      await enrollConnector(env.DB, {
        connectorId, pharmacyId: pharmacy.id, secretHash: await sha256(secret), keyId: key.keyId, jwk: key.jwk,
      });
    } catch {
      return json(503, { ok: false, code: 'enrollment-unavailable' });
    }
    return json(201, { ok: true, connectorId, secret, pharmacyId: pharmacy.id });
  }

  // ---- connector profile/key ----
  if (path === '/relay/v1/connector/profile' && request.method === 'POST') {
    if (await limited(env, request, 'connector', 120)) return json(429, { ok: false, code: 'rate-limited' });
    const connector = await authenticateConnector(env, request);
    if (!connector) return json(401, { ok: false, code: 'connector-unauthenticated' });
    if (!originAllowed(request, publicOrigin(env))) return json(403, { ok: false, code: 'origin-refused' });
    let body;
    try { body = await readJson(request, 8 * 1024); } catch (error) {
      return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message });
    }
    const demoOnly = isDemoTenant(env, connector.pharmacyId);
    if (body?.publish === false) {
      const withdrawn = await setPublished(env.DB, { pharmacyId: connector.pharmacyId, demoOnly, published: false });
      if (!withdrawn.ok) return json(404, withdrawn);
      await addEvent(env.DB, { kind: 'connector-profile-withdrawn', pharmacyId: connector.pharmacyId, meta: { connectorId: connector.id } });
      return json(200, { ok: true, published: false });
    }
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 200) : '';
    const phone = normalizePhone(String(body?.phone ?? ''));
    if (!name || !phone) return json(400, { ok: false, code: 'profile-invalid' });
    const timezone = typeof body?.timezone === 'string' && body.timezone.trim() ? body.timezone.trim().slice(0, 60) : 'America/Toronto';
    try { new Intl.DateTimeFormat('en-CA', { timeZone: timezone }); } catch { return json(400, { ok: false, code: 'profile-invalid' }); }
    const updated = await updatePublicProfile(env.DB, {
      pharmacyId: connector.pharmacyId, name,
      address: typeof body.address === 'string' ? body.address.trim().slice(0, 200) : '',
      city: typeof body.city === 'string' ? body.city.trim().slice(0, 120) : '',
      postalCode: typeof body.postalCode === 'string' ? body.postalCode.trim().slice(0, 12) : '',
      phone, timezone,
    });
    if (!updated.ok) return json(updated.code === 'profile-identity-review-required' ? 409 : 404, updated);
    const publication = await setPublished(env.DB, { pharmacyId: connector.pharmacyId, demoOnly, published: true });
    if (!publication.ok) return json(404, publication);
    if (!publication.published) {
      await addEvent(env.DB, {
        kind: 'connector-profile-updated', pharmacyId: connector.pharmacyId,
        meta: { connectorId: connector.id, published: false },
      });
      return json(200, { ok: true, published: false });
    }
    await addEvent(env.DB, { kind: 'connector-profile-published', pharmacyId: connector.pharmacyId, meta: { connectorId: connector.id } });
    return json(200, { ok: true });
  }
  if (path === '/relay/v1/connector/key' && request.method === 'POST') {
    if (await limited(env, request, 'connector', 120)) return json(429, { ok: false, code: 'rate-limited' });
    const connector = await authenticateConnector(env, request);
    if (!connector) return json(401, { ok: false, code: 'connector-unauthenticated' });
    if (!originAllowed(request, publicOrigin(env))) return json(403, { ok: false, code: 'origin-refused' });
    let body;
    try { body = await readJson(request, 8 * 1024); } catch (error) {
      return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message });
    }
    let key;
    try { key = await checkKeyPair(body?.keyId, body?.publicJwk); } catch { return json(400, { ok: false, code: 'key-invalid' }); }
    let published;
    try { published = await publishKey(env.DB, { connectorId: connector.id, keyId: key.keyId, jwk: key.jwk }); } catch (error) {
      const code = String(error?.message);
      if (code === 'duplicate-connector-key') return json(409, { ok: false, code });
      return json(503, { ok: false, code: 'key-publish-unavailable' });
    }
    if (!published) return json(401, { ok: false, code: 'connector-unauthenticated' });
    await addEvent(env.DB, {
      kind: 'connector-key-published', pharmacyId: connector.pharmacyId,
      meta: { connectorId: connector.id, keyId: key.keyId, approved: published.approved },
    });
    return json(200, { ok: true, keyId: key.keyId, pendingApproval: !published.approved });
  }

  // ---- connector HTTP inbox compatibility ----
  if (path === '/relay/v1/connector/inbox' && request.method === 'GET') {
    if (await limited(env, request, 'connector', 600)) return json(429, { ok: false, code: 'rate-limited' });
    const connector = await authenticateConnector(env, request);
    if (!connector) return json(401, { ok: false, code: 'connector-unauthenticated' });
    const result = await doJson(stubFor(env, connector.pharmacyId), '/next', {
      connectorId: connector.id,
      credentialHash: connector.secretHash,
      limit: 16,
    });
    if (result.status !== 200) return json(result.status, result.body ?? { ok: false, code: 'relay-unavailable' });
    return json(200, { ok: true, requests: result.body?.requests ?? [] });
  }

  // ---- hibernating public-inbox WebSocket hub ----
  if (path === '/relay/v1/public-inbox/socket' && request.method === 'GET') {
    if (await limited(env, request, 'pubinbox-socket', 120)) return json(429, { ok: false, code: 'rate-limited' });
    if (!originAllowed(request, publicOrigin(env))) return json(403, { ok: false, code: 'origin-refused' });
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return json(426, { ok: false, code: 'upgrade-required' });
    }
    const mailboxId = String(url.searchParams.get('mailboxId') ?? '');
    if (!/^pub-[a-f0-9]{32}$/.test(mailboxId)) return json(400, { ok: false, code: 'mailbox-invalid' });
    const expectedSecret = typeof env?.PUBLIC_INBOX_NOTIFY_TOKEN === 'string'
      ? env.PUBLIC_INBOX_NOTIFY_TOKEN.trim() : '';
    if (expectedSecret.length < 32) return json(503, { ok: false, code: 'public-inbox-hub-unconfigured' });
    const protocols = String(request.headers.get('sec-websocket-protocol') ?? '')
      .split(',').map((part) => part.trim());
    const ticket = protocols.find((part) => /^\d{13}\.[a-f0-9]{16}\.[a-f0-9]{64}$/.test(part));
    if (!ticket) return json(401, { ok: false, code: 'inbox-unauthenticated' });
    const [expStr, nonce, presentedSig] = ticket.split('.');
    const exp = Number(expStr);
    const now = Date.now();
    if (!Number.isFinite(exp) || exp <= now || exp > now + 120_000) {
      return json(401, { ok: false, code: 'inbox-unauthenticated' });
    }
    const expectedSig = await hmacSha256(expectedSecret, `ws-ticket|${mailboxId}|${exp}|${nonce}`);
    if (!constantTimeEqual(presentedSig, expectedSig)) {
      return json(401, { ok: false, code: 'inbox-unauthenticated' });
    }
    const stub = publicInboxStubFor(env, mailboxId);
    if (!stub) return json(503, { ok: false, code: 'public-inbox-hub-unconfigured' });
    return stub.fetch(new Request('https://do/connect', {
      headers: { upgrade: 'websocket', 'x-ps-mailbox-id': mailboxId },
    }));
  }
  if (path === '/relay/v1/public-inbox/notify' && request.method === 'POST') {
    const expected = typeof env?.PUBLIC_INBOX_NOTIFY_TOKEN === 'string'
      ? env.PUBLIC_INBOX_NOTIFY_TOKEN.trim() : '';
    if (expected.length < 32) return json(503, { ok: false, code: 'notify-unconfigured' });
    const presented = String(request.headers.get('x-ps-notify-token') ?? '');
    if (!constantTimeEqual(presented, expected)) return json(401, { ok: false, code: 'notify-unauthorized' });
    let body;
    try {
      body = await readJson(request, 8192);
    } catch (error) {
      return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message });
    }
    const mailboxId = String(body?.mailboxId ?? '');
    if (!/^pub-[a-f0-9]{32}$/.test(mailboxId)) return json(400, { ok: false, code: 'mailbox-invalid' });
    const stub = publicInboxStubFor(env, mailboxId);
    if (!stub) return json(503, { ok: false, code: 'public-inbox-hub-unconfigured' });
    const result = await doJson(stub, '/notify', {
      type: body?.type === 'status' ? 'status' : 'inbox',
      submissionId: typeof body?.submissionId === 'string' ? body.submissionId : null,
    });
    return json(result.status, result.body ?? { ok: true });
  }

  // ---- hibernating WebSocket connector transport ----
  if (path === '/relay/v1/connector/socket' && request.method === 'GET') {
    if (await limited(env, request, 'socket', 120)) return json(429, { ok: false, code: 'rate-limited' });
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return json(426, { ok: false, code: 'upgrade-required' });
    }
    const connector = await authenticateConnector(env, request);
    if (!connector) return json(401, { ok: false, code: 'connector-unauthenticated' });
    const stub = stubFor(env, connector.pharmacyId);
    return stub.fetch(new Request('https://do/connect', {
      headers: {
        upgrade: 'websocket', 'x-relay-connector-id': connector.id,
        'x-relay-credential-hash': connector.secretHash,
      },
    }));
  }

  const connectorResponse = /^\/relay\/v1\/connector\/responses\/([A-Za-z0-9_-]{8,128})$/.exec(path);
  if (connectorResponse && request.method === 'POST') {
    if (await limited(env, request, 'connector', 600)) return json(429, { ok: false, code: 'rate-limited' });
    const connector = await authenticateConnector(env, request);
    if (!connector) return json(401, { ok: false, code: 'connector-unauthenticated' });
    if (!originAllowed(request, publicOrigin(env))) return json(403, { ok: false, code: 'origin-refused' });
    let body;
    try { body = await readJson(request, bodyLimit(env)); } catch (error) {
      return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message });
    }
    const requestId = connectorResponse[1];
    if (body?.header?.requestId !== requestId || body?.header?.operation !== 'response'
      || body?.header?.pharmacyId !== connector.pharmacyId) {
      return json(400, { ok: false, code: 'response-invalid' });
    }
    if (new TextEncoder().encode(canonicalJson({ header: body.header, envelope: body.envelope })).byteLength > bodyLimit(env)) {
      return json(413, { ok: false, code: 'response-too-large' });
    }
    const result = await doJson(stubFor(env, connector.pharmacyId), '/response', {
      requestId, header: body.header, envelope: body.envelope,
      connectorId: connector.id, credentialHash: connector.secretHash,
    });
    return json(result.status, result.body ?? { ok: false, code: 'relay-unavailable' });
  }

  // ---- browser request/response ----
  if (path === '/relay/v1/requests' && request.method === 'POST') {
    if (await limited(env, request, 'requests', 60)) return json(429, { ok: false, code: 'rate-limited' });
    if (!originAllowed(request, publicOrigin(env))) return json(403, { ok: false, code: 'origin-refused' });
    const scope = await resolveDemoScope(request, env);
    if (scope.status === 'invalid') return json(401, { ok: false, code: 'demo-session-invalid' });
    const demoAllowed = scope.status === 'valid';
    let body;
    try { body = await readJson(request, bodyLimit(env)); } catch (error) {
      return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message });
    }
    const pharmacyId = String(body?.pharmacyId ?? '');
    if (!PHARMACY.test(pharmacyId)) return json(400, { ok: false, code: 'request-invalid' });
    const targetIsDemo = isDemoTenant(env, pharmacyId);
    if ((demoAllowed && !targetIsDemo) || (!demoAllowed && targetIsDemo)) {
      return json(404, { ok: false, code: 'pharmacy-unavailable' });
    }
    const pharmacy = await getPharmacy(env.DB, pharmacyId);
    if (!pharmacy || !pharmacy.active || !pharmacy.verifiedAt || !pharmacy.key
      || (!demoAllowed && (!pharmacy.published || pharmacy.demoOnly))) {
      return json(404, { ok: false, code: 'pharmacy-unavailable' });
    }
    const now = Date.now();
    try {
      checkPublicRequest({
        header: body.header, envelope: body.envelope, pharmacy,
        limits: { requestTtlMs: requestTtl(env), bodyBytes: bodyLimit(env) }, now,
      });
    } catch (error) {
      return json(error?.message === 'request-too-large' ? 413 : 400, { ok: false, code: error?.message || 'request-invalid' });
    }
    let cappedMs = Math.min(Date.parse(body.header.expiresAt), now + requestTtl(env));
    if (demoAllowed) {
      const demoExpiresMs = Date.parse(String(env.DEMO_EXPIRES_AT ?? ''));
      if (!Number.isFinite(demoExpiresMs) || demoExpiresMs <= now) {
        return json(401, { ok: false, code: 'demo-session-invalid' });
      }
      cappedMs = Math.min(cappedMs, demoExpiresMs);
    }
    const requestId = body.header.requestId;
    const pollToken = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
    const expiresAt = new Date(cappedMs).toISOString();
    const stub = stubFor(env, pharmacyId);
    let existing;
    try {
      existing = await env.DB.prepare('SELECT request_id, pharmacy_id, created_at FROM relay_request_index WHERE request_id = ?')
        .bind(requestId).first();
    } catch {
      return json(503, { ok: false, code: 'relay-unavailable' });
    }
    if (existing) {
      const existingStub = stubFor(env, existing.pharmacy_id);
      let statusRes = null;
      try {
        statusRes = await existingStub.fetch(`https://do/status?requestId=${encodeURIComponent(requestId)}`);
      } catch {
        statusRes = null;
      }
      if (!statusRes || !statusRes.ok) return json(503, { ok: false, code: 'relay-unavailable' });
      const status = await statusRes.json().catch(() => null);
      if (!status || status.ok !== true) return json(503, { ok: false, code: 'relay-unavailable' });
      if (status.present) return json(409, { ok: false, code: 'request-replayed' });
      // A stale routing row without an envelope is not authority; clear only that exact stale row and continue.
      try {
        await env.DB.prepare('DELETE FROM relay_request_index WHERE request_id = ? AND pharmacy_id = ? AND created_at = ?')
          .bind(requestId, existing.pharmacy_id, existing.created_at).run();
      } catch {
        return json(503, { ok: false, code: 'relay-unavailable' });
      }
    }
    let enqueued;
    try {
      enqueued = await doJson(stub, '/enqueue', {
        requestId, pharmacyId, header: body.header, envelope: body.envelope,
        pollHash: await sha256(pollToken), keyId: body.header.keyId, expiresAt,
        limit: Number(env.INFLIGHT_PER_PHARMACY ?? 32),
        ...(demoAllowed ? { demoTokenHash: scope.tokenHash } : {}),
      });
    } catch {
      enqueued = { status: 503, body: null };
    }
    if (enqueued.status >= 500 || enqueued.status === 404) {
      return json(503, { ok: false, code: 'relay-unavailable' });
    }
    if (enqueued.status !== 202) {
      return json(enqueued.status, enqueued.body ?? { ok: false, code: 'request-refused' });
    }
    if (enqueued.body?.created === false) {
      return json(409, { ok: false, code: 'request-replayed' });
    }
    const acceptedExpiresAt = enqueued.body?.expiresAt ?? expiresAt;
    return json(202, { ok: true, requestId, pollToken, expiresAt: acceptedExpiresAt });
  }

  const browserResponse = /^\/relay\/v1\/responses\/([A-Za-z0-9_-]{8,128})$/.exec(path);
  if (browserResponse && request.method === 'GET') {
    if (await limited(env, request, 'responses', 600)) return json(429, { ok: false, code: 'rate-limited' });
    const scope = await resolveDemoScope(request, env);
    if (scope.status === 'invalid') return json(401, { ok: false, code: 'demo-session-invalid' });
    const requestId = browserResponse[1];
    const token = String(request.headers.get('x-relay-poll') ?? '');
    if (token.length < 32 || token.length > 128) return json(400, { ok: false, code: 'request-invalid' });
    const index = await env.DB.prepare('SELECT pharmacy_id FROM relay_request_index WHERE request_id = ?').bind(requestId).first();
    if (!index) return json(404, { ok: false, code: 'request-unavailable' });
    const initialAuth = await checkPollAuthority(env, index.pharmacy_id, scope.tokenHash);
    if (!initialAuth.ok) return json(initialAuth.status, { ok: false, code: initialAuth.code });
    const stub = stubFor(env, index.pharmacy_id);
    const pollHash = await sha256(token);
    const wait = boundedInt(url.searchParams.get('wait'), 0, 0, 15_000);
    const deadline = Date.now() + wait;
    let result;
    for (let attempt = 0; ; attempt += 1) {
      if (attempt > 0) {
        const pollAuth = await checkPollAuthority(env, index.pharmacy_id, scope.tokenHash);
        if (!pollAuth.ok) return json(pollAuth.status, { ok: false, code: pollAuth.code });
      }
      result = await doJson(stub, '/poll', { requestId, pollHash, demoTokenHash: scope.tokenHash });
      if (result.status !== 202 || Date.now() >= deadline) break;
      await sleep(Math.min(500, Math.max(0, deadline - Date.now())));
    }
    if (result.status === 404) {
      // A wrong poll token and a consumed request have the same bounded answer. Do not delete the
      // routing row here: an unauthenticated caller must not be able to break a live poll.
      return json(404, { ok: false, code: 'request-unavailable' });
    }
    return json(result.status, result.body ?? { ok: false, code: 'request-unavailable' });
  }

  // ---- operator admin API (bearer token only; no public admin route) ----
  if (path.startsWith('/relay/v1/admin/')) {
    if (await limited(env, request, 'admin', 600)) return json(429, { ok: false, code: 'rate-limited' });
    const denied = await admin(request, env);
    if (denied) return denied;
    return adminRoute(request, env, path);
  }

  return json(404, { ok: false, code: 'not-found' });
}

function termRepresentative(value) {
  return String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

async function adminRoute(request, env, path) {
  const method = (allowed) => (allowed.includes(request.method) ? null : json(405, { ok: false, code: 'method-not-allowed' }));
  if (path === '/relay/v1/admin/readiness' && request.method === 'GET') {
    return json(200, { ok: true, readiness: readiness(env) });
  }
  if (path === '/relay/v1/admin/pharmacies' && request.method === 'GET') {
    return json(200, { ok: true, pharmacies: await listPharmacies(env.DB) });
  }
  if (path === '/relay/v1/admin/pharmacies' && request.method === 'POST') {
    let body;
    try { body = await readJson(request, 16 * 1024); } catch (error) { return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message }); }
    if (!body || !PHARMACY.test(String(body.id ?? '')) || !normalizePhone(String(body.phone ?? ''))) {
      return json(400, { ok: false, code: 'pharmacy-invalid' });
    }
    try {
      const pharmacy = await upsertPharmacy(env.DB, {
        id: body.id, demoOnly: isDemoTenant(env, body.id), name: String(body.name ?? ''), address: String(body.address ?? ''),
        city: String(body.city ?? ''), postalCode: String(body.postalCode ?? ''),
        phone: normalizePhone(String(body.phone)), timezone: String(body.timezone ?? 'America/Toronto'),
      });
      return json(200, { ok: true, pharmacy });
    } catch (error) {
      const code = String(error?.message ?? '');
      const allowedCodes = new Set(['pharmacy-invalid', 'phone-in-use', 'pharmacy-exists']);
      return json(409, { ok: false, code: allowedCodes.has(code) ? code : 'pharmacy-conflict' });
    }
  }
  const pharmacyAction = /^\/relay\/v1\/admin\/pharmacies\/([a-z0-9][a-z0-9-]{0,62})\/(verify|deactivate|staff-origin|enroll|rename)$/.exec(path);
  if (pharmacyAction && request.method === 'POST') {
    const [, pharmacyId, action] = pharmacyAction;
    let body = {};
    try { body = await readJson(request, 16 * 1024); } catch (error) { return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message }); }
    if (action === 'verify') {
      const policy = String(env.ACTIVATION_POLICY || 'synthetic-only');
      if (policy !== 'synthetic-only') {
        return json(409, {
          ok: false, code: 'real-activation-blocked', policy,
          readiness: readiness(env),
          note: 'This build can activate only a clearly labelled synthetic demonstration. Real-patient activation requires the legal, privacy, clinical and security evidence outside this configuration.',
        });
      }
      const pharmacy = await getPharmacy(env.DB, pharmacyId);
      if (!pharmacy) return json(404, { ok: false, code: 'pharmacy-unavailable' });
      const reference = String(body.reference ?? '');
      const binding = await activationBinding(env.DB, { pharmacyId, reference });
      if (!binding.ok) return json(409, { ok: false, code: binding.blockers[0], blockers: binding.blockers });
      // Demonstration activation is allowed so synthetic checks can run; real-patient readiness stays
      // false and is reported separately. No flag can promote it.
      const result = await activateVerified(env.DB, {
        pharmacyId, reference, demoOnly: isDemoTenant(env, pharmacyId),
        expected: {
          connectorId: binding.binding.connectorId, keyId: binding.binding.keyId,
          publicJwk: binding.binding.publicJwk,
        },
      });
      if (!result.ok) return json(409, { ok: false, code: result.blockers[0], blockers: result.blockers });
      return json(200, { ok: true, pharmacy: result.pharmacy, activation: 'synthetic-demo', realPatientReady: false });
    }
    if (action === 'deactivate') {
      const deactivated = await deactivatePharmacy(env.DB, { pharmacyId, demoOnly: isDemoTenant(env, pharmacyId) });
      if (!deactivated.ok) return json(404, { ok: false, code: 'pharmacy-unavailable' });
      if (isDemoTenant(env, pharmacyId) || deactivated.demoOnly) {
        const result = await doJson(stubFor(env, pharmacyId), '/demo-session/revoke-all', { allowCleanup: true });
        if (result.status !== 200) return json(result.status, result.body);
      }
      return json(200, { ok: true });
    }
    if (action === 'staff-origin') {
      let origin;
      try { origin = validateStaffOrigin(body.origin); } catch { return json(400, { ok: false, code: 'staff-origin-invalid' }); }
      const result = await setStaffOrigin(env.DB, { pharmacyId, origin });
      return json(result.ok ? 200 : 409, result);
    }
    if (action === 'enroll') {
      const pharmacy = await getPharmacy(env.DB, pharmacyId);
      if (!pharmacy) return json(404, { ok: false, code: 'pharmacy-unavailable' });
      const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '');
      const ttlMs = body.expiresInMs === undefined ? 3_600_000 : Number(body.expiresInMs);
      // A non-finite, negative or over-long TTL would make Date#toISOString throw a 500.
      if (!Number.isFinite(ttlMs) || ttlMs < 60_000 || ttlMs > 30 * 24 * 60 * 60_000) {
        return json(400, { ok: false, code: 'enrollment-ttl-invalid' });
      }
      const expiresAt = new Date(Date.now() + ttlMs).toISOString();
      await createEnrollment(env.DB, {
        id: crypto.randomUUID(), pharmacyId, tokenHash: await sha256(token), expiresAt,
        createdBy: String(body.createdBy ?? 'operator'),
      });
      return json(201, { ok: true, pharmacyId, enrollmentToken: token, expiresAt });
    }
    if (action === 'rename') {
      const name = String(body.name ?? '').trim();
      const address = String(body.address ?? '').trim();
      const city = String(body.city ?? '').trim();
      const postalCode = String(body.postalCode ?? '').trim();
      const phone = normalizePhone(String(body.phone ?? ''));
      if (!name || !phone) return json(400, { ok: false, code: 'identity-invalid' });
      const pharmacy = await operatorUpdateIdentity(env.DB, { id: pharmacyId, name, address, city, postalCode, phone });
      await addEvent(env.DB, { kind: 'pharmacy-identity-updated', pharmacyId, meta: { name, phone } });
      return json(200, { ok: true, pharmacy });
    }
  }

  if (path === '/relay/v1/admin/registrations' && request.method === 'GET') {
    const status = new URL(request.url).searchParams.get('status');
    return json(200, { ok: true, registrations: (await listRegistrations(env.DB, status || null)).map(sanitizeRegistration) });
  }
  const registrationAction = /^\/relay\/v1\/admin\/registrations\/([A-Za-z0-9_-]{8,64})\/(review|approve|deny)$/.exec(path);
  if (registrationAction && request.method === 'POST') {
    const [, reference, action] = registrationAction;
    let body;
    try { body = await readJson(request, 64 * 1024); } catch (error) { return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message }); }
    if (action === 'review') {
      const registration = await getRegistration(env.DB, reference);
      if (!registration) return json(404, { ok: false, code: 'registration-not-found' });
      let evidence;
      try { evidence = validateReviewEvidence(body); } catch (error) { return json(400, { ok: false, code: error?.message || 'evidence-invalid' }); }
      const mismatches = compareClaimToEvidence(registration.claim, evidence);
      const reviewed = await reviewRegistration(env.DB, { reference, evidence, mismatches });
      return reviewed ? json(200, { ok: true, registration: sanitizeRegistration(reviewed), mismatches }) : json(409, { ok: false, code: 'registration-not-pending' });
    }
    if (action === 'deny') {
      const denied = await denyRegistration(env.DB, { reference, reason: String(body.reason ?? '').slice(0, 500) });
      return denied ? json(200, { ok: true, registration: sanitizeRegistration(denied) }) : json(409, { ok: false, code: 'registration-not-pending' });
    }
    const registration = await getRegistration(env.DB, reference);
    if (!registration) return json(404, { ok: false, code: 'registration-not-found' });
    if (registration.status !== 'pending') return json(409, { ok: false, code: 'registration-not-pending' });
    let decision;
    try { decision = validateApproval(body); } catch (error) { return json(400, { ok: false, code: error?.message || 'decision-invalid' }); }
    const pharmacyId = decision.targetPharmacyId;
    const pending = await getPendingKey(env.DB, decision.connectorId, decision.keyId);
    if (!pending) return json(409, { ok: false, code: 'connector-key-not-found' });
    const approved = await approveRegistration(env.DB, {
      reference, pharmacyId, decision, reason: String(body.reason ?? '').slice(0, 500),
      expectedKey: { connectorId: pending.connectorId, keyId: pending.keyId, fingerprint: pending.keyId, publicJwk: pending.publicJwk },
    });
    return json(approved.ok ? 200 : 409, approved);
  }

  if (path === '/relay/v1/admin/connectors' && request.method === 'GET') {
    const pharmacyId = new URL(request.url).searchParams.get('pharmacyId');
    return json(200, { ok: true, connectors: await listConnectors(env.DB, { pharmacyId }) });
  }
  const connectorAction = /^\/relay\/v1\/admin\/connectors\/([0-9a-f-]{36})\/(approve-key|revoke)$/.exec(path);
  if (connectorAction && request.method === 'POST') {
    const [, connectorId, action] = connectorAction;
    let body;
    try { body = await readJson(request, 32 * 1024); } catch (error) { return json(error.message === 'body-too-large' ? 413 : 400, { ok: false, code: error.message }); }
    if (action === 'revoke') {
      const revoked = await revokeConnector(env.DB, { connectorId });
      if (revoked) await addEvent(env.DB, { kind: 'connector-revoked', meta: { connectorId } });
      return json(revoked ? 200 : 404, { ok: revoked, revoked });
    }
    const result = await approveKey(env.DB, {
      connectorId, keyId: String(body.keyId ?? ''), reference: String(body.reference ?? ''),
      approvedBy: String(body.approvedBy ?? 'operator'),
    });
    return json(result.ok ? 200 : 409, result);
  }

  if (path === '/relay/v1/admin/events' && request.method === 'GET') {
    const pharmacyId = new URL(request.url).searchParams.get('pharmacyId') ?? '';
    return json(200, { ok: true, events: await listEvents(env.DB, { pharmacyId, limit: 100 }) });
  }
  if (path === '/relay/v1/admin/terms-acceptances' && request.method === 'GET') {
    const params = new URL(request.url).searchParams;
    return json(200, {
      ok: true,
      acceptances: await listTermsAcceptances(env.DB, {
        reference: params.get('reference'), pharmacyId: params.get('pharmacyId'), limit: 100,
      }),
    });
  }

  return json(404, { ok: false, code: 'not-found' });
}

function sanitizeRegistration(record) {
  if (!record) return null;
  return {
    reference: record.reference, status: record.status, submittedAt: record.submittedAt,
    name: record.claim?.name, city: record.claim?.city, phone: record.claim?.phone,
    ownerName: record.claim?.ownerName, representative: record.claim?.representative,
    reviewedBy: record.evidence?.reviewedBy ?? null,
    ownerStatus: record.evidence?.owner?.status ?? null,
    facilityId: record.evidence?.establishment?.facilityId ?? null,
    connectorIntent: record.decision?.connectorIntent ?? null,
    keyApprovalConsumedAt: record.decision?.consumedAt ?? null,
    mismatches: record.mismatches ?? [], decidedAt: record.decision?.decidedAt ?? null,
    reason: record.decision?.reason ?? null, pharmacyId: record.pharmacyId ?? null,
    phoneControl: record.phoneControl ?? 'unverified', phoneVerifiedAt: record.phoneVerifiedAt ?? null,
    geoCaptured: Boolean(record.geo), termsVersion: record.termsVersion, termsHash: record.termsHash,
    termsStatus: record.termsStatus,
  };
}

export default {
  async fetch(request, env) {
    try {
      const response = await route(request, env);
      if (response.status === 101 && response.webSocket) {
        return response;
      }
      // Strict security headers on every API response; Pages `_headers` cannot cover these.
      const headers = new Headers(response.headers);
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
      if (!headers.has('content-type')) headers.set('content-type', 'application/json; charset=utf-8');
      // HEAD returns the GET status and headers with no body.
      return new Response(request.method === 'HEAD' ? null : response.body, {
        status: response.status, headers, webSocket: response.webSocket,
      });
    } catch (error) {
      const raw = String(error?.message || '');
      if (raw === 'body-too-large') return json(413, { ok: false, code: 'body-too-large' });
      if (raw === 'body-invalid') return json(400, { ok: false, code: 'body-invalid' });
      return json(500, { ok: false, code: 'internal-error' });
    }
  },
  async scheduled(_controller, env, ctx) {
    const at = new Date().toISOString();
    ctx.waitUntil(env.DB.prepare('DELETE FROM relay_request_index WHERE expires_at <= ?').bind(at).run().catch(() => {}));
    ctx.waitUntil(env.DB.prepare('DELETE FROM relay_rate_limits WHERE window_start < ?')
      .bind(Date.now() - 24 * 60 * 60_000).run().catch(() => {}));
    const rvDb = env.REMOTE_VAULT_DB || env.DB;
    if (rvDb && typeof rvDb.prepare === 'function') {
      ctx.waitUntil(import('./remote-vault-core.mjs')
        .then(({ createD1RemoteVaultStore }) => createD1RemoteVaultStore(rvDb, env?.REMOTE_VAULT_BUCKET ?? null).pruneExpired())
        .catch(() => {}));
    }
    const tenant = demoTenant(env);
    if (tenant && env.PHARMACY) {
      ctx.waitUntil(doJson(stubFor(env, tenant), '/cleanup', {}).catch(() => {}));
    }
  },
};
