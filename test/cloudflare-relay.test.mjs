// Real-runtime tests for the Cloudflare relay: Miniflare/workerd, D1, SQLite-backed Durable Objects
// and hibernating WebSockets. Nothing here mocks Express or the authority store.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { startRelay } from './helpers/cloudflare-relay.mjs';
import { hmacSha256, originAllowed, sha256 } from '../cloudflare/worker/util.mjs';
import { PharmacyRelay } from '../cloudflare/worker/pharmacy.mjs';
import { PublicInboxHub } from '../cloudflare/worker/public-inbox-hub.mjs';
import { generateIdentity, sealRequest, openRequest, openResponse } from '../clinical/shared/envelope.mjs';
import { onRequest as pagesRelay } from '../functions/relay/v1/[[path]].js';
import workerEntry from '../cloudflare/worker/index.mjs';

const BASE = 'http://localhost';
const TOKEN = 'test-operator-token-0123456789abcdef';
const FIXTURE_KEY = 'test-fixture-write-key-0123456789abcdef';
const DEMO_TOKEN = 'test-demo-access-token-0123456789';
const JSON_HEADERS = { 'content-type': 'application/json', origin: BASE };
let mf;
let db;
let counter = 0;
let demoSeed = null;

before(async () => {
  const started = await startRelay({
    DEMO_TENANT: 'demo-lac-mauve', DEMO_ACCESS_TOKEN: DEMO_TOKEN,
    DEMO_EXPIRES_AT: '2099-01-01T00:00:00.000Z',
  });
  mf = started.mf;
  db = started.db;
});

after(async () => { await mf.dispose(); });

async function admin(path, body = null, method = body ? 'POST' : 'GET') {
  const response = await mf.dispatchFetch(`${BASE}/relay/v1/admin${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function json(path, { method = 'GET', body, headers = {}, dispatcher = mf } = {}) {
  const response = await dispatcher.dispatchFetch(`${BASE}${path}`, {
    method,
    headers: { ...(body ? JSON_HEADERS : {}), ...(path === '/relay/v1/registration-requests' ? { authorization: `Bearer ${TOKEN}`, 'x-fixture-key': FIXTURE_KEY } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { response, body: await response.json().catch(() => null) };
}

async function viaPages(path, { method = 'GET', body, headers = {}, dispatcher = mf } = {}) {
  const response = await pagesRelay({
    request: new Request(`${BASE}${path}`, {
      method,
      headers: { ...(body ? JSON_HEADERS : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env: {
      PUBLIC_ORIGIN: BASE,
      RELAY: {
        fetch: async (req) => {
          const rawBody = req.method === 'GET' || req.method === 'HEAD' || !req.body ? undefined : await req.arrayBuffer();
          return dispatcher.dispatchFetch(req.url, {
            method: req.method,
            headers: Object.fromEntries(req.headers.entries()),
            body: rawBody,
          });
        },
      },
    },
  });
  return { response, body: await response.json().catch(() => null) };
}

async function terms() {
  return (await json('/relay/v1/terms')).body.terms;
}

async function seedApproved({ id, phone, postalCode = 'H0H 0H0' } = {}) {
  counter += 1;
  const pharmacyId = id ?? `pharmacie-${counter}`;
  const identity = await generateIdentity();
  const phoneNumber = phone ?? `51455501${String(100 + (counter % 100)).slice(-2)}`;
  const facilityId = `FAC-${counter}`;
  const reference = `reg_${counter.toString(36).padStart(8, '0')}${'x'.repeat(8)}`;
  const added = await admin('/pharmacies', {
    id: pharmacyId, name: `Pharmacie ${counter}`, address: `${counter} rue Fictive`,
    city: 'Montréal', postalCode, phone: phoneNumber,
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const enrollment = await admin(`/pharmacies/${pharmacyId}/enroll`, { createdBy: 'test' });
  assert.equal(enrollment.status, 201, JSON.stringify(enrollment.body));
  const enrolled = await json('/relay/v1/enroll', {
    method: 'POST',
    body: { token: enrollment.body.enrollmentToken, keyId: identity.keyId, publicJwk: identity.publicJwk },
  });
  assert.equal(enrolled.response.status, 201, JSON.stringify(enrolled.body));
  const current = await terms();
  const registration = await json('/relay/v1/registration-requests', {
    method: 'POST',
    headers: { 'cf-connecting-ip': `198.51.100.${counter}` },
    body: {
      name: `Pharmacie ${counter}`, address: `${counter} rue Fictive`, city: 'Montréal',
      postalCode, phone: phoneNumber, ownerName: `Propriétaire ${counter}`,
      representative: `Représentant ${counter}`, representativeRole: 'propriétaire', consent: true,
      terms: {
        accepted: true, version: current.version, representative: `Représentant ${counter}`,
        declaredAuthority: true, fallbackAcknowledged: true,
      },
    },
  });
  assert.equal(registration.response.status, 201, JSON.stringify(registration.body));
  const reviewed = await admin(`/registrations/${registration.body.reference}/review`, {
    owner: {
      name: `Propriétaire ${counter}`, licenseReference: `OPQ-${counter}`,
      sourceUrl: `https://example.ca/owner/${counter}`, retrievedAt: new Date().toISOString(),
      status: 'verified-current',
    },
    establishment: {
      facilityId, name: `Pharmacie ${counter}`, address: `${counter} rue Fictive`, city: 'Montréal',
      postalCode, phone: phoneNumber, sourceUrl: `https://example.ca/establishment/${counter}`,
      retrievedAt: new Date().toISOString(),
    },
    reviewedBy: 'test-operator',
  });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
  const approved = await admin(`/registrations/${registration.body.reference}/approve`, {
    callbackAt: new Date().toISOString(), callbackBy: 'test-operator', callbackReference: `call-${counter}`,
    representative: `Représentant ${counter}`, authority: 'owner', connectorIntent: 'initial',
    connectorId: enrolled.body.connectorId, keyId: identity.keyId, targetPharmacyId: pharmacyId,
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const key = await admin(`/connectors/${enrolled.body.connectorId}/approve-key`, {
    keyId: identity.keyId, reference: registration.body.reference,
  });
  assert.equal(key.status, 200, JSON.stringify(key.body));
  const verified = await admin(`/pharmacies/${pharmacyId}/verify`, { reference: registration.body.reference });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  return {
    pharmacyId, identity, phone: phoneNumber, reference: registration.body.reference,
    connector: { id: enrolled.body.connectorId, secret: enrolled.body.secret },
    authorization: `Bearer ${enrolled.body.connectorId}.${enrolled.body.secret}`,
  };
}

async function enqueue(seed, { requestId, operation = 'intake.verifyKey', payload = { hello: 'synthetic' }, ttlMs = 60_000 } = {}) {
  const id = requestId ?? `req_${counter}_${Math.random().toString(36).slice(2)}${Date.now()}`;
  const sealed = await sealRequest({
    pharmacyId: seed.pharmacyId, keyId: seed.identity.keyId,
    recipientPublicJwk: seed.identity.publicJwk, operation, payload, requestId: id, ttlMs,
  });
  const start = await json('/relay/v1/requests', {
    method: 'POST', body: { pharmacyId: seed.pharmacyId, header: sealed.header, envelope: sealed.envelope },
  });
  return { requestId: id, sealed, start };
}

async function inbox(seed, wait = 0) {
  const response = await mf.dispatchFetch(`${BASE}/relay/v1/connector/inbox?wait=${wait}`, {
    headers: { authorization: seed.authorization, origin: BASE },
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

test('health and readiness are truthful and a config flag cannot mark real-patient readiness', async () => {
  const response = await json('/relay/v1/health');
  assert.equal(response.response.status, 200);
  assert.equal(response.body.realPatientData, false);
  assert.equal(response.body.holdsPrivateKeys, false);
  assert.equal(response.body.readiness.realPatientReady, false);
  assert.equal(response.response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.response.headers.get('cache-control'), 'no-store');
  assert.equal(response.response.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(response.body.readiness.gates.every((gate) => gate.status === 'unresolved'));
  const sneaky = await startRelay({ REAL_PATIENT_READY: 'true', CLINICAL_READY: 'true' });
  try {
    const answer = await sneaky.mf.dispatchFetch(`${BASE}/relay/v1/health`);
    const body = await answer.json();
    assert.equal(body.readiness.realPatientReady, false);
    assert.deepEqual(body.readiness.ignoredReadinessConfiguration.sort(), ['CLINICAL_READY', 'REAL_PATIENT_READY']);
  } finally { await sneaky.mf.dispose(); }
});

test('a real-activation policy is refused even with an otherwise valid operator token', async () => {
  const strict = await startRelay({ ACTIVATION_POLICY: 'real' });
  try {
    const response = await strict.mf.dispatchFetch(`${BASE}/relay/v1/admin/pharmacies/pharmacie-x/verify`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ reference: 'reg_12345678' }),
    });
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.code, 'real-activation-blocked');
    assert.equal(body.readiness.realPatientReady, false);
  } finally { await strict.mf.dispose(); }
});

test('the terms are an operational v1 and a stale or substituted acceptance is refused', async () => {
  const current = await terms();
  assert.equal(current.status, 'active');
  assert.equal(current.legalReview?.state, 'operational-v1');
  assert.match(current.hash, /^[a-f0-9]{64}$/);
  const again = await terms();
  assert.equal(again.hash, current.hash);
  const identity = await generateIdentity();
  const pharmacy = `terms-${++counter}`;
  await admin('/pharmacies', { id: pharmacy, name: 'Terms Pharmacy', phone: '5145550101' });
  const enrollment = await admin(`/pharmacies/${pharmacy}/enroll`, {});
  const enrolled = await json('/relay/v1/enroll', {
    method: 'POST', body: { token: enrollment.body.enrollmentToken, keyId: identity.keyId, publicJwk: identity.publicJwk },
  });
  assert.equal(enrolled.response.status, 201);
  const baseClaim = {
    name: 'Terms Pharmacy', address: '1 rue', city: 'Montréal', postalCode: 'H0H 0H0',
    phone: '5145550101', ownerName: 'Owner', representative: 'Rep', representativeRole: 'owner', consent: true,
  };
  const stale = await json('/relay/v1/registration-requests', {
    method: 'POST',
    body: { ...baseClaim, terms: { accepted: true, version: '2020-01-01-old', representative: 'Rep', declaredAuthority: true, fallbackAcknowledged: true } },
  });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.body.code, 'terms-version-stale');
  const untrusted = await json('/relay/v1/registration-requests', {
    method: 'POST',
    body: { ...baseClaim, terms: { accepted: true, version: current.version, hash: 'f'.repeat(64), representative: 'Rep', declaredAuthority: true, fallbackAcknowledged: true } },
  });
  assert.equal(untrusted.response.status, 400);
  assert.equal(untrusted.body.code, 'terms-hash-mismatch');
  const noFallback = await json('/relay/v1/registration-requests', {
    method: 'POST',
    body: { ...baseClaim, terms: { accepted: true, version: current.version, representative: 'Rep', declaredAuthority: true, fallbackAcknowledged: false } },
  });
  assert.equal(noFallback.response.status, 400);
  assert.equal(noFallback.body.code, 'terms-fallback-acknowledgement-required');
  const accepted = await json('/relay/v1/registration-requests', {
    method: 'POST',
    body: { ...baseClaim, terms: { accepted: true, version: current.version, representative: 'Rep', declaredAuthority: true, fallbackAcknowledged: true } },
  });
  assert.equal(accepted.response.status, 201, JSON.stringify(accepted.body));
  const stored = await admin(`/terms-acceptances?reference=${accepted.body.reference}`);
  assert.equal(stored.status, 200);
  assert.equal(stored.body.acceptances.length, 1);
  assert.equal(stored.body.acceptances[0].terms_version, current.version);
  assert.equal(stored.body.acceptances[0].terms_hash, current.hash);
  assert.equal(stored.body.acceptances[0].fallback_acknowledged, 1);
  // No pre-ticked/backfilled acceptance exists for an unrelated pharmacy.
  const none = await admin(`/terms-acceptances?reference=reg_not_a_real_reference`);
  assert.equal(none.body.acceptances.length, 0);
});

test('server-side terms version is bound to the exact presented payload and no hash is trusted from the client', async () => {
  const current = await terms();
  const raw = JSON.stringify(current).toLowerCase();
  // Operational v1 preserves Québec mandatory law and states no guaranteed deadline.
  assert.match(raw, /loi 25/);
  assert.match(raw, /préjudice corporel/);
  assert.match(raw, /faute lourde/);
  assert.match(raw, /aucun délai/);
});

test('full browser/connector round trip preserves opaque envelopes and one-time poll consumption', async () => {
  const seed = await seedApproved();
  const { requestId, sealed, start } = await enqueue(seed, { payload: { synthetic: 'value-123' } });
  assert.equal(start.response.status, 202, JSON.stringify(start.body));

  const firstInbox = await inbox(seed);
  assert.equal(firstInbox.status, 200);
  assert.equal(firstInbox.body.requests.length, 1);
  const delivered = firstInbox.body.requests[0];
  assert.equal(delivered.requestId, requestId);
  assert.equal(JSON.stringify(delivered).includes('value-123'), false, 'relay never sees plaintext');

  // A lost response is replayable: the durable row is redelivered on the next inbox read.
  const replayInbox = await inbox(seed);
  assert.equal(replayInbox.body.requests.length, 1);
  assert.equal(replayInbox.body.requests[0].requestId, requestId);

  const opened = await openRequest({
    pharmacyId: seed.pharmacyId, privateJwk: seed.identity.privateJwk,
    header: delivered.header, envelope: delivered.envelope,
  });
  assert.deepEqual(opened.payload, { synthetic: 'value-123' });
  const reply = await opened.reply({ ok: true, echo: 'response-456' });
  const stored = await json(`/relay/v1/connector/responses/${requestId}`, {
    method: 'POST', body: reply, headers: { authorization: seed.authorization, origin: BASE },
  });
  assert.equal(stored.response.status, 200, JSON.stringify(stored.body));

  const wrongToken = await json(`/relay/v1/responses/${requestId}`, { headers: { 'x-relay-poll': 'x'.repeat(40) } });
  assert.equal(wrongToken.response.status, 404);

  const poll = await json(`/relay/v1/responses/${requestId}`, { headers: { 'x-relay-poll': start.body.pollToken } });
  assert.equal(poll.response.status, 200);
  assert.equal(poll.body.state, 'ready');
  assert.equal(JSON.stringify(poll.body).includes('response-456'), false, 'response body stays encrypted');
  const answer = await openResponse({ session: sealed.session, header: poll.body.header, envelope: poll.body.envelope });
  assert.deepEqual(answer.payload, { ok: true, echo: 'response-456' });

  const replay = await json(`/relay/v1/responses/${requestId}`, { headers: { 'x-relay-poll': start.body.pollToken } });
  assert.equal(replay.response.status, 404, 'a consumed poll token cannot fetch twice');

  // D1 routing metadata contains no ciphertext and no plaintext.
  const row = await db.prepare('SELECT * FROM relay_request_index WHERE request_id = ?').bind(requestId).first();
  assert.equal(row.pharmacy_id, seed.pharmacyId);
  const columns = Object.keys(row).join(',');
  assert.equal(/header|envelope|poll|ct|iv/i.test(columns), false);
});

test('cross-pharmacy, wrong-key and wrong-bearer access is refused', async () => {
  const a = await seedApproved();
  const b = await seedApproved();

  // Wrong bearer.
  const denied = await mf.dispatchFetch(`${BASE}/relay/v1/connector/inbox`, { headers: { authorization: 'Bearer nope.nope' } });
  assert.equal(denied.status, 401);

  // Request addressed to A but sealed with B's key.
  const sealed = await sealRequest({
    pharmacyId: a.pharmacyId, keyId: b.identity.keyId, recipientPublicJwk: b.identity.publicJwk,
    operation: 'intake.verifyKey', payload: { cross: true }, requestId: `req_cross_${Date.now()}`, ttlMs: 60_000,
  });
  const crossed = await json('/relay/v1/requests', {
    method: 'POST', body: { pharmacyId: a.pharmacyId, header: sealed.header, envelope: sealed.envelope },
  });
  assert.equal(crossed.response.status, 400);
  assert.equal(crossed.body.code, 'request-key-unknown');

  // B cannot see A's queue and cannot answer A's request.
  const { requestId } = await enqueue(a);
  const inboxB = await inbox(b);
  assert.equal(inboxB.body.requests.length, 0);
  const fakeReply = {
    header: {
      v: 1, pharmacyId: a.pharmacyId, keyId: a.identity.keyId, requestId,
      operation: 'response', ok: true, issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
    envelope: { iv: 'a'.repeat(16), ct: 'b'.repeat(32) },
  };
  const refused = await json(`/relay/v1/connector/responses/${requestId}`, {
    method: 'POST', body: fakeReply, headers: { authorization: b.authorization, origin: BASE },
  });
  assert.equal(refused.response.status === 409 || refused.response.status === 400, true);
  assert.ok(['request-unavailable', 'response-invalid'].includes(refused.body.code));
});

test('revocation while a request is queued closes delivery and leaves no false receipt', async () => {
  const seed = await seedApproved();
  const { requestId, start } = await enqueue(seed);
  assert.equal(start.response.status, 202);
  const revoked = await admin(`/connectors/${seed.connector.id}/revoke`, {});
  assert.equal(revoked.status, 200);
  const denied = await inbox(seed);
  assert.equal(denied.status, 401);
  const poll = await json(`/relay/v1/responses/${requestId}`, { headers: { 'x-relay-poll': start.body.pollToken } });
  assert.equal(poll.response.status, 202, 'no response was accepted; the browser must not see success');
  const directory = await json('/relay/v1/directory?limit=100');
  assert.equal(directory.body.pharmacies.some((pharmacy) => pharmacy.id === seed.pharmacyId), false);
});

test('expiry is enforced on read even before physical cleanup', async () => {
  const seed = await seedApproved();
  const { requestId, start } = await enqueue(seed, { ttlMs: 5_000 });
  assert.equal(start.response.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 5_200));
  const inboxAfter = await inbox(seed);
  assert.equal(inboxAfter.body.requests.length, 0);
  const poll = await json(`/relay/v1/responses/${requestId}`, { headers: { 'x-relay-poll': start.body.pollToken } });
  assert.equal(poll.response.status, 410);
  assert.equal(poll.body.code, 'request-expired');
});

test('per-pharmacy inflight is bounded and duplicate ids do not consume another slot', async () => {
  const namespace = await mf.getDurableObjectNamespace('PHARMACY');
  const stub = namespace.get(namespace.idFromName('pharmacie-busy'));
  const frame = (requestId) => ({
    requestId, pollHash: 'p'.repeat(64), keyId: 'a'.repeat(32),
    header: { v: 1, requestId }, envelope: { iv: 'i'.repeat(16), ct: 'c'.repeat(16) },
    expiresAt: new Date(Date.now() + 60_000).toISOString(), limit: 1,
  });
  const first = await stub.fetch('https://do/enqueue', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(frame('req_busy_1')),
  });
  assert.equal(first.status, 202);
  const duplicate = await stub.fetch('https://do/enqueue', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(frame('req_busy_1')),
  });
  assert.equal(duplicate.status, 202, 'an idempotent retry is not a second inflight request');
  const second = await stub.fetch('https://do/enqueue', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(frame('req_busy_2')),
  });
  assert.equal(second.status, 429);
  assert.equal((await second.json()).code, 'pharmacy-busy');
});

test('malformed, oversized and replayed requests are bounded', async () => {
  const seed = await seedApproved();
  const malformed = await json('/relay/v1/requests', { method: 'POST', body: { pharmacyId: seed.pharmacyId } });
  assert.equal(malformed.response.status, 400);
  assert.equal(malformed.body.code, 'request-invalid');

  const oversized = await mf.dispatchFetch(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ pharmacyId: seed.pharmacyId, padding: 'x'.repeat(140_000) }),
  });
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).code, 'body-too-large');

  const { requestId } = await enqueue(seed);
  const duplicate = await enqueue(seed, { requestId });
  assert.equal(duplicate.start.response.status, 409);
  assert.equal(duplicate.start.body.code, 'request-replayed');

  const noOrigin = await mf.dispatchFetch(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ pharmacyId: seed.pharmacyId }),
  });
  assert.equal(noOrigin.status, 403);
  assert.equal((await noOrigin.json()).code, 'origin-refused');
});

test('connector POSTs without an Origin header are accepted while foreign, "null" and empty origins are refused', async () => {
  const seed = await seedApproved();
  const post = (path, body, headers) => mf.dispatchFetch(`${BASE}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });

  // Enrollment is connector-side: the CLI sends no Origin at all.
  const enrollment = await admin(`/pharmacies/${seed.pharmacyId}/enroll`, { expiresInMs: 120_000 });
  assert.equal(enrollment.status, 201, JSON.stringify(enrollment.body));
  const identity = await generateIdentity();
  const enrolled = await post('/relay/v1/enroll', {
    token: enrollment.body.enrollmentToken, keyId: identity.keyId, publicJwk: identity.publicJwk,
  });
  assert.equal(enrolled.status, 201);
  const enrolledBody = await enrolled.json();
  assert.equal(enrolledBody.ok, true);

  const connectorAuthorization = `Bearer ${enrolledBody.connectorId}.${enrolledBody.secret}`;
  const unpublished = await post('/relay/v1/connector/profile', { publish: false }, { authorization: connectorAuthorization });
  assert.equal(unpublished.status, 200, JSON.stringify(await unpublished.json()));
  const unpubSubmit = await enqueue(seed);
  assert.equal(unpubSubmit.start.response.status, 404);
  const profileRow = await db.prepare(
    'SELECT name, address, city, postal_code, phone FROM relay_pharmacies WHERE id = ?',
  ).bind(seed.pharmacyId).first();
  const profile = await post('/relay/v1/connector/profile', {
    name: profileRow.name, address: profileRow.address, city: profileRow.city,
    postalCode: profileRow.postal_code, phone: profileRow.phone, publish: true,
  }, { authorization: connectorAuthorization });
  assert.equal(profile.status, 200, JSON.stringify(await profile.json()));

  const key = await post('/relay/v1/connector/key', {
    keyId: seed.identity.keyId, publicJwk: seed.identity.publicJwk,
  }, { authorization: seed.authorization });
  assert.equal(key.status, 200);

  const { requestId, sealed } = await enqueue(seed);
  const opened = await openRequest({
    pharmacyId: seed.pharmacyId, privateJwk: seed.identity.privateJwk,
    header: sealed.header, envelope: sealed.envelope,
  });
  const reply = await opened.reply({ ok: true, noOrigin: true });
  const answered = await post(`/relay/v1/connector/responses/${requestId}`, {
    header: reply.header, envelope: reply.envelope,
  }, { authorization: seed.authorization });
  assert.equal(answered.status, 200, JSON.stringify(await answered.json()));

  // An absent Origin is not the same as a literal "null" or a foreign origin.
  for (const origin of ['https://evil.example', 'null']) {
    const refused = await post('/relay/v1/connector/profile', { publish: false }, { authorization: connectorAuthorization, origin });
    assert.equal(refused.status, 403, JSON.stringify(origin));
    assert.equal((await refused.json()).code, 'origin-refused', JSON.stringify(origin));
  }
  // Miniflare's dispatchFetch drops an empty header value, so that exact case is asserted on the helper.
  assert.equal(originAllowed({ headers: new Headers({ origin: '' }) }, BASE), false);
  assert.equal(originAllowed({ headers: new Headers({ origin: 'null' }) }, BASE), false);
  assert.equal(originAllowed({ headers: new Headers() }, BASE), true);
});

test('an enrollment TTL is validated so Date#toISOString cannot throw a 500', async () => {
  const seed = await seedApproved();
  for (const expiresInMs of ['not-a-number', -1, 0, 59_999, 1e15, 30 * 24 * 60 * 60_000 + 1]) {
    const response = await admin(`/pharmacies/${seed.pharmacyId}/enroll`, { expiresInMs });
    assert.equal(response.status, 400, String(expiresInMs));
    assert.equal(response.body.code, 'enrollment-ttl-invalid', String(expiresInMs));
  }
  assert.equal((await admin(`/pharmacies/${seed.pharmacyId}/enroll`, { expiresInMs: 120_000 })).status, 201);
  assert.equal((await admin(`/pharmacies/${seed.pharmacyId}/enroll`, { createdBy: 'test' })).status, 201);
});

test('an oversized admin body answers 413 on the admin write routes', async () => {
  const padding = 'x'.repeat(70_000);
  const added = await admin('/pharmacies', { id: 'pharmacie-trop-longue', padding });
  assert.equal(added.status, 413);
  assert.equal(added.body.code, 'body-too-large');
  const connector = await admin('/connectors/00000000-0000-0000-0000-000000000000/approve-key', { padding: 'x'.repeat(40_000) });
  assert.equal(connector.status, 413);
  assert.equal(connector.body.code, 'body-too-large');
});

test('the socket and the Durable Object bound a response to BODY_LIMIT_BYTES', async () => {
  const seed = await seedApproved();
  const upgrade = await mf.dispatchFetch(`${BASE}/relay/v1/connector/socket`, {
    headers: { upgrade: 'websocket', authorization: seed.authorization, origin: BASE },
  });
  assert.equal(upgrade.status, 101);
  const socket = upgrade.webSocket;
  socket.accept();
  const closes = [];
  socket.addEventListener('close', (event) => closes.push(event.code));
  socket.send(JSON.stringify({
    type: 'response', requestId: 'req_frame_too_large', header: {}, envelope: { iv: 'i'.repeat(16), ct: 'c'.repeat(140_000) },
  }));
  for (let attempt = 0; attempt < 40 && !closes.length; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(closes.includes(1009), 'an oversized frame is refused, not parsed');

  const namespace = await mf.getDurableObjectNamespace('PHARMACY');
  const stub = namespace.get(namespace.idFromName(seed.pharmacyId));
  const big = await stub.fetch('https://do/response', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requestId: 'req_do_too_large', connectorId: seed.connector.id, credentialHash: 'x',
      header: {
        v: 1, pharmacyId: seed.pharmacyId, keyId: seed.identity.keyId, requestId: 'req_do_too_large',
        operation: 'response', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      envelope: { iv: 'i'.repeat(16), ct: 'c'.repeat(140_000) },
    }),
  });
  assert.equal(big.status, 409);
  assert.equal((await big.json()).code, 'response-too-large');
});

test('a socket whose credential hash no longer matches the connector receives no ciphertext', async () => {
  const seed = await seedApproved();
  const upgrade = await mf.dispatchFetch(`${BASE}/relay/v1/connector/socket`, {
    headers: { upgrade: 'websocket', authorization: seed.authorization, origin: BASE },
  });
  assert.equal(upgrade.status, 101);
  const socket = upgrade.webSocket;
  socket.accept();
  const messages = [];
  socket.addEventListener('message', (event) => messages.push(String(event.data)));
  const changed = await db.prepare('UPDATE relay_connectors SET secret_hash = ? WHERE id = ?').bind('f'.repeat(64), seed.connector.id).run();
  assert.equal(Number(changed.meta?.changes ?? 0), 1, 'the connector credential hash was replaced');
  assert.equal((await inbox(seed)).status, 401, 'the old credential is refused after the hash change');
  // Route the delivery through the Durable Object directly so the Worker's request rate limit cannot
  // mask the broadcast check. Miniflare does not surface the broadcast's `close(1008)`, so the assertion
  // is the observable security property: the stale socket capability receives no sealed request.
  const namespace = await mf.getDurableObjectNamespace('PHARMACY');
  const stub = namespace.get(namespace.idFromName(seed.pharmacyId));
  const enqueued = await stub.fetch('https://do/enqueue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requestId: 'req_stale_capability', pollHash: 'p'.repeat(64), keyId: seed.identity.keyId,
      header: { v: 1 }, envelope: { iv: 'i'.repeat(16), ct: 'c'.repeat(16) },
      expiresAt: new Date(Date.now() + 60_000).toISOString(), limit: 32,
    }),
  });
  assert.equal(enqueued.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(messages, [], 'a stale socket capability cannot receive ciphertext');
});

test('admin API is bearer-only and rejects a missing or wrong operator token', async () => {
  for (const authorization of [undefined, 'Bearer wrong-token-0123456789abcdefghij', 'Bearer ']) {
    const response = await mf.dispatchFetch(`${BASE}/relay/v1/admin/readiness`, {
      headers: authorization ? { authorization } : {},
    });
    assert.equal(response.status, 401);
  }
  const good = await mf.dispatchFetch(`${BASE}/relay/v1/admin/readiness`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(good.status, 200);
});

test('revocation while the socket is open refuses a late response and closes the socket', async () => {
  const seed = await seedApproved();
  const upgrade = await mf.dispatchFetch(`${BASE}/relay/v1/connector/socket`, {
    headers: { upgrade: 'websocket', authorization: seed.authorization, origin: BASE },
  });
  assert.equal(upgrade.status, 101);
  const socket = upgrade.webSocket;
  socket.accept();
  const messages = [];
  const closes = [];
  socket.addEventListener('message', (event) => messages.push(JSON.parse(String(event.data))));
  socket.addEventListener('close', (event) => closes.push(event.code));
  const { requestId } = await enqueue(seed);
  for (let attempt = 0; attempt < 40 && !messages.some((message) => message.type === 'request'); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const pushed = messages.find((message) => message.type === 'request');
  assert.ok(pushed);
  const opened = await openRequest({
    pharmacyId: seed.pharmacyId, privateJwk: seed.identity.privateJwk,
    header: pushed.request.header, envelope: pushed.request.envelope,
  });
  const reply = await opened.reply({ ok: true, late: true });
  const revoked = await admin(`/connectors/${seed.connector.id}/revoke`, {});
  assert.equal(revoked.status, 200);
  socket.send(JSON.stringify({ type: 'response', requestId, header: reply.header, envelope: reply.envelope }));
  for (let attempt = 0; attempt < 40 && !closes.length; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(closes.includes(1008), 'a revoked connector socket is closed without delivering a response');
});

test('hibernating WebSocket authenticates with connector headers and replays durable messages', async () => {
  const seed = await seedApproved();
  const denied = await mf.dispatchFetch(`${BASE}/relay/v1/connector/socket`, {
    headers: { upgrade: 'websocket', authorization: 'Bearer wrong.wrong' },
  });
  assert.equal(denied.status, 401);
  const upgrade = await mf.dispatchFetch(`${BASE}/relay/v1/connector/socket`, {
    headers: { upgrade: 'websocket', authorization: seed.authorization, origin: BASE },
  });
  assert.equal(upgrade.status, 101);
  assert.ok(upgrade.webSocket);
  const socket = upgrade.webSocket;
  socket.accept();
  const messages = [];
  socket.addEventListener('message', (event) => messages.push(JSON.parse(String(event.data))));
  socket.send(JSON.stringify({ type: 'ping' }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(messages.some((message) => message.type === 'pong'), true);

  const { requestId, start } = await enqueue(seed, { payload: { ws: true } });
  for (let attempt = 0; attempt < 40 && !messages.some((message) => message.type === 'request'); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const pushed = messages.find((message) => message.type === 'request');
  assert.ok(pushed, 'the durable request is pushed over the socket');
  assert.equal(pushed.request.requestId, requestId);
  assert.equal(JSON.stringify(pushed).includes('ws":true'), false, 'no plaintext on the socket');

  const opened = await openRequest({
    pharmacyId: seed.pharmacyId, privateJwk: seed.identity.privateJwk,
    header: pushed.request.header, envelope: pushed.request.envelope,
  });
  const reply = await opened.reply({ ok: true, over: 'socket' });
  socket.send(JSON.stringify({ type: 'response', requestId, header: reply.header, envelope: reply.envelope }));
  for (let attempt = 0; attempt < 40 && !messages.some((message) => message.type === 'response-accepted'); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(messages.some((message) => message.type === 'response-accepted'));
  const poll = await json(`/relay/v1/responses/${requestId}`, { headers: { 'x-relay-poll': start.body.pollToken } });
  assert.equal(poll.response.status, 200);
  assert.equal(poll.body.state, 'ready');
  socket.close(1000, 'done');
});

test('HD2 demo scope isolates founder traffic through Pages, enforces refusals and preserves replies on mid-poll revocation', async () => {
  const demo = await seedApproved({ id: 'demo-lac-mauve', phone: '5145550199' });
  demoSeed = demo;
  const setOrigin = await admin(`/pharmacies/${demo.pharmacyId}/staff-origin`, { origin: 'https://staff.lac-mauve.example' });
  assert.equal(setOrigin.status, 200, JSON.stringify(setOrigin.body));
  const originRow = await db.prepare('SELECT staff_origin FROM relay_pharmacies WHERE id = ?').bind(demo.pharmacyId).first();
  assert.equal(originRow.staff_origin, 'https://staff.lac-mauve.example');

  const initial = await db.prepare('SELECT published, demo_only FROM relay_pharmacies WHERE id = ?').bind(demo.pharmacyId).first();
  assert.deepEqual(initial, { published: 0, demo_only: 1 });
  const demoRowInfo = await db.prepare('SELECT name, address, city, postal_code, phone FROM relay_pharmacies WHERE id = ?').bind(demo.pharmacyId).first();
  const tryPublishDemo = await json('/relay/v1/connector/profile', {
    method: 'POST', headers: { authorization: demo.authorization },
    body: {
      publish: true, name: demoRowInfo.name, address: demoRowInfo.address,
      city: demoRowInfo.city, postalCode: demoRowInfo.postal_code, phone: demoRowInfo.phone,
    },
  });
  assert.equal(tryPublishDemo.response.status, 200);
  assert.deepEqual(tryPublishDemo.body, { ok: true, published: false });
  assert.deepEqual(await db.prepare('SELECT published, demo_only FROM relay_pharmacies WHERE id = ?').bind(demo.pharmacyId).first(), { published: 0, demo_only: 1 });
  const demoProfileEvents = await db.prepare('SELECT kind, meta_json FROM relay_events WHERE pharmacy_id = ?').bind(demo.pharmacyId).all();
  assert.equal((demoProfileEvents.results ?? []).some((e) => e.kind === 'connector-profile-published'), false);
  assert.equal((demoProfileEvents.results ?? []).some((e) => e.kind === 'connector-profile-updated' && JSON.parse(e.meta_json).published === false), true);
  const unpublishDemo = await json('/relay/v1/connector/profile', {
    method: 'POST', headers: { authorization: demo.authorization }, body: { publish: false },
  });
  assert.equal(unpublishDemo.response.status, 200);
  const demoRow = await db.prepare('SELECT published FROM relay_pharmacies WHERE id = ?').bind(demo.pharmacyId).first();
  assert.equal(Number(demoRow.published), 0);

  const foreignPublished = await seedApproved();
  const foreignUnpublished = await seedApproved();
  const unpublishForeign = await json('/relay/v1/connector/profile', {
    method: 'POST', headers: { authorization: foreignUnpublished.authorization }, body: { publish: false },
  });
  assert.equal(unpublishForeign.response.status, 200);

  // Seed one ready reply on foreignPublished so demo-session poll refusal can assert zero consumption.
  const foreignReq = await enqueue(foreignPublished, { payload: { foreign: 'keep-ready' } });
  assert.equal(foreignReq.start.response.status, 202);
  const foreignInbox = await inbox(foreignPublished);
  const foreignOpened = await openRequest({
    pharmacyId: foreignPublished.pharmacyId, privateJwk: foreignPublished.identity.privateJwk,
    header: foreignInbox.body.requests[0].header, envelope: foreignInbox.body.requests[0].envelope,
  });
  const foreignReply = await foreignOpened.reply({ ok: true, foreign: 'unconsumed' });
  assert.equal((await json(`/relay/v1/connector/responses/${foreignReq.requestId}`, {
    method: 'POST', headers: { authorization: foreignPublished.authorization }, body: foreignReply,
  })).response.status, 200);
  const foreignDo = (await mf.getDurableObjectNamespace('PHARMACY')).get((await mf.getDurableObjectNamespace('PHARMACY')).idFromName(foreignPublished.pharmacyId));

  // Anonymous callers see only published non-demo pharmacies and cannot access demo or unpublished tenants.
  const anonList = await viaPages('/relay/v1/directory?limit=100');
  assert.equal(anonList.response.status, 200);
  assert.equal(anonList.body.pharmacies.some((p) => p.id === demo.pharmacyId), false);
  assert.equal(anonList.body.pharmacies.some((p) => p.id === foreignUnpublished.pharmacyId), false);
  assert.equal(anonList.body.pharmacies.some((p) => p.id === foreignPublished.pharmacyId), true);
  assert.equal((await viaPages(`/relay/v1/directory/${demo.pharmacyId}`)).response.status, 404);
  assert.equal((await viaPages(`/relay/v1/directory/${foreignUnpublished.pharmacyId}`)).response.status, 404);

  const anonSealedDemo = await sealRequest({
    pharmacyId: demo.pharmacyId, keyId: demo.identity.keyId, recipientPublicJwk: demo.identity.publicJwk,
    operation: 'intake.submit', payload: { blocked: 'anon' }, requestId: `req_anon_demo_${Date.now()}`, ttlMs: 60_000,
  });
  const anonSubmitDemo = await viaPages('/relay/v1/requests', {
    method: 'POST', body: { pharmacyId: demo.pharmacyId, header: anonSealedDemo.header, envelope: anonSealedDemo.envelope },
  });
  assert.equal(anonSubmitDemo.response.status, 404);
  assert.equal(await db.prepare('SELECT request_id FROM relay_request_index WHERE request_id = ?').bind(anonSealedDemo.header.requestId).first(), null);

  const anonSubmitUnpub = await viaPages('/relay/v1/requests', {
    method: 'POST', body: { pharmacyId: foreignUnpublished.pharmacyId, header: anonSealedDemo.header, envelope: anonSealedDemo.envelope },
  });
  assert.equal(anonSubmitUnpub.response.status, 404);

  // Bootstrap secrets and invalid/unknown cookies never authorize data routes or fall back to public listings.
  for (const badHeaders of [
    { 'x-demo-access': DEMO_TOKEN },
    { authorization: `Bearer ${DEMO_TOKEN}` },
    { cookie: `ps_demo=${'f'.repeat(64)}` },
  ]) {
    const dir = await json('/relay/v1/directory?limit=100', { headers: badHeaders });
    assert.equal(dir.response.status, 401);
    assert.equal(dir.body.code, 'demo-session-invalid');
    const detail = await json(`/relay/v1/directory/${foreignPublished.pharmacyId}`, { headers: badHeaders });
    assert.equal(detail.response.status, 401);
    const submit = await json('/relay/v1/requests', {
      method: 'POST', headers: badHeaders,
      body: { pharmacyId: demo.pharmacyId, header: anonSealedDemo.header, envelope: anonSealedDemo.envelope },
    });
    assert.equal(submit.response.status, 401);
    assert.equal(await db.prepare('SELECT request_id FROM relay_request_index WHERE request_id = ?').bind(anonSealedDemo.header.requestId).first(), null);
  }
  const pagesBadCookie = await viaPages('/relay/v1/directory?limit=100', { headers: { cookie: `ps_demo=${'e'.repeat(64)}; other=1` } });
  assert.equal(pagesBadCookie.response.status, 401);

  // Issue session via Pages: wrong bearer is refused, valid bearer yields an HttpOnly cookie.
  const badMint = await viaPages('/relay/v1/demo/session', {
    method: 'POST', headers: { authorization: `Bearer ${DEMO_TOKEN}x`, 'cf-connecting-ip': '198.51.100.201' },
  });
  assert.equal(badMint.response.status, 403);
  assert.equal(badMint.body.code, 'demo-unauthorized');

  const mint = await viaPages('/relay/v1/demo/session', {
    method: 'POST', headers: { authorization: `Bearer ${DEMO_TOKEN}`, 'cf-connecting-ip': '198.51.100.202' },
  });
  assert.equal(mint.response.status, 200, JSON.stringify(mint.body));
  const setCookie = mint.response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /ps_demo=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Path=\/relay\/v1/);
  const cookie = setCookie.split(';')[0];
  assert.notEqual(cookie, `ps_demo=${DEMO_TOKEN}`);
  const mixedCookie = `${cookie}; unrelated=strip-me`;

  // Authorized session sees only demo-lac-mauve with staffOrigin masked to null and cannot reach foreign tenants.
  const demoList = await viaPages('/relay/v1/directory?limit=100', { headers: { cookie: mixedCookie } });
  assert.equal(demoList.response.status, 200);
  assert.deepEqual(demoList.body.pharmacies.map((p) => p.id), [demo.pharmacyId]);
  assert.equal(demoList.body.pharmacies[0].staffOrigin, null);

  const demoDetail = await viaPages(`/relay/v1/directory/${demo.pharmacyId}`, { headers: { cookie: mixedCookie } });
  assert.equal(demoDetail.response.status, 200);
  assert.equal(demoDetail.body.pharmacy.staffOrigin, null);

  assert.equal((await viaPages(`/relay/v1/directory/${foreignPublished.pharmacyId}`, { headers: { cookie: mixedCookie } })).response.status, 404);
  const foreignSubmit = await viaPages('/relay/v1/requests', {
    method: 'POST', headers: { cookie: mixedCookie },
    body: { pharmacyId: foreignPublished.pharmacyId, header: anonSealedDemo.header, envelope: anonSealedDemo.envelope },
  });
  assert.equal(foreignSubmit.response.status, 404);
  assert.equal(await db.prepare('SELECT request_id FROM relay_request_index WHERE request_id = ?').bind(anonSealedDemo.header.requestId).first(), null);
  const foreignPoll = await viaPages(`/relay/v1/responses/${foreignReq.requestId}`, {
    headers: { cookie: mixedCookie, 'x-relay-poll': foreignReq.start.body.pollToken },
  });
  assert.equal(foreignPoll.response.status, 404);
  assert.equal((await (await foreignDo.fetch(`https://do/status?requestId=${encodeURIComponent(foreignReq.requestId)}`)).json()).state, 'ready');

  // Full Pages -> Worker -> connector -> Pages encrypted fictional intake & tracking round trip.
  const reqId1 = `req_demo_e2e_${Date.now()}`;
  const sealed1 = await sealRequest({
    pharmacyId: demo.pharmacyId, keyId: demo.identity.keyId, recipientPublicJwk: demo.identity.publicJwk,
    operation: 'intake.submit', payload: { patient: 'Fictif Lac Mauve', reason: 'renouvellement-demo' },
    requestId: reqId1, ttlMs: 60_000,
  });
  const submitted1 = await viaPages('/relay/v1/requests', {
    method: 'POST', headers: { cookie: mixedCookie },
    body: { pharmacyId: demo.pharmacyId, header: sealed1.header, envelope: sealed1.envelope },
  });
  assert.equal(submitted1.response.status, 202, JSON.stringify(submitted1.body));
  const pollToken1 = submitted1.body.pollToken;

  const demoInbox = await inbox(demo);
  assert.equal(demoInbox.status, 200);
  assert.equal(demoInbox.body.requests.length, 1);
  assert.equal(JSON.stringify(demoInbox.body).includes('Fictif Lac Mauve'), false);
  const opened1 = await openRequest({
    pharmacyId: demo.pharmacyId, privateJwk: demo.identity.privateJwk,
    header: demoInbox.body.requests[0].header, envelope: demoInbox.body.requests[0].envelope,
  });
  assert.deepEqual(opened1.payload, { patient: 'Fictif Lac Mauve', reason: 'renouvellement-demo' });
  const reply1 = await opened1.reply({ ok: true, receipt: 'REC-DEMO-1' });
  assert.equal((await json(`/relay/v1/connector/responses/${reqId1}`, {
    method: 'POST', headers: { authorization: demo.authorization }, body: reply1,
  })).response.status, 200);

  // Refusals before authorized poll must never consume the ready DO reply.
  const demoNamespace = await mf.getDurableObjectNamespace('PHARMACY');
  const demoDo = demoNamespace.get(demoNamespace.idFromName(demo.pharmacyId));
  assert.equal((await viaPages(`/relay/v1/responses/${reqId1}`, { headers: { 'x-relay-poll': pollToken1 } })).response.status, 404);
  assert.equal((await viaPages(`/relay/v1/responses/${reqId1}`, { headers: { cookie: `ps_demo=${'d'.repeat(64)}`, 'x-relay-poll': pollToken1 } })).response.status, 401);
  assert.equal((await json(`/relay/v1/responses/${reqId1}`, { headers: { 'x-demo-access': DEMO_TOKEN, 'x-relay-poll': pollToken1 } })).response.status, 401);
  assert.equal((await (await demoDo.fetch(`https://do/status?requestId=${encodeURIComponent(reqId1)}`)).json()).state, 'ready');

  const tracked1 = await viaPages(`/relay/v1/responses/${reqId1}`, { headers: { cookie: mixedCookie, 'x-relay-poll': pollToken1 } });
  assert.equal(tracked1.response.status, 200, JSON.stringify(tracked1.body));
  assert.equal(JSON.stringify(tracked1.body).includes('REC-DEMO-1'), false);
  const decrypted1 = await openResponse({ session: sealed1.session, header: tracked1.body.header, envelope: tracked1.body.envelope });
  assert.deepEqual(decrypted1.payload, { ok: true, receipt: 'REC-DEMO-1' });
  assert.equal((await viaPages(`/relay/v1/responses/${reqId1}`, { headers: { cookie: mixedCookie, 'x-relay-poll': pollToken1 } })).response.status, 404);

  // Mid-poll revocation via Pages DELETE must stop the waiting poll without consuming the ready reply.
  const reqId2 = `req_demo_revoke_${Date.now()}`;
  const sealed2 = await sealRequest({
    pharmacyId: demo.pharmacyId, keyId: demo.identity.keyId, recipientPublicJwk: demo.identity.publicJwk,
    operation: 'intake.submit', payload: { patient: 'Fictif Revocation' }, requestId: reqId2, ttlMs: 60_000,
  });
  const submitted2 = await viaPages('/relay/v1/requests', {
    method: 'POST', headers: { cookie: mixedCookie },
    body: { pharmacyId: demo.pharmacyId, header: sealed2.header, envelope: sealed2.envelope },
  });
  assert.equal(submitted2.response.status, 202);
  const pollToken2 = submitted2.body.pollToken;

  const pendingRevokePoll = viaPages(`/relay/v1/responses/${reqId2}?wait=4000`, {
    headers: { cookie: mixedCookie, 'x-relay-poll': pollToken2 },
  });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const revoke = await viaPages('/relay/v1/demo/session', {
    method: 'DELETE', headers: { cookie: mixedCookie, origin: BASE, 'cf-connecting-ip': '198.51.100.203' },
  });
  assert.equal(revoke.response.status, 200);
  assert.match(revoke.response.headers.get('set-cookie') ?? '', /ps_demo=;.*Max-Age=0/);

  const inbox2 = await inbox(demo);
  const item2 = inbox2.body.requests.find((r) => r.requestId === reqId2);
  assert.ok(item2);
  const opened2 = await openRequest({
    pharmacyId: demo.pharmacyId, privateJwk: demo.identity.privateJwk, header: item2.header, envelope: item2.envelope,
  });
  const reply2 = await opened2.reply({ ok: true, afterRevoke: 'REC-DEMO-2' });
  assert.equal((await json(`/relay/v1/connector/responses/${reqId2}`, {
    method: 'POST', headers: { authorization: demo.authorization }, body: reply2,
  })).response.status, 200);

  const revokedResult = await pendingRevokePoll;
  assert.equal(revokedResult.response.status, 401);
  assert.equal(revokedResult.body.code, 'demo-session-invalid');
  assert.equal((await (await demoDo.fetch(`https://do/status?requestId=${encodeURIComponent(reqId2)}`)).json()).state, 'ready');

  // Direct DO /poll with the revoked token hash also refuses without consuming the reply.
  const revokedTokenHash = await sha256(cookie.slice('ps_demo='.length));
  const directDoRevoked = await demoDo.fetch('https://do/poll', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: reqId2, pollHash: await sha256(pollToken2), demoTokenHash: revokedTokenHash }),
  });
  assert.equal(directDoRevoked.status, 401);
  assert.equal((await (await demoDo.fetch(`https://do/status?requestId=${encodeURIComponent(reqId2)}`)).json()).state, 'ready');

  // Revoked cookie fails closed on directory & submission too (never falling back to foreignPublished).
  assert.equal((await viaPages('/relay/v1/directory?limit=100', { headers: { cookie: mixedCookie } })).response.status, 401);
  assert.equal((await viaPages('/relay/v1/requests', {
    method: 'POST', headers: { cookie: mixedCookie },
    body: { pharmacyId: demo.pharmacyId, header: anonSealedDemo.header, envelope: anonSealedDemo.envelope },
  })).response.status, 401);

  // Minting a fresh session recovers the unconsumed reply for reqId2.
  const mint2 = await viaPages('/relay/v1/demo/session', {
    method: 'POST', headers: { authorization: `Bearer ${DEMO_TOKEN}`, 'cf-connecting-ip': '198.51.100.204' },
  });
  assert.equal(mint2.response.status, 200);
  const cookie2 = mint2.response.headers.get('set-cookie').split(';')[0];
  const recovered2 = await viaPages(`/relay/v1/responses/${reqId2}`, { headers: { cookie: cookie2, 'x-relay-poll': pollToken2 } });
  assert.equal(recovered2.response.status, 200);
  const decrypted2 = await openResponse({ session: sealed2.session, header: recovered2.body.header, envelope: recovered2.body.envelope });
  assert.deepEqual(decrypted2.payload, { ok: true, afterRevoke: 'REC-DEMO-2' });

  // Concurrent ready-reply poll vs DELETE /demo/session must agree strictly on linearizable order.
  const mintConc = await viaPages('/relay/v1/demo/session', {
    method: 'POST', headers: { authorization: `Bearer ${DEMO_TOKEN}`, 'cf-connecting-ip': '198.51.100.208' },
  });
  assert.equal(mintConc.response.status, 200);
  const cookieConc = mintConc.response.headers.get('set-cookie').split(';')[0];
  const reqIdConc = `req_demo_conc_${Date.now()}`;
  const sealedConc = await sealRequest({
    pharmacyId: demo.pharmacyId, keyId: demo.identity.keyId, recipientPublicJwk: demo.identity.publicJwk,
    operation: 'intake.submit', payload: { patient: 'Fictif Concurrent' }, requestId: reqIdConc, ttlMs: 60_000,
  });
  const submittedConc = await viaPages('/relay/v1/requests', {
    method: 'POST', headers: { cookie: cookieConc },
    body: { pharmacyId: demo.pharmacyId, header: sealedConc.header, envelope: sealedConc.envelope },
  });
  assert.equal(submittedConc.response.status, 202);
  const pollTokenConc = submittedConc.body.pollToken;
  const inboxConc = await inbox(demo);
  const itemConc = inboxConc.body.requests.find((r) => r.requestId === reqIdConc);
  assert.ok(itemConc);
  const openedConc = await openRequest({
    pharmacyId: demo.pharmacyId, privateJwk: demo.identity.privateJwk, header: itemConc.header, envelope: itemConc.envelope,
  });
  const replyConc = await openedConc.reply({ ok: true, concurrent: 'REC-DEMO-CONC' });
  assert.equal((await json(`/relay/v1/connector/responses/${reqIdConc}`, {
    method: 'POST', headers: { authorization: demo.authorization }, body: replyConc,
  })).response.status, 200);

  const [concPoll, concRevoke] = await Promise.all([
    viaPages(`/relay/v1/responses/${reqIdConc}`, { headers: { cookie: cookieConc, 'x-relay-poll': pollTokenConc } }),
    viaPages('/relay/v1/demo/session', {
      method: 'DELETE', headers: { cookie: cookieConc, origin: BASE, 'cf-connecting-ip': '198.51.100.209' },
    }),
  ]);
  assert.equal(concRevoke.response.status, 200);
  const concStateAfter = (await (await demoDo.fetch(`https://do/status?requestId=${encodeURIComponent(reqIdConc)}`)).json()).state;
  if (concPoll.response.status === 200) {
    assert.equal(concStateAfter, 'done');
    const decConc = await openResponse({ session: sealedConc.session, header: concPoll.body.header, envelope: concPoll.body.envelope });
    assert.deepEqual(decConc.payload, { ok: true, concurrent: 'REC-DEMO-CONC' });
  } else {
    assert.equal(concPoll.response.status, 401);
    assert.equal(concPoll.body.code, 'demo-session-invalid');
    assert.equal(concStateAfter, 'ready');
  }
  const postConcPoll = await viaPages(`/relay/v1/responses/${reqIdConc}`, {
    headers: { cookie: cookieConc, 'x-relay-poll': pollTokenConc },
  });
  assert.equal(postConcPoll.response.status, 401);
  assert.equal((await (await demoDo.fetch(`https://do/status?requestId=${encodeURIComponent(reqIdConc)}`)).json()).state, concStateAfter);
});

test('HD2 expired window, mid-poll session expiry, rollback closure and scheduled cleanup hold', async () => {
  assert.ok(demoSeed);
  // 1. Mid-poll session expiry on the active relay stops delivery without consuming the DO reply.
  const mintExp = await viaPages('/relay/v1/demo/session', {
    method: 'POST', headers: { authorization: `Bearer ${DEMO_TOKEN}`, 'cf-connecting-ip': '198.51.100.205' },
  });
  assert.equal(mintExp.response.status, 200);
  const cookieExp = mintExp.response.headers.get('set-cookie').split(';')[0];


  const reqExp = `req_demo_exp_${Date.now()}`;
  const sealedExp = await sealRequest({
    pharmacyId: demoSeed.pharmacyId, keyId: demoSeed.identity.keyId, recipientPublicJwk: demoSeed.identity.publicJwk,
    operation: 'intake.verifyKey', payload: { patient: 'Fictif Expiry' }, requestId: reqExp, ttlMs: 60_000,
  });
  const subExp = await viaPages('/relay/v1/requests', {
    method: 'POST', headers: { cookie: cookieExp },
    body: { pharmacyId: demoSeed.pharmacyId, header: sealedExp.header, envelope: sealedExp.envelope },
  });
  assert.equal(subExp.response.status, 202);
  const demoDo = (await mf.getDurableObjectNamespace('PHARMACY')).get((await mf.getDurableObjectNamespace('PHARMACY')).idFromName(demoSeed.pharmacyId));

  // A short local session exercises real clock expiry independently of the wider demo window.
  const shortToken = '1'.repeat(64);
  const expTokenHash = await sha256(shortToken);
  const expiresAt = Date.now() + 1500;
  assert.equal((await demoDo.fetch('https://do/demo-session/create', {
    method: 'POST', body: JSON.stringify({ tokenHash: expTokenHash, expiresAt }),
  })).status, 200);
  const pendingExpPoll = viaPages(`/relay/v1/responses/${reqExp}?wait=4000`, {
    headers: { cookie: `ps_demo=${shortToken}`, 'x-relay-poll': subExp.body.pollToken },
  });
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, expiresAt - Date.now() + 10)));
  const inboxExp = await inbox(demoSeed);
  const itemExp = inboxExp.body.requests.find((r) => r.requestId === reqExp);
  assert.ok(itemExp);
  const openedExp = await openRequest({
    pharmacyId: demoSeed.pharmacyId, privateJwk: demoSeed.identity.privateJwk,
    header: itemExp.header, envelope: itemExp.envelope,
  });
  const replyExp = await openedExp.reply({ ok: true, afterExp: 'REC-EXP' });
  assert.equal((await json(`/relay/v1/connector/responses/${reqExp}`, {
    method: 'POST', headers: { authorization: demoSeed.authorization }, body: replyExp,
  })).response.status, 200);

  const expiredResult = await pendingExpPoll;
  assert.equal(expiredResult.response.status, 401);
  assert.equal(expiredResult.body.code, 'demo-session-invalid');
  assert.equal((await (await demoDo.fetch(`https://do/status?requestId=${encodeURIComponent(reqExp)}`)).json()).state, 'ready');
  const directDoExpired = await demoDo.fetch('https://do/poll', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestId: reqExp, pollHash: await sha256(subExp.body.pollToken), demoTokenHash: expTokenHash }),
  });
  assert.equal(directDoExpired.status, 401);
  assert.equal((await (await demoDo.fetch(`https://do/status?requestId=${encodeURIComponent(reqExp)}`)).json()).state, 'ready');

  // 2. Expired DEMO_EXPIRES_AT relay with seeded unpublished demo + published foreign keeps demo hidden and rejects invalid/demo cookies.
  const expired = await startRelay({
    DEMO_TENANT: 'demo-lac-mauve', DEMO_ACCESS_TOKEN: DEMO_TOKEN,
    DEMO_EXPIRES_AT: '2020-01-01T00:00:00.000Z',
  });
  try {
    const seedTenant = async (id, phone, published) => {
      await expired.mf.dispatchFetch(`${BASE}/relay/v1/admin/pharmacies`, {
        method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id, name: `Pharmacie ${id}`, address: '1 rue Fictive', city: 'Montréal', postalCode: 'H0H 0H0', phone }),
      });
      const enr = await (await expired.mf.dispatchFetch(`${BASE}/relay/v1/admin/pharmacies/${id}/enroll`, {
        method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{}',
      })).json();
      const ident = await generateIdentity();
      const enrolled = await (await expired.mf.dispatchFetch(`${BASE}/relay/v1/enroll`, {
        method: 'POST', headers: JSON_HEADERS,
        body: JSON.stringify({ token: enr.enrollmentToken, keyId: ident.keyId, publicJwk: ident.publicJwk }),
      })).json();
      const at = new Date().toISOString();
      await expired.db.prepare('UPDATE relay_connector_keys SET approved_at = ? WHERE connector_id = ? AND key_id = ?').bind(at, enrolled.connectorId, ident.keyId).run();
      await expired.db.prepare('UPDATE relay_pharmacies SET active = 1, verified_at = ?, published = ? WHERE id = ?').bind(at, published ? 1 : 0, id).run();
      return { id, ident, authorization: `Bearer ${enrolled.connectorId}.${enrolled.secret}` };
    };
    const expDemo = await seedTenant('demo-lac-mauve', '5145550188', false);
    const expForeign = await seedTenant('foreign-exp', '5145550189', true);

    const session = await expired.mf.dispatchFetch(`${BASE}/relay/v1/demo/session`, {
      method: 'POST', headers: { ...JSON_HEADERS, authorization: `Bearer ${DEMO_TOKEN}` },
    });
    assert.equal(session.status, 403);
    assert.equal((await session.json()).code, 'demo-expired');
    for (const badHeaders of [{ 'x-demo-access': DEMO_TOKEN }, { cookie: `ps_demo=${'a'.repeat(64)}` }]) {
      const list = await expired.mf.dispatchFetch(`${BASE}/relay/v1/directory?limit=100`, { headers: badHeaders });
      assert.equal(list.status, 401);
      assert.equal((await list.json()).code, 'demo-session-invalid');
    }
    const anonList = await (await expired.mf.dispatchFetch(`${BASE}/relay/v1/directory?limit=100`)).json();
    assert.deepEqual(anonList.pharmacies.map((p) => p.id), [expForeign.id]);
    assert.equal(anonList.pharmacies.some((p) => p.id === expDemo.id), false);
  } finally {
    await expired.mf.dispose();
  }

  // 3. Rollback closure: removing DEMO_* bindings keeps unpublished demo tracking closed without consuming replies.
  const rollback = await startRelay();
  try {
    const rbId = 'demo-lac-mauve';
    await rollback.mf.dispatchFetch(`${BASE}/relay/v1/admin/pharmacies`, {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: rbId, name: 'Pharmacie du Lac Mauve', address: '1 rue Fictive', city: 'Montréal', postalCode: 'H0H 0H0', phone: '5145550177' }),
    });
    const rbEnr = await (await rollback.mf.dispatchFetch(`${BASE}/relay/v1/admin/pharmacies/${rbId}/enroll`, {
      method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{}',
    })).json();
    const rbIdent = await generateIdentity();
    const rbEnrolled = await (await rollback.mf.dispatchFetch(`${BASE}/relay/v1/enroll`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ token: rbEnr.enrollmentToken, keyId: rbIdent.keyId, publicJwk: rbIdent.publicJwk }),
    })).json();
    const at = new Date().toISOString();
    await rollback.db.prepare('UPDATE relay_connector_keys SET approved_at = ? WHERE connector_id = ? AND key_id = ?').bind(at, rbEnrolled.connectorId, rbIdent.keyId).run();
    await rollback.db.prepare('UPDATE relay_pharmacies SET active = 1, verified_at = ? WHERE id = ?').bind(at, rbId).run();

    // Adopt a previously published fixture. Its connector profile is the first write after configuration.
    const demoBindings = { DEMO_TENANT: rbId, DEMO_ACCESS_TOKEN: DEMO_TOKEN, DEMO_EXPIRES_AT: '2099-01-01T00:00:00Z' };
    const flags = async () => (await rollback.mf.getD1Database('DB')).prepare(
      'SELECT published, demo_only, active, verified_at FROM relay_pharmacies WHERE id = ?',
    ).bind(rbId).first();
    const beforeFlags = await flags();
    assert.equal(beforeFlags.published, 1);
    assert.equal(beforeFlags.demo_only, 0);
    await rollback.setBindings(demoBindings);
    const profileBody = {
      publish: true, name: 'Pharmacie du Lac Mauve', address: '1 rue Fictive',
      city: 'Montr\u00e9al', postalCode: 'H0H 0H0', phone: '5145550177',
    };
    const profile = await json('/relay/v1/connector/profile', {
      dispatcher: rollback.mf, method: 'POST', headers: { authorization: `Bearer ${rbEnrolled.connectorId}.${rbEnrolled.secret}` },
      body: profileBody,
    });
    assert.equal(profile.response.status, 200);
    assert.equal(profile.body.published, false);
    let rbFlags = await flags();
    assert.equal(rbFlags.published, 0);
    assert.equal(rbFlags.demo_only, 1);

    // CHECK constraint prevents setting published = 1 while demo_only = 1.
    await assert.rejects(() => rollback.mf.getD1Database('DB').then((d) => d.prepare('UPDATE relay_pharmacies SET published = 1 WHERE id = ?').bind(rbId).run()));

    // Defense-in-depth: even if DEMO_* bindings are removed out of order while the connector is still active,
    // demo_only keeps published = 0 across connector profile updates and hides the tenant publicly.
    await rollback.setBindings({});
    const unlinkedProfile = await json('/relay/v1/connector/profile', {
      dispatcher: rollback.mf, method: 'POST', headers: { authorization: `Bearer ${rbEnrolled.connectorId}.${rbEnrolled.secret}` },
      body: profileBody,
    });
    assert.equal(unlinkedProfile.response.status, 200);
    assert.equal(unlinkedProfile.body.published, false);
    rbFlags = await flags();
    assert.equal(rbFlags.published, 0);
    assert.equal(rbFlags.demo_only, 1);
    assert.deepEqual((await viaPages('/relay/v1/directory', { dispatcher: rollback.mf })).body.pharmacies, []);
    assert.equal((await viaPages(`/relay/v1/directory/${rbId}`, { dispatcher: rollback.mf })).response.status, 404);
    await rollback.setBindings(demoBindings);

    const rbMint = await viaPages('/relay/v1/demo/session', {
      dispatcher: rollback.mf, method: 'POST', headers: { authorization: `Bearer ${DEMO_TOKEN}` },
    });
    assert.equal(rbMint.response.status, 200);
    const rbCookie = rbMint.response.headers.get('set-cookie').split(';')[0];
    const rbTokenHash = await sha256(rbCookie.slice('ps_demo='.length));

    const rbReqId = `req_rb_${Date.now()}`;
    const rbPollToken = 'p'.repeat(48);
    const rbSealed = await sealRequest({
      pharmacyId: rbId, keyId: rbIdent.keyId, recipientPublicJwk: rbIdent.publicJwk,
      operation: 'intake.submit', payload: { rollback: true }, requestId: rbReqId, ttlMs: 60_000,
    });
    const rbDoNs = await rollback.mf.getDurableObjectNamespace('PHARMACY');
    const rbDo = rbDoNs.get(rbDoNs.idFromName(rbId));
    assert.equal((await rbDo.fetch('https://do/enqueue', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: rbReqId, pollHash: await sha256(rbPollToken), keyId: rbIdent.keyId,
        header: rbSealed.header, envelope: rbSealed.envelope, expiresAt: rbSealed.header.expiresAt, limit: 32,
        demoTokenHash: rbTokenHash,
      }),
    })).status, 202);
    const rbIndexed = await (await rollback.mf.getD1Database('DB')).prepare('SELECT pharmacy_id FROM relay_request_index WHERE request_id = ?')
      .bind(rbReqId).first();
    assert.equal(rbIndexed?.pharmacy_id, rbId);
    const rbOpened = await openRequest({
      pharmacyId: rbId, privateJwk: rbIdent.privateJwk, header: rbSealed.header, envelope: rbSealed.envelope,
    });
    const rbReply = await rbOpened.reply({ ok: true, rb: 'still-closed' });
    assert.equal((await rollback.mf.dispatchFetch(`${BASE}/relay/v1/connector/responses/${rbReqId}`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, authorization: `Bearer ${rbEnrolled.connectorId}.${rbEnrolled.secret}` },
      body: JSON.stringify({ header: rbReply.header, envelope: rbReply.envelope }),
    })).status, 200);

    // Ordered teardown step 1: close issuance, existing cookie fails closed without consuming ready reply.
    await rollback.setBindings({ ...demoBindings, DEMO_EXPIRES_AT: '2020-01-01T00:00:00Z' });
    assert.equal((await viaPages('/relay/v1/demo/session', {
      dispatcher: rollback.mf, method: 'POST', headers: { authorization: `Bearer ${DEMO_TOKEN}` },
    })).response.status, 403);
    assert.equal((await viaPages(`/relay/v1/responses/${rbReqId}`, {
      headers: { cookie: rbCookie, 'x-relay-poll': rbPollToken }, dispatcher: rollback.mf,
    })).response.status, 401);

    // Ordered teardown step 2: revoke connector and deactivate pharmacy while binding is present.
    for (const action of [`connectors/${rbEnrolled.connectorId}/revoke`, `pharmacies/${rbId}/deactivate`]) {
      const result = await json(`/relay/v1/admin/${action}`, {
        dispatcher: rollback.mf, method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: {},
      });
      assert.equal(result.response.status, 200);
    }
    rbFlags = await flags();
    assert.deepEqual(rbFlags, { published: 0, demo_only: 1, active: 0, verified_at: null });

    // Even with a future DEMO_EXPIRES_AT, a deactivated demo pharmacy refuses new sessions and DO sessions were cleared.
    await rollback.setBindings(demoBindings);
    const deactivatedMint = await viaPages('/relay/v1/demo/session', {
      dispatcher: rollback.mf, method: 'POST', headers: { authorization: `Bearer ${DEMO_TOKEN}` },
    });
    assert.equal(deactivatedMint.response.status, 404);
    assert.equal(deactivatedMint.body.code, 'demo-unavailable');
    const activeDoNs = await rollback.mf.getDurableObjectNamespace('PHARMACY');
    const activeDo = activeDoNs.get(activeDoNs.idFromName(rbId));
    assert.equal((await activeDo.fetch('https://do/demo-session/check', {
      method: 'POST', body: JSON.stringify({ tokenHash: rbTokenHash }),
    })).status, 401);

    // Ordered teardown step 3: remove DEMO_* bindings; demo remains unpublished/isolated and reply unconsumed.
    await rollback.setBindings({});
    rbFlags = await flags();
    assert.deepEqual(rbFlags, { published: 0, demo_only: 1, active: 0, verified_at: null });
    const rbList = await viaPages('/relay/v1/directory', { dispatcher: rollback.mf });
    assert.equal(rbList.response.status, 200);
    assert.deepEqual(rbList.body.pharmacies, []);
    assert.equal((await viaPages(`/relay/v1/directory/${rbId}`, { dispatcher: rollback.mf })).response.status, 404);
    const anonRbPoll = await viaPages(`/relay/v1/responses/${rbReqId}`, {
      headers: { 'x-relay-poll': rbPollToken }, dispatcher: rollback.mf,
    });
    assert.equal(anonRbPoll.response.status, 404);
    const staleCookieRbPoll = await viaPages(`/relay/v1/responses/${rbReqId}`, {
      headers: { cookie: rbCookie, 'x-relay-poll': rbPollToken }, dispatcher: rollback.mf,
    });
    assert.equal(staleCookieRbPoll.response.status, 401);
    const retiredNamespace = await rollback.mf.getDurableObjectNamespace('PHARMACY');
    const retiredDo = retiredNamespace.get(retiredNamespace.idFromName(rbId));
    assert.equal((await (await retiredDo.fetch(`https://do/status?requestId=${encodeURIComponent(rbReqId)}`)).json()).state, 'ready');
  } finally {
    await rollback.mf.dispose();
  }

  // 4. scheduled() prunes expired DO demo sessions and routing rows while retaining active DO demo sessions.
  const demoNs = await mf.getDurableObjectNamespace('PHARMACY');
  const demoStub = demoNs.get(demoNs.idFromName('demo-lac-mauve'));
  const expiredSessionHash = await sha256('expired-scheduled-session-token-0123456789');
  const activeSessionHash = await sha256('active-scheduled-session-token-01234567890');
  assert.equal((await demoStub.fetch('https://do/demo-session/create', {
    method: 'POST', body: JSON.stringify({ tokenHash: expiredSessionHash, expiresAt: Date.now() + 200 }),
  })).status, 200);
  assert.equal((await demoStub.fetch('https://do/demo-session/create', {
    method: 'POST', body: JSON.stringify({ tokenHash: activeSessionHash, expiresAt: Date.now() + 60_000 }),
  })).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 260));
  const nowIso = new Date().toISOString();
  const expiredIdx = `req_sched_exp_${Date.now()}`;
  const activeIdx = `req_sched_act_${Date.now()}`;
  await db.prepare('INSERT INTO relay_request_index (request_id, pharmacy_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(expiredIdx, 'demo-lac-mauve', nowIso, '2020-01-01T00:00:00.000Z').run();
  await db.prepare('INSERT INTO relay_request_index (request_id, pharmacy_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(activeIdx, 'demo-lac-mauve', nowIso, '2099-01-01T00:00:00.000Z').run();

  const waits = [];
  await workerEntry.scheduled({}, {
    DB: db,
    PHARMACY: demoNs,
    DEMO_TENANT: 'demo-lac-mauve',
    DEMO_ACCESS_TOKEN: DEMO_TOKEN,
    DEMO_EXPIRES_AT: '2099-01-01T00:00:00.000Z',
  }, { waitUntil: (promise) => waits.push(promise) });
  await Promise.all(waits);

  assert.equal(await db.prepare('SELECT request_id FROM relay_request_index WHERE request_id = ?').bind(expiredIdx).first(), null);
  assert.ok(await db.prepare('SELECT request_id FROM relay_request_index WHERE request_id = ?').bind(activeIdx).first());
  assert.equal((await demoStub.fetch('https://do/demo-session/check', {
    method: 'POST', body: JSON.stringify({ tokenHash: expiredSessionHash }),
  })).status, 401);
  assert.equal((await demoStub.fetch('https://do/demo-session/check', {
    method: 'POST', body: JSON.stringify({ tokenHash: activeSessionHash }),
  })).status, 200);
  // Confirm scheduled() already deleted the expired DO session row.
  const afterScheduledCleanup = await (await demoStub.fetch('https://do/cleanup', { method: 'POST' })).json();
  assert.equal(afterScheduledCleanup.deletedSessions, 0);
});

test('HD2 DO revocation completed during checkPollAuthority prevents consuming an already-ready reply', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const at = new Date().toISOString();
  const futureIso = '2099-01-01T00:00:00.000Z';
  const tenant = 'demo-lac-mauve';
  const requestId = `req_order_${Date.now()}`;
  const pollToken = 'r'.repeat(48);
  const pollHash = await sha256(pollToken);

  let authorityGate = null;
  let notifyAuthorityEntered = null;
  const dbStub = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM relay_pharmacies WHERE id = ?')) {
                notifyAuthorityEntered?.();
                return authorityGate ? await authorityGate : { active: 1, verified_at: at, published: 0, demo_only: 1 };
              }
              return null;
            },
            async run() {
              if (sql.startsWith('INSERT INTO relay_request_index')) return { meta: { changes: 1 } };
              return { meta: { changes: 0 } };
            },
          };
        },
      };
    },
  };

  const ctx = {
    id: { name: tenant },
    storage: {
      sql: {
        exec(query, ...params) {
          if (params.length === 0 && query.includes(';')) {
            sqlite.exec(query);
            return { toArray: () => [], rowsWritten: 0 };
          }
          const stmt = sqlite.prepare(query);
          const upper = query.trimStart().toUpperCase();
          if (upper.startsWith('SELECT') || /\bRETURNING\b/i.test(query)) {
            return { toArray: () => stmt.all(...params), rowsWritten: 0 };
          }
          const info = stmt.run(...params);
          return { toArray: () => [], rowsWritten: Number(info.changes ?? 0) };
        },
      },
      setAlarm: async () => {},
    },
    getWebSockets: () => [],
    waitUntil: () => {},
  };

  const relay = new PharmacyRelay(ctx, {
    DB: dbStub,
    DEMO_TENANT: tenant,
    DEMO_ACCESS_TOKEN: DEMO_TOKEN,
    DEMO_EXPIRES_AT: futureIso,
  });

  const mintSession = async (label) => {
    const hash = await sha256(label);
    const res = await relay.fetch(new Request('https://do/demo-session/create', {
      method: 'POST', body: JSON.stringify({ tokenHash: hash, expiresAt: Date.now() + 60_000 }),
    }));
    assert.equal(res.status, 200);
    return hash;
  };

  const enqueueHash = await mintSession('ordering-enqueue-token-0123456789');
  const enqueueRes = await relay.fetch(new Request('https://do/enqueue', {
    method: 'POST',
    body: JSON.stringify({
      requestId, pollHash, keyId: 'key-1',
      header: { v: 1, pharmacyId: tenant, requestId, operation: 'intake.submit' },
      envelope: { iv: 'iv', ct: 'ct' },
      expiresAt: futureIso, limit: 32, demoTokenHash: enqueueHash,
    }),
  }));
  assert.equal(enqueueRes.status, 202);
  sqlite.prepare("UPDATE requests SET state = 'ready', response_header_json = ?, response_envelope_json = ?, responded_at = ? WHERE request_id = ?")
    .run(JSON.stringify({ v: 1, requestId, operation: 'response' }), JSON.stringify({ iv: 'r-iv', ct: 'r-ct' }), at, requestId);

  const runPausedPollAndRevoke = async (revokePath, tokenHash) => {
    let resolveAuth;
    let resolveEntered;
    const entered = new Promise((resolve) => { resolveEntered = resolve; });
    authorityGate = new Promise((resolve) => { resolveAuth = resolve; });
    notifyAuthorityEntered = resolveEntered;

    const inflightPoll = relay.fetch(new Request('https://do/poll', {
      method: 'POST',
      body: JSON.stringify({ requestId, pollHash, demoTokenHash: tokenHash }),
    }));
    await entered;

    const revokeRes = await relay.fetch(new Request(`https://do${revokePath}`, {
      method: 'POST',
      body: revokePath.endsWith('/revoke') ? JSON.stringify({ tokenHash }) : '{}',
    }));
    assert.equal(revokeRes.status, 200);

    resolveAuth({ active: 1, verified_at: at, published: 0, demo_only: 1 });
    authorityGate = null;
    notifyAuthorityEntered = null;

    const pollRes = await inflightPoll;
    assert.equal(pollRes.status, 401);
    assert.equal((await pollRes.json()).code, 'demo-session-invalid');
    const status = await (await relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(requestId)}`))).json();
    assert.equal(status.state, 'ready');
  };

  // 1. Revoke single session while /poll awaits D1 checkPollAuthority on an already-ready reply.
  const hash1 = await mintSession('ordering-single-revoke-token-0123456789');
  await runPausedPollAndRevoke('/demo-session/revoke', hash1);

  // 2. Revoke all sessions while /poll awaits D1 checkPollAuthority on the same ready reply.
  const hash2 = await mintSession('ordering-revoke-all-token-0123456789');
  await runPausedPollAndRevoke('/demo-session/revoke-all', hash2);

  // 3. Verify alarm() prunes expired demo sessions while keeping active ones.
  const expiredAlarmHash = await sha256('ordering-alarm-expired-token-0123456789');
  sqlite.prepare('INSERT INTO demo_sessions (token_hash, expires_at) VALUES (?, ?)').run(expiredAlarmHash, Date.now() - 1000);
  const hash3 = await mintSession('ordering-recover-token-0123456789');
  await relay.alarm();
  assert.equal(sqlite.prepare('SELECT 1 FROM demo_sessions WHERE token_hash = ?').get(expiredAlarmHash), undefined);
  assert.ok(sqlite.prepare('SELECT 1 FROM demo_sessions WHERE token_hash = ?').get(hash3));

  // 4. Fresh session consumes the unconsumed ready reply once, and replay returns 404.
  const delivered = await relay.fetch(new Request('https://do/poll', {
    method: 'POST', body: JSON.stringify({ requestId, pollHash, demoTokenHash: hash3 }),
  }));
  assert.equal(delivered.status, 200);
  const deliveredBody = await delivered.json();
  assert.equal(deliveredBody.state, 'ready');
  assert.deepEqual(deliveredBody.envelope, { iv: 'r-iv', ct: 'r-ct' });
  const afterConsume = await (await relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(requestId)}`))).json();
  assert.equal(afterConsume.state, 'done');
  const replay = await relay.fetch(new Request('https://do/poll', {
    method: 'POST', body: JSON.stringify({ requestId, pollHash, demoTokenHash: hash3 }),
  }));
  assert.equal(replay.status, 404);
});

test('synthetic-only builds refuse public pharmacy registration', async () => {
  const closed = await startRelay({ REGISTRATION_REQUESTS_MODE: null });
  try {
    const termsResponse = await closed.mf.dispatchFetch(`${BASE}/relay/v1/terms`);
    const current = (await termsResponse.json()).terms;
    const configResponse = await closed.mf.dispatchFetch(`${BASE}/relay/v1/client-config`);
    const config = await configResponse.json();
    assert.equal(config.registration, 'closed-synthetic-only');
    const phone = '5145559999';
    const response = await closed.mf.dispatchFetch(`${BASE}/relay/v1/registration-requests`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({
        name: 'Pharmacie Fictive Fermee', address: '1 rue Fictive', city: 'Montréal',
        postalCode: 'H0H 0H0', phone, ownerName: 'Propriétaire Fictif',
        representative: 'Représentant Fictif', representativeRole: 'propriétaire', consent: true,
        terms: {
          accepted: true, version: current.version, representative: 'Représentant Fictif',
          declaredAuthority: true, fallbackAcknowledged: true,
        },
      }),
    });
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.code, 'registration-synthetic-only');
    const registrations = await closed.db.prepare('SELECT COUNT(*) AS count FROM relay_registrations').first();
    const acceptances = await closed.db.prepare('SELECT COUNT(*) AS count FROM relay_terms_acceptances').first();
    assert.equal(Number(registrations.count), 0);
    assert.equal(Number(acceptances.count), 0);
  } finally {
    await closed.mf.dispose();
  }
});

test('fixture mode still refuses missing or unauthorized fixture credentials without writing', async () => {
  const fixture = await startRelay({
    REGISTRATION_REQUESTS_MODE: 'synthetic-fixtures',
    FIXTURE_WRITE_KEY: 'test-fixture-write-key-0123456789abcdef',
  });
  try {
    const beforeRegs = await fixture.db.prepare('SELECT COUNT(*) AS count FROM relay_registrations').first();
    const missing = await fixture.mf.dispatchFetch(`${BASE}/relay/v1/registration-requests`, {
      method: 'POST', headers: JSON_HEADERS, body: '{}',
    });
    assert.equal(missing.status, 409);
    assert.equal((await missing.json()).code, 'registration-synthetic-only');
    const wrongKey = await fixture.mf.dispatchFetch(`${BASE}/relay/v1/registration-requests`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, authorization: `Bearer ${TOKEN}`, 'x-fixture-key': 'x'.repeat(32) },
      body: '{}',
    });
    assert.equal(wrongKey.status, 409);
    const validKeyNoOperator = await fixture.mf.dispatchFetch(`${BASE}/relay/v1/registration-requests`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, 'x-fixture-key': 'test-fixture-write-key-0123456789abcdef' },
      body: JSON.stringify({
        name: 'Pharmacie Fictive Sans Operateur', address: '2 rue Fictive', city: 'Montreal Fictif',
        postalCode: 'H0H 0H0', phone: '5145550101', ownerName: 'Proprietaire Fictif',
        representative: 'Representant Fictif', representativeRole: 'proprietaire', consent: true,
      }),
    });
    assert.equal(validKeyNoOperator.status, 409);
    const termsResponse = await fixture.mf.dispatchFetch(`${BASE}/relay/v1/terms`);
    const current = (await termsResponse.json()).terms;
    const invalidNumber = await fixture.mf.dispatchFetch(`${BASE}/relay/v1/registration-requests`, {
      method: 'POST',
      headers: {
        ...JSON_HEADERS, authorization: `Bearer ${TOKEN}`,
        'x-fixture-key': 'test-fixture-write-key-0123456789abcdef',
      },
      body: JSON.stringify({
        name: 'Pharmacie Fictive Refusee', address: '1 rue Fictive', city: 'Montreal Fictif',
        postalCode: 'H0H 0H0', phone: '4165550100', ownerName: 'Proprietaire Fictif',
        representative: 'Representant Fictif', representativeRole: 'proprietaire', consent: true,
        terms: {
          accepted: true, version: current.version, representative: 'Representant Fictif',
          declaredAuthority: true, fallbackAcknowledged: true,
        },
      }),
    });
    assert.equal(invalidNumber.status, 400);
    assert.equal((await invalidNumber.json()).code, 'registration-fixture-only');
    const invalidOperator = await fixture.mf.dispatchFetch(`${BASE}/relay/v1/registration-requests`, {
      method: 'POST',
      headers: {
        ...JSON_HEADERS, authorization: `Bearer ${'x'.repeat(32)}`,
        'x-fixture-key': 'test-fixture-write-key-0123456789abcdef',
      },
      body: JSON.stringify({
        name: 'Pharmacie Fictive Operateur Invalide', address: '3 rue Fictive', city: 'Montreal Fictif',
        postalCode: 'H0H 0H0', phone: '5145550102', ownerName: 'Proprietaire Fictif',
        representative: 'Representant Fictif', representativeRole: 'proprietaire', consent: true,
        terms: {
          accepted: true, version: current.version, representative: 'Representant Fictif',
          declaredAuthority: true, fallbackAcknowledged: true,
        },
      }),
    });
    assert.equal(invalidOperator.status, 409);
    const afterRegs = await fixture.db.prepare('SELECT COUNT(*) AS count FROM relay_registrations').first();
    const afterTerms = await fixture.db.prepare('SELECT COUNT(*) AS count FROM relay_terms_acceptances').first();
    assert.equal(Number(afterRegs.count), Number(beforeRegs.count));
    assert.equal(Number(afterTerms.count), 0);
  } finally {
    await fixture.mf.dispose();
  }
});

test('HEAD mirrors GET on the public read routes with headers and no body', async () => {
  const pharmacy = await seedApproved();
  const profileRow = await db.prepare(
    'SELECT name, address, city, postal_code, phone FROM relay_pharmacies WHERE id = ?',
  ).bind(pharmacy.pharmacyId).first();
  const publish = await mf.dispatchFetch(`${BASE}/relay/v1/connector/profile`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, authorization: pharmacy.authorization },
    body: JSON.stringify({
      name: profileRow.name, address: profileRow.address, city: profileRow.city,
      postalCode: profileRow.postal_code, phone: profileRow.phone, publish: true,
    }),
  });
  assert.equal(publish.status, 200, await publish.text());
  for (const path of ['/relay/v1/health', '/relay/v1/client-config', '/relay/v1/terms', '/relay/v1/directory']) {
    const response = await mf.dispatchFetch(`${BASE}${path}`, { method: 'HEAD' });
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/, path);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(await response.text(), '', path);
  }
  const missing = await mf.dispatchFetch(`${BASE}/relay/v1/directory/pharmacie-inexistante`, { method: 'HEAD' });
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), '');
  const found = await mf.dispatchFetch(`${BASE}/relay/v1/directory/${pharmacy.pharmacyId}`, { method: 'HEAD' });
  assert.equal(found.status, 200);
  assert.equal(await found.text(), '');
  // HEAD is still not a write route.
  const write = await mf.dispatchFetch(`${BASE}/relay/v1/requests`, { method: 'HEAD' });
  assert.equal(write.status, 404);
});

test('HD2 revocation or expiry before /enqueue refuses acceptance without queuing, broadcasting, or writing a routing row', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const at = new Date().toISOString();
  const tenant = 'demo-lac-mauve';
  const ident = await generateIdentity();
  const routingIndex = new Map();
  const sentFrames = [];
  const credentialHash = 'c'.repeat(64);
  const mockSocket = {
    deserializeAttachment: () => ({ connectorId: 'conn-demo', credentialHash }),
    send: (frame) => { sentFrames.push(JSON.parse(frame)); },
    close: () => {},
  };

  let pharmacyGate = null;
  let notifyPharmacyEntered = null;
  const dbStub = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async first() {
              if (sql.includes('INSERT INTO relay_rate_limits')) return { count: 1 };
              if (sql.includes('FROM relay_pharmacies p WHERE p.id = ?')) {
                notifyPharmacyEntered?.();
                if (pharmacyGate) await pharmacyGate;
                return {
                  id: tenant, name: 'Pharmacie du Lac Mauve', address: '1 rue Fictive', city: 'Montréal',
                  postal_code: 'H0H 0H0', phone: '5145550177', timezone: 'America/Toronto', staff_origin: '',
                  published: 0, demo_only: 1, active: 1, verified_at: at, updated_at: at,
                  live_key_json: JSON.stringify({ keyId: ident.keyId, jwk: ident.publicJwk, publishedAt: at }),
                };
              }
              if (sql.includes('FROM relay_request_index')) {
                return routingIndex.get(params[0]) ?? null;
              }
              if (sql.includes('FROM relay_connectors WHERE id = ?')) {
                return { id: 'conn-demo', pharmacy_id: tenant, secret_hash: credentialHash };
              }
              if (sql.includes('FROM relay_connector_keys')) {
                return { connector_id: 'conn-demo', key_id: ident.keyId, public_jwk: JSON.stringify(ident.publicJwk) };
              }
              return null;
            },
            async run() {
              if (sql.startsWith('DELETE FROM relay_request_index')) {
                const row = routingIndex.get(params[0]);
                const matches = row && (params.length < 3 || (row.pharmacy_id === params[1] && row.created_at === params[2]));
                const deleted = matches && routingIndex.delete(params[0]) ? 1 : 0;
                return { meta: { changes: deleted } };
              }
              if (sql.startsWith('INSERT INTO relay_request_index')) {
                if (routingIndex.has(params[0])) return { meta: { changes: 0 } };
                routingIndex.set(params[0], {
                  request_id: params[0], pharmacy_id: params[1], created_at: params[2], expires_at: params[3],
                });
                return { meta: { changes: 1 } };
              }
              return { meta: { changes: 0 } };
            },
          };
        },
      };
    },
  };

  const env = {
    DB: dbStub,
    PUBLIC_ORIGIN: BASE,
    DEMO_TENANT: tenant,
    DEMO_ACCESS_TOKEN: DEMO_TOKEN,
    DEMO_EXPIRES_AT: '2099-01-01T00:00:00.000Z',
  };
  const ctx = {
    id: { name: tenant },
    storage: {
      sql: {
        exec(query, ...params) {
          if (params.length === 0 && query.includes(';')) {
            sqlite.exec(query);
            return { toArray: () => [], rowsWritten: 0 };
          }
          const stmt = sqlite.prepare(query);
          const upper = query.trimStart().toUpperCase();
          if (upper.startsWith('SELECT') || /\bRETURNING\b/i.test(query)) {
            return { toArray: () => stmt.all(...params), rowsWritten: 0 };
          }
          const info = stmt.run(...params);
          return { toArray: () => [], rowsWritten: Number(info.changes ?? 0) };
        },
      },
      setAlarm: async () => {},
    },
    getWebSockets: () => [mockSocket],
    waitUntil: (promise) => { void Promise.resolve(promise).catch(() => {}); },
  };
  const relay = new PharmacyRelay(ctx, env);
  env.PHARMACY = {
    idFromName: (name) => ({ name }),
    get: () => ({ fetch: (req, init) => relay.fetch(req instanceof Request ? req : new Request(req, init)) }),
  };

  const runRevokedSubmit = async (label, triggerWhilePaused) => {
    const rawToken = `${label}_${'x'.repeat(48)}`;
    const tokenHash = await sha256(rawToken);
    const createRes = await relay.fetch(new Request('https://do/demo-session/create', {
      method: 'POST', body: JSON.stringify({ tokenHash, expiresAt: Date.now() + 60_000 }),
    }));
    assert.equal(createRes.status, 200);

    const requestId = `req_${label}_${Date.now()}`;
    const sealed = await sealRequest({
      pharmacyId: tenant, keyId: ident.keyId, recipientPublicJwk: ident.publicJwk,
      operation: 'intake.submit', payload: { synthetic: label }, requestId, ttlMs: 60_000,
    });

    let releaseGate;
    let resolveEntered;
    const entered = new Promise((resolve) => { resolveEntered = resolve; });
    pharmacyGate = new Promise((resolve) => { releaseGate = resolve; });
    notifyPharmacyEntered = resolveEntered;

    const inflight = workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, cookie: `ps_demo=${rawToken}` },
      body: JSON.stringify({ pharmacyId: tenant, header: sealed.header, envelope: sealed.envelope }),
    }), env);
    await entered;

    await triggerWhilePaused(tokenHash);
    releaseGate();
    pharmacyGate = null;
    notifyPharmacyEntered = null;

    const response = await inflight;
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'demo-session-invalid');
    assert.equal(routingIndex.has(requestId), false, 'refusal writes no D1 routing row');
    const status = await (await relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(requestId)}`))).json();
    assert.equal(status.present, false, 'refusal queues no DO envelope');
    assert.equal(sentFrames.length, 0, 'refusal broadcasts no frame');
  };

  await runRevokedSubmit('single', async (tokenHash) => {
    const res = await relay.fetch(new Request('https://do/demo-session/revoke', {
      method: 'POST', body: JSON.stringify({ tokenHash }),
    }));
    assert.equal(res.status, 200);
  });

  await runRevokedSubmit('all', async () => {
    const res = await relay.fetch(new Request('https://do/demo-session/revoke-all', {
      method: 'POST', body: '{}',
    }));
    assert.equal(res.status, 200);
  });

  await runRevokedSubmit('expired_window', async () => {
    env.DEMO_EXPIRES_AT = '2020-01-01T00:00:00.000Z';
  });
  env.DEMO_EXPIRES_AT = '2099-01-01T00:00:00.000Z';

  // Session expiry between resolveDemoScope and /enqueue also fails closed with zero rows or frames.
  const shortToken = `short_${'y'.repeat(48)}`;
  const shortHash = await sha256(shortToken);
  assert.equal((await relay.fetch(new Request('https://do/demo-session/create', {
    method: 'POST', body: JSON.stringify({ tokenHash: shortHash, expiresAt: Date.now() + 80 }),
  }))).status, 200);
  const shortReqId = `req_short_${Date.now()}`;
  const shortSealed = await sealRequest({
    pharmacyId: tenant, keyId: ident.keyId, recipientPublicJwk: ident.publicJwk,
    operation: 'intake.submit', payload: { synthetic: 'short' }, requestId: shortReqId, ttlMs: 60_000,
  });
  let releaseShort;
  let enteredShort;
  const shortEntered = new Promise((resolve) => { enteredShort = resolve; });
  pharmacyGate = new Promise((resolve) => { releaseShort = resolve; });
  notifyPharmacyEntered = enteredShort;
  const shortInflight = workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST',
    headers: { ...JSON_HEADERS, cookie: `ps_demo=${shortToken}` },
    body: JSON.stringify({ pharmacyId: tenant, header: shortSealed.header, envelope: shortSealed.envelope }),
  }), env);
  await shortEntered;
  await new Promise((resolve) => setTimeout(resolve, 120));
  releaseShort();
  pharmacyGate = null;
  notifyPharmacyEntered = null;
  const shortRes = await shortInflight;
  assert.equal(shortRes.status, 401);
  assert.equal((await shortRes.json()).code, 'demo-session-invalid');
  assert.equal(routingIndex.has(shortReqId), false);
  assert.equal((await (await relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(shortReqId)}`))).json()).present, false);
  assert.equal(sentFrames.length, 0);

  // Direct DO /enqueue without demoTokenHash is refused on the demo tenant.
  const directNoTokenId = `req_direct_notok_${Date.now()}`;
  const directRefused = await relay.fetch(new Request('https://do/enqueue', {
    method: 'POST',
    body: JSON.stringify({
      requestId: directNoTokenId, pollHash: 'p'.repeat(64), keyId: ident.keyId,
      header: { v: 1, pharmacyId: tenant, requestId: directNoTokenId, operation: 'intake.submit' },
      envelope: { iv: 'iv', ct: 'ct' }, expiresAt: new Date(Date.now() + 60_000).toISOString(), limit: 32,
    }),
  }));
  assert.equal(directRefused.status, 401);
  assert.equal((await directRefused.json()).code, 'demo-session-invalid');
  assert.equal((await (await relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(directNoTokenId)}`))).json()).present, false);
  assert.equal(sentFrames.length, 0);

  // Active demo session /enqueue clamps expiresAt to min(body.expiresAt, DEMO_EXPIRES_AT, session.expires_at).
  const clampedSessionExpires = Date.now() + 20_000;
  const clampedHash = await sha256(`clamp_${'z'.repeat(48)}`);
  env.DEMO_EXPIRES_AT = new Date(Date.now() + 40_000).toISOString();
  assert.equal((await relay.fetch(new Request('https://do/demo-session/create', {
    method: 'POST', body: JSON.stringify({ tokenHash: clampedHash, expiresAt: clampedSessionExpires }),
  }))).status, 200);
  const clampedReqId = `req_clamped_${Date.now()}`;
  const clampedRes = await relay.fetch(new Request('https://do/enqueue', {
    method: 'POST',
    body: JSON.stringify({
      requestId: clampedReqId, pollHash: 'q'.repeat(64), keyId: ident.keyId,
      header: { v: 1, pharmacyId: tenant, requestId: clampedReqId, operation: 'intake.submit' },
      envelope: { iv: 'iv', ct: 'ct' },
      expiresAt: new Date(Date.now() + 90_000).toISOString(),
      limit: 32, demoTokenHash: clampedHash,
    }),
  }));
  assert.equal(clampedRes.status, 202);
  const clampedBody = await clampedRes.json();
  assert.equal(Date.parse(clampedBody.expiresAt), clampedSessionExpires);
  assert.equal(Date.parse(routingIndex.get(clampedReqId)?.expires_at), clampedSessionExpires);
});

async function createFaultRelayHarness({ pharmacyId = 'pharmacie-fictive-route', demo = false } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const at = new Date().toISOString();
  const ident = await generateIdentity();
  const connectorId = demo ? 'conn-demo' : 'conn-fictive-route';
  const connectorSecret = 'sec_fictive_' + 's'.repeat(32);
  const credentialHash = await sha256(connectorSecret);
  const authorization = `Bearer ${connectorId}.${connectorSecret}`;
  const routingIndex = new Map();
  const sentFrames = [];
  const events = [];
  const waitUntilPromises = [];
  const hooks = {
    onInsertRouting: null,
    onDeleteRouting: null,
    statusOverride: null,
  };

  const mockSocket = {
    deserializeAttachment: () => ({ connectorId, credentialHash }),
    send: (frame) => {
      const parsed = JSON.parse(frame);
      sentFrames.push(parsed);
      events.push(`ws-frame-sent:${parsed?.request?.requestId ?? 'unknown'}`);
    },
    close: () => {},
  };

  const dbStub = {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async first() {
              if (sql.includes('INSERT INTO relay_rate_limits')) return { count: 1 };
              if (sql.includes('FROM relay_pharmacies p WHERE p.id = ?')) {
                if (params[0] !== pharmacyId) return null;
                return {
                  id: pharmacyId, name: 'Pharmacie Fictive Route', address: '10 rue Fictive', city: 'Montréal',
                  postal_code: 'H0H 0H0', phone: '5145550188', timezone: 'America/Toronto', staff_origin: '',
                  published: demo ? 0 : 1, demo_only: demo ? 1 : 0, active: 1, verified_at: at, updated_at: at,
                  live_key_json: JSON.stringify({ keyId: ident.keyId, jwk: ident.publicJwk, publishedAt: at }),
                };
              }
              if (sql.includes('FROM relay_pharmacies WHERE id = ?')) {
                if (params[0] !== pharmacyId) return null;
                return { active: 1, verified_at: at, published: demo ? 0 : 1, demo_only: demo ? 1 : 0 };
              }
              if (sql.includes('FROM relay_request_index')) {
                return routingIndex.get(params[0]) ?? null;
              }
              if (sql.includes('FROM relay_connectors c JOIN relay_pharmacies p')) {
                if (params[0] !== credentialHash) return null;
                return {
                  id: connectorId, pharmacy_id: pharmacyId, secret_hash: credentialHash,
                  revoked_at: null, last_seen_at: at, published: demo ? 0 : 1,
                };
              }
              if (sql.includes('FROM relay_connectors WHERE id = ?')) {
                if (params[0] !== connectorId) return null;
                return { id: connectorId, pharmacy_id: pharmacyId, secret_hash: credentialHash };
              }
              if (sql.includes('FROM relay_connector_keys')) {
                if (sql.includes('WHERE connector_id = ? AND key_id = ?')) {
                  return params[0] === connectorId && params[1] === ident.keyId ? { present: 1 } : null;
                }
                return { connector_id: connectorId, key_id: ident.keyId, public_jwk: JSON.stringify(ident.publicJwk) };
              }
              return null;
            },
            async run() {
              if (sql.startsWith('DELETE FROM relay_request_index')) {
                if (hooks.onDeleteRouting) return hooks.onDeleteRouting(params, routingIndex);
                const row = routingIndex.get(params[0]);
                const matches = row && (params.length < 3 || (row.pharmacy_id === params[1] && row.created_at === params[2]));
                const deleted = matches && routingIndex.delete(params[0]) ? 1 : 0;
                if (deleted) events.push(`d1-delete:${params[0]}`);
                return { meta: { changes: deleted } };
              }
              if (sql.startsWith('INSERT INTO relay_request_index')) {
                if (hooks.onInsertRouting) return hooks.onInsertRouting(params, routingIndex);
                if (routingIndex.has(params[0])) return { meta: { changes: 0 } };
                routingIndex.set(params[0], {
                  request_id: params[0], pharmacy_id: params[1], created_at: params[2], expires_at: params[3],
                });
                events.push(`d1-insert-committed:${params[0]}`);
                return { meta: { changes: 1 } };
              }
              return { meta: { changes: 0 } };
            },
          };
        },
      };
    },
  };

  const env = {
    DB: dbStub,
    PUBLIC_ORIGIN: BASE,
    ...(demo ? {
      DEMO_TENANT: pharmacyId,
      DEMO_ACCESS_TOKEN: DEMO_TOKEN,
      DEMO_EXPIRES_AT: '2099-01-01T00:00:00.000Z',
    } : {}),
  };
  const ctx = {
    id: { name: pharmacyId },
    storage: {
      sql: {
        exec(query, ...params) {
          if (params.length === 0 && query.includes(';')) {
            sqlite.exec(query);
            return { toArray: () => [], rowsWritten: 0 };
          }
          const stmt = sqlite.prepare(query);
          const upper = query.trimStart().toUpperCase();
          if (upper.startsWith('SELECT') || /\bRETURNING\b/i.test(query)) {
            return { toArray: () => stmt.all(...params), rowsWritten: 0 };
          }
          const info = stmt.run(...params);
          return { toArray: () => [], rowsWritten: Number(info.changes ?? 0) };
        },
      },
      setAlarm: async () => {},
    },
    getWebSockets: () => [mockSocket],
    waitUntil: (promise) => {
      const tracked = Promise.resolve(promise).catch(() => {});
      waitUntilPromises.push(tracked);
    },
  };
  const relay = new PharmacyRelay(ctx, env);
  env.PHARMACY = {
    idFromName: (name) => ({ name }),
    get: (idObj) => ({
      fetch: async (req, init) => {
        const request = req instanceof Request ? req : new Request(req, init);
        const url = new URL(request.url);
        if (hooks.statusOverride && url.pathname === '/status') {
          return hooks.statusOverride(idObj, request);
        }
        return relay.fetch(request);
      },
    }),
  };

  const flushWaitUntil = async () => {
    while (waitUntilPromises.length) {
      await Promise.all(waitUntilPromises.splice(0, waitUntilPromises.length));
    }
  };

  const mintDemoSession = async (label = 'fault-session') => {
    const rawToken = `${label}_${'x'.repeat(48)}`;
    const tokenHash = await sha256(rawToken);
    const created = await relay.fetch(new Request('https://do/demo-session/create', {
      method: 'POST', body: JSON.stringify({ tokenHash, expiresAt: Date.now() + 60_000 }),
    }));
    assert.equal(created.status, 200);
    return { rawToken, tokenHash };
  };

  return {
    pharmacyId, ident, connectorId, credentialHash, authorization,
    sqlite, routingIndex, sentFrames, events, hooks, env, relay,
    flushWaitUntil, mintDemoSession,
  };
}

test('ordinary request is hidden from connectors and pollers until D1 routing is durable, then delivers in order', async () => {
  const h = await createFaultRelayHarness({ pharmacyId: 'pharmacie-fictive-route' });
  const req1 = `req_ord_barrier_${Date.now()}`;
  const req2 = `req_ord_other_${Date.now()}`;
  const sealed1 = await sealRequest({
    pharmacyId: h.pharmacyId, keyId: h.ident.keyId, recipientPublicJwk: h.ident.publicJwk,
    operation: 'intake.submit', payload: { synthetic: 'ordinary-barrier' }, requestId: req1, ttlMs: 60_000,
  });
  const sealed2 = await sealRequest({
    pharmacyId: h.pharmacyId, keyId: h.ident.keyId, recipientPublicJwk: h.ident.publicJwk,
    operation: 'intake.verifyKey', payload: { synthetic: 'ordinary-other' }, requestId: req2, ttlMs: 60_000,
  });

  let enteredInsert;
  let releaseInsert;
  const insertEntered = new Promise((resolve) => { enteredInsert = resolve; });
  const insertGate = new Promise((resolve) => { releaseInsert = resolve; });
  h.hooks.onInsertRouting = async (params, routingIndex) => {
    if (params[0] === req1) {
      enteredInsert();
      await insertGate;
    }
    if (routingIndex.has(params[0])) return { meta: { changes: 0 } };
    routingIndex.set(params[0], {
      request_id: params[0], pharmacy_id: params[1], created_at: params[2], expires_at: params[3],
    });
    h.events.push(`d1-insert-committed:${params[0]}`);
    return { meta: { changes: 1 } };
  };

  const inflight = workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: h.pharmacyId, header: sealed1.header, envelope: sealed1.envelope }),
  }), h.env);
  await insertEntered;

  // While D1 routing is unpersisted, the DO row is staged and invisible to every connector/poller path.
  const stagedStatus = await (await h.relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(req1)}`))).json();
  assert.deepEqual(stagedStatus, { ok: true, present: true, state: 'staged' });
  assert.equal(h.routingIndex.has(req1), false);
  assert.equal(h.sentFrames.length, 0);

  const nextWhileStaged = await (await h.relay.fetch(new Request('https://do/next', {
    method: 'POST', body: JSON.stringify({ connectorId: h.connectorId, credentialHash: h.credentialHash, limit: 16 }),
  }))).json();
  assert.deepEqual(nextWhileStaged.requests, []);

  // Triggering a concurrent request on the same pharmacy broadcasts only req2, never staged req1.
  const otherRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: h.pharmacyId, header: sealed2.header, envelope: sealed2.envelope }),
  }), h.env);
  assert.equal(otherRes.status, 202);
  await h.flushWaitUntil();
  assert.deepEqual(h.sentFrames.map((f) => f.request.requestId), [req2]);

  // Connector /response and browser /poll both refuse the staged row, and a duplicate submit gets 409.
  const prematureReply = await h.relay.fetch(new Request('https://do/response', {
    method: 'POST',
    body: JSON.stringify({
      requestId: req1, connectorId: h.connectorId, credentialHash: h.credentialHash,
      header: { v: 1, requestId: req1, pharmacyId: h.pharmacyId, operation: 'response' },
      envelope: { iv: 'iv', ct: 'ct' },
    }),
  }));
  assert.equal(prematureReply.status, 409);
  assert.equal((await prematureReply.json()).code, 'request-unavailable');

  const stagedRow = h.sqlite.prepare('SELECT poll_hash FROM requests WHERE request_id = ?').get(req1);
  const prematurePoll = await h.relay.fetch(new Request('https://do/poll', {
    method: 'POST', body: JSON.stringify({ requestId: req1, pollHash: stagedRow.poll_hash }),
  }));
  assert.equal(prematurePoll.status, 404);
  assert.equal((await prematurePoll.json()).code, 'request-unavailable');

  const dupWhileStaged = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: h.pharmacyId, header: sealed1.header, envelope: sealed1.envelope }),
  }), h.env);
  assert.equal(dupWhileStaged.status, 409);
  assert.equal((await dupWhileStaged.json()).code, 'request-replayed');

  // Releasing D1 insert commits routing first, then promotes and broadcasts req1.
  releaseInsert();
  const accepted = await inflight;
  assert.equal(accepted.status, 202);
  const acceptedBody = await accepted.json();
  assert.equal(acceptedBody.ok, true);
  assert.equal(acceptedBody.requestId, req1);
  assert.equal(typeof acceptedBody.pollToken, 'string');
  assert.equal(h.routingIndex.has(req1), true);

  await h.flushWaitUntil();
  const idxInsert = h.events.indexOf(`d1-insert-committed:${req1}`);
  const idxBroadcast = h.events.indexOf(`ws-frame-sent:${req1}`);
  assert.ok(idxInsert !== -1 && idxBroadcast !== -1 && idxInsert < idxBroadcast, JSON.stringify(h.events));

  const frame1 = h.sentFrames.find((f) => f.request.requestId === req1);
  assert.ok(frame1);
  const opened = await openRequest({
    pharmacyId: h.pharmacyId, privateJwk: h.ident.privateJwk,
    header: frame1.request.header, envelope: frame1.request.envelope,
  });
  const reply = await opened.reply({ ok: true, synthetic: 'ordered-reply' });
  const stored = await workerEntry.fetch(new Request(`${BASE}/relay/v1/connector/responses/${req1}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: h.authorization, origin: BASE },
    body: JSON.stringify(reply),
  }), h.env);
  assert.equal(stored.status, 200);

  const polled = await workerEntry.fetch(new Request(`${BASE}/relay/v1/responses/${req1}`, {
    headers: { 'x-relay-poll': acceptedBody.pollToken },
  }), h.env);
  assert.equal(polled.status, 200);
  const pollBody = await polled.json();
  assert.equal(pollBody.state, 'ready');
  const decrypted = await openResponse({ session: sealed1.session, header: pollBody.header, envelope: pollBody.envelope });
  assert.deepEqual(decrypted.payload, { ok: true, synthetic: 'ordered-reply' });

  const replay = await workerEntry.fetch(new Request(`${BASE}/relay/v1/responses/${req1}`, {
    headers: { 'x-relay-poll': acceptedBody.pollToken },
  }), h.env);
  assert.equal(replay.status, 404);
});

test('D1 routing failures, ambiguous writes, uniqueness conflicts, and stale checks roll back cleanly and allow safe retry', async () => {
  // 1. Ordinary path: clean D1 throw -> 503, 0 frames, 0 /next, 0 DO rows, 0 D1 rows, then retry succeeds.
  const ord = await createFaultRelayHarness({ pharmacyId: 'pharmacie-fictive-route' });
  const reqFail = `req_ord_fail_${Date.now()}`;
  const sealedFail = await sealRequest({
    pharmacyId: ord.pharmacyId, keyId: ord.ident.keyId, recipientPublicJwk: ord.ident.publicJwk,
    operation: 'intake.submit', payload: { synthetic: 'fail-then-retry' }, requestId: reqFail, ttlMs: 60_000,
  });
  ord.hooks.onInsertRouting = async () => { throw new Error('d1-write-down'); };
  const failRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: ord.pharmacyId, header: sealedFail.header, envelope: sealedFail.envelope }),
  }), ord.env);
  assert.equal(failRes.status, 503);
  assert.equal((await failRes.json()).code, 'relay-unavailable');
  await ord.flushWaitUntil();
  assert.equal(ord.sentFrames.length, 0);
  assert.deepEqual((await (await ord.relay.fetch(new Request('https://do/next', {
    method: 'POST', body: JSON.stringify({ connectorId: ord.connectorId, credentialHash: ord.credentialHash, limit: 16 }),
  }))).json()).requests, []);
  assert.equal((await (await ord.relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(reqFail)}`))).json()).present, false);
  assert.equal(ord.routingIndex.has(reqFail), false);

  ord.hooks.onInsertRouting = null;
  const retryRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: ord.pharmacyId, header: sealedFail.header, envelope: sealedFail.envelope }),
  }), ord.env);
  assert.equal(retryRes.status, 202);
  await ord.flushWaitUntil();
  assert.deepEqual(ord.sentFrames.map((f) => f.request.requestId), [reqFail]);
  assert.equal(ord.routingIndex.has(reqFail), true);

  // 2. Ordinary path: ambiguous write-then-throw -> 503, scoped rollback deletes D1 route + staged DO row, retry succeeds.
  const reqAmb = `req_ord_ambiguous_${Date.now()}`;
  const sealedAmb = await sealRequest({
    pharmacyId: ord.pharmacyId, keyId: ord.ident.keyId, recipientPublicJwk: ord.ident.publicJwk,
    operation: 'intake.submit', payload: { synthetic: 'ambiguous' }, requestId: reqAmb, ttlMs: 60_000,
  });
  ord.hooks.onInsertRouting = async (params, routingIndex) => {
    routingIndex.set(params[0], {
      request_id: params[0], pharmacy_id: params[1], created_at: params[2], expires_at: params[3],
    });
    throw new Error('d1-timeout-after-commit');
  };
  const ambRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: ord.pharmacyId, header: sealedAmb.header, envelope: sealedAmb.envelope }),
  }), ord.env);
  assert.equal(ambRes.status, 503);
  assert.equal((await ambRes.json()).code, 'relay-unavailable');
  await ord.flushWaitUntil();
  assert.equal(ord.routingIndex.has(reqAmb), false);
  assert.equal((await (await ord.relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(reqAmb)}`))).json()).present, false);
  assert.deepEqual(ord.sentFrames.map((f) => f.request.requestId), [reqFail]);

  ord.hooks.onInsertRouting = null;
  const ambRetry = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: ord.pharmacyId, header: sealedAmb.header, envelope: sealedAmb.envelope }),
  }), ord.env);
  assert.equal(ambRetry.status, 202);
  assert.equal(ord.routingIndex.has(reqAmb), true);

  // 3. Ordinary path: uniqueness conflict (changes: 0) -> 409 request-replayed, staged DO row deleted, conflicting D1 row intact.
  const reqConflict = `req_ord_conflict_${Date.now()}`;
  const conflictOwnerRow = {
    request_id: reqConflict, pharmacy_id: 'pharmacie-autre', created_at: '2026-11-27T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z',
  };
  ord.hooks.onInsertRouting = async () => ({ meta: { changes: 0 } });
  ord.routingIndex.set(reqConflict, conflictOwnerRow);
  const sealedConflict = await sealRequest({
    pharmacyId: ord.pharmacyId, keyId: ord.ident.keyId, recipientPublicJwk: ord.ident.publicJwk,
    operation: 'intake.submit', payload: { synthetic: 'conflict' }, requestId: reqConflict, ttlMs: 60_000,
  });
  const conflictRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: ord.pharmacyId, header: sealedConflict.header, envelope: sealedConflict.envelope }),
  }), ord.env);
  // Pre-check calls /status on pharmacie-autre; simulate missing in DO so D1 insert path hits conflict directly
  // by inserting via a late-arriving conflict only during onInsertRouting:
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).code, 'request-replayed');
  assert.equal(ord.routingIndex.has(reqConflict), false, 'pre-check cleared stale row on missing DO');

  const reqLateConflict = `req_ord_late_conflict_${Date.now()}`;
  const lateOwnerRow = {
    request_id: reqLateConflict, pharmacy_id: 'pharmacie-autre', created_at: '2026-11-27T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z',
  };
  ord.hooks.onInsertRouting = async (params, routingIndex) => {
    routingIndex.set(params[0], lateOwnerRow);
    return { meta: { changes: 0 } };
  };
  const sealedLate = await sealRequest({
    pharmacyId: ord.pharmacyId, keyId: ord.ident.keyId, recipientPublicJwk: ord.ident.publicJwk,
    operation: 'intake.submit', payload: { synthetic: 'late-conflict' }, requestId: reqLateConflict, ttlMs: 60_000,
  });
  const lateRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: ord.pharmacyId, header: sealedLate.header, envelope: sealedLate.envelope }),
  }), ord.env);
  assert.equal(lateRes.status, 409);
  assert.equal((await lateRes.json()).code, 'request-replayed');
  assert.deepEqual(ord.routingIndex.get(reqLateConflict), lateOwnerRow);
  assert.equal((await (await ord.relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(reqLateConflict)}`))).json()).present, false);

  // 4. Stale-index /status failure fails closed (503) and does NOT delete the existing routing row.
  const reqStaleErr = `req_ord_status_err_${Date.now()}`;
  const preservedRow = {
    request_id: reqStaleErr, pharmacy_id: 'pharmacie-down', created_at: '2026-11-27T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z',
  };
  ord.routingIndex.set(reqStaleErr, preservedRow);
  ord.hooks.onInsertRouting = null;
  ord.hooks.statusOverride = async (idObj, request) => (idObj.name === 'pharmacie-down' ? new Response('err', { status: 500 }) : ord.relay.fetch(request));
  const sealedStaleErr = await sealRequest({
    pharmacyId: ord.pharmacyId, keyId: ord.ident.keyId, recipientPublicJwk: ord.ident.publicJwk,
    operation: 'intake.submit', payload: { synthetic: 'stale-err' }, requestId: reqStaleErr, ttlMs: 60_000,
  });
  const staleErrRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: ord.pharmacyId, header: sealedStaleErr.header, envelope: sealedStaleErr.envelope }),
  }), ord.env);
  assert.equal(staleErrRes.status, 503);
  assert.equal((await staleErrRes.json()).code, 'relay-unavailable');
  assert.deepEqual(ord.routingIndex.get(reqStaleErr), preservedRow);
  ord.hooks.statusOverride = async (idObj, request) => {
    if (idObj.name === 'pharmacie-down') throw new Error('do-unreachable');
    return ord.relay.fetch(request);
  };
  const staleThrowRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ pharmacyId: ord.pharmacyId, header: sealedStaleErr.header, envelope: sealedStaleErr.envelope }),
  }), ord.env);
  assert.equal(staleThrowRes.status, 503);
  assert.equal((await staleThrowRes.json()).code, 'relay-unavailable');
  assert.deepEqual(ord.routingIndex.get(reqStaleErr), preservedRow);
  ord.hooks.statusOverride = null;

  // 5. Demo path: D1 insert failure and late conflict clean up staged DO state and recover on retry.
  const demo = await createFaultRelayHarness({ pharmacyId: 'demo-lac-mauve', demo: true });
  const { rawToken } = await demo.mintDemoSession('demo-fault');
  const demoReqFail = `req_demo_fail_${Date.now()}`;
  const demoSealed = await sealRequest({
    pharmacyId: demo.pharmacyId, keyId: demo.ident.keyId, recipientPublicJwk: demo.ident.publicJwk,
    operation: 'intake.submit', payload: { synthetic: 'demo-fail' }, requestId: demoReqFail, ttlMs: 60_000,
  });
  demo.hooks.onInsertRouting = async () => { throw new Error('d1-demo-down'); };
  const demoFailRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: { ...JSON_HEADERS, cookie: `ps_demo=${rawToken}` },
    body: JSON.stringify({ pharmacyId: demo.pharmacyId, header: demoSealed.header, envelope: demoSealed.envelope }),
  }), demo.env);
  assert.equal(demoFailRes.status, 503);
  assert.equal((await demoFailRes.json()).code, 'relay-unavailable');
  await demo.flushWaitUntil();
  assert.equal(demo.sentFrames.length, 0);
  assert.equal((await (await demo.relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(demoReqFail)}`))).json()).present, false);
  assert.equal(demo.routingIndex.has(demoReqFail), false);

  demo.hooks.onInsertRouting = null;
  const demoRetryRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: { ...JSON_HEADERS, cookie: `ps_demo=${rawToken}` },
    body: JSON.stringify({ pharmacyId: demo.pharmacyId, header: demoSealed.header, envelope: demoSealed.envelope }),
  }), demo.env);
  assert.equal(demoRetryRes.status, 202);
  await demo.flushWaitUntil();
  assert.deepEqual(demo.sentFrames.map((f) => f.request.requestId), [demoReqFail]);

  const demoConflictId = `req_demo_conflict_${Date.now()}`;
  const demoOwnerRow = {
    request_id: demoConflictId, pharmacy_id: 'pharmacie-autre', created_at: '2026-11-27T00:00:00.000Z', expires_at: '2099-01-01T00:00:00.000Z',
  };
  demo.hooks.onInsertRouting = async (params, routingIndex) => {
    routingIndex.set(params[0], demoOwnerRow);
    return { meta: { changes: 0 } };
  };
  const demoConflictSealed = await sealRequest({
    pharmacyId: demo.pharmacyId, keyId: demo.ident.keyId, recipientPublicJwk: demo.ident.publicJwk,
    operation: 'intake.submit', payload: { synthetic: 'demo-conflict' }, requestId: demoConflictId, ttlMs: 60_000,
  });
  const demoConflictRes = await workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
    method: 'POST', headers: { ...JSON_HEADERS, cookie: `ps_demo=${rawToken}` },
    body: JSON.stringify({ pharmacyId: demo.pharmacyId, header: demoConflictSealed.header, envelope: demoConflictSealed.envelope }),
  }), demo.env);
  assert.equal(demoConflictRes.status, 409);
  assert.equal((await demoConflictRes.json()).code, 'request-replayed');
  assert.deepEqual(demo.routingIndex.get(demoConflictId), demoOwnerRow);
  assert.equal((await (await demo.relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(demoConflictId)}`))).json()).present, false);
});

test('HD2 demo session revoked or expired during in-flight D1 routing write rolls back both D1 route and staged DO state', async () => {
  const h = await createFaultRelayHarness({ pharmacyId: 'demo-lac-mauve', demo: true });

  const runMidWriteRevoke = async (label, triggerWhilePaused, { failDelete = false } = {}) => {
    h.env.DEMO_EXPIRES_AT = '2099-01-01T00:00:00.000Z';
    const { rawToken, tokenHash } = await h.mintDemoSession(`midwrite-${label}`);
    const requestId = `req_midwrite_${label}_${Date.now()}`;
    const sealed = await sealRequest({
      pharmacyId: h.pharmacyId, keyId: h.ident.keyId, recipientPublicJwk: h.ident.publicJwk,
      operation: 'intake.submit', payload: { synthetic: label }, requestId, ttlMs: 60_000,
    });

    let enteredInsert;
    let releaseInsert;
    const insertEntered = new Promise((resolve) => { enteredInsert = resolve; });
    const insertGate = new Promise((resolve) => { releaseInsert = resolve; });
    h.hooks.onInsertRouting = async (params, routingIndex) => {
      enteredInsert();
      await insertGate;
      routingIndex.set(params[0], {
        request_id: params[0], pharmacy_id: params[1], created_at: params[2], expires_at: params[3],
      });
      return { meta: { changes: 1 } };
    };
    h.hooks.onDeleteRouting = failDelete
      ? async () => { throw new Error('d1-delete-failed'); }
      : null;

    const inflight = workerEntry.fetch(new Request(`${BASE}/relay/v1/requests`, {
      method: 'POST', headers: { ...JSON_HEADERS, cookie: `ps_demo=${rawToken}` },
      body: JSON.stringify({ pharmacyId: h.pharmacyId, header: sealed.header, envelope: sealed.envelope }),
    }), h.env);
    await insertEntered;

    assert.equal(h.sentFrames.length, 0);
    assert.deepEqual((await (await h.relay.fetch(new Request('https://do/next', {
      method: 'POST', body: JSON.stringify({ connectorId: h.connectorId, credentialHash: h.credentialHash, limit: 16 }),
    }))).json()).requests, []);

    await triggerWhilePaused(tokenHash);
    releaseInsert();

    const response = await inflight;
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'demo-session-invalid');
    await h.flushWaitUntil();
    assert.equal(h.sentFrames.length, 0);
    assert.deepEqual((await (await h.relay.fetch(new Request('https://do/next', {
      method: 'POST', body: JSON.stringify({ connectorId: h.connectorId, credentialHash: h.credentialHash, limit: 16 }),
    }))).json()).requests, []);
    assert.equal((await (await h.relay.fetch(new Request(`https://do/status?requestId=${encodeURIComponent(requestId)}`))).json()).present, false);
    if (!failDelete) {
      assert.equal(h.routingIndex.has(requestId), false);
    }
  };

  await runMidWriteRevoke('single', async (tokenHash) => {
    const res = await h.relay.fetch(new Request('https://do/demo-session/revoke', {
      method: 'POST', body: JSON.stringify({ tokenHash }),
    }));
    assert.equal(res.status, 200);
  });

  await runMidWriteRevoke('all', async () => {
    const res = await h.relay.fetch(new Request('https://do/demo-session/revoke-all', {
      method: 'POST', body: '{}',
    }));
    assert.equal(res.status, 200);
  });

  await runMidWriteRevoke('expired', async () => {
    h.env.DEMO_EXPIRES_AT = '2020-01-01T00:00:00.000Z';
  });

  await runMidWriteRevoke('double_fault', async (tokenHash) => {
    const res = await h.relay.fetch(new Request('https://do/demo-session/revoke', {
      method: 'POST', body: JSON.stringify({ tokenHash }),
    }));
    assert.equal(res.status, 200);
  }, { failDelete: true });
});

test('Security Wave 2 (L3): DO /next validates JSON + credentialHash and non-demo revoke is refused', async () => {
  const h = await createFaultRelayHarness({ pharmacyId: 'pharmacie-fictive-l3' });

  const badJson = await h.relay.fetch(new Request('https://do/next', {
    method: 'POST',
    body: '{bad-json',
  }));
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).code, 'request-invalid');

  const noCred = await h.relay.fetch(new Request('https://do/next', {
    method: 'POST',
    body: JSON.stringify({ connectorId: h.connectorId, limit: 16 }),
  }));
  assert.equal(noCred.status, 401);
  assert.equal((await noCred.json()).code, 'connector-unauthenticated');

  const wrongCred = await h.relay.fetch(new Request('https://do/next', {
    method: 'POST',
    body: JSON.stringify({ connectorId: h.connectorId, credentialHash: '0'.repeat(64), limit: 16 }),
  }));
  assert.equal(wrongCred.status, 401);
  assert.equal((await wrongCred.json()).code, 'connector-unauthenticated');

  const nonDemoRevoke = await h.relay.fetch(new Request('https://do/demo-session/revoke', {
    method: 'POST',
    body: JSON.stringify({ tokenHash: 'a'.repeat(64) }),
  }));
  assert.equal(nonDemoRevoke.status, 404);
  assert.equal((await nonDemoRevoke.json()).code, 'demo-unavailable');

  const nonDemoRevokeAll = await h.relay.fetch(new Request('https://do/demo-session/revoke-all', {
    method: 'POST',
    body: '{}',
  }));
  assert.equal(nonDemoRevokeAll.status, 404);
  assert.equal((await nonDemoRevokeAll.json()).code, 'demo-unavailable');
});

test('PublicInboxHub authenticates signed 60s HMAC tickets, blocks public /notify on Pages, and pushes inbox wakes', async () => {
  const notifySecret = 'test-public-inbox-notify-token-0123456789abcdef';
  const mailboxId = `pub-${'a'.repeat(32)}`;
  const exp = Date.now() + 60_000;
  const nonce = '0123456789abcdef';
  const sig = await hmacSha256(notifySecret, `ws-ticket|${mailboxId}|${exp}|${nonce}`);
  const ticket = `${exp}.${nonce}.${sig}`;

  // 1. Public /notify must be refused by the Pages proxy even with the token header.
  const publicNotify = await viaPages('/relay/v1/public-inbox/notify', {
    method: 'POST',
    headers: { 'x-ps-notify-token': notifySecret },
    body: { mailboxId, type: 'inbox', submissionId: 'deadbeef' },
  });
  assert.equal(publicNotify.response.status, 404);
  assert.equal(publicNotify.body?.code, 'not-found');

  // 2. Foreign Origin on socket upgrade is refused by both Pages and Worker.
  const foreignUpgrade = await viaPages(`/relay/v1/public-inbox/socket?mailboxId=${mailboxId}`, {
    method: 'GET',
    headers: {
      origin: 'https://evil.example',
      upgrade: 'websocket',
      'sec-websocket-protocol': `ps-inbox, ${ticket}`,
    },
  });
  assert.equal(foreignUpgrade.response.status, 403);
  assert.equal(foreignUpgrade.body?.code, 'origin-refused');

  // 3. Invalid, wrong-mailbox, and expired tickets are rejected without querying remote_vault_sessions.
  const wrongBoxUpgrade = await mf.dispatchFetch(`${BASE}/relay/v1/public-inbox/socket?mailboxId=pub-${'b'.repeat(32)}`, {
    headers: {
      origin: BASE,
      upgrade: 'websocket',
      'sec-websocket-protocol': `ps-inbox, ${ticket}`,
    },
  });
  assert.equal(wrongBoxUpgrade.status, 401);

  const expiredExp = Date.now() - 1000;
  const expiredSig = await hmacSha256(notifySecret, `ws-ticket|${mailboxId}|${expiredExp}|${nonce}`);
  const expiredUpgrade = await mf.dispatchFetch(`${BASE}/relay/v1/public-inbox/socket?mailboxId=${mailboxId}`, {
    headers: {
      origin: BASE,
      upgrade: 'websocket',
      'sec-websocket-protocol': `ps-inbox, ${expiredExp}.${nonce}.${expiredSig}`,
    },
  });
  assert.equal(expiredUpgrade.status, 401);

  // 4. Valid HMAC ticket through pagesRelay returns 101, answers ping with pong, and receives /notify.
  const { response: upgrade } = await viaPages(`/relay/v1/public-inbox/socket?mailboxId=${mailboxId}`, {
    method: 'GET',
    headers: {
      origin: BASE,
      upgrade: 'websocket',
      'sec-websocket-protocol': `ps-inbox, ${ticket}`,
    },
  });
  assert.equal(upgrade.status, 101);
  assert.ok(upgrade.webSocket, 'expected 101 WebSocket passthrough through Pages proxy');
  const socket = upgrade.webSocket;
  socket.accept();
  const received = [];
  socket.addEventListener('message', (event) => received.push(event.data));

  socket.send('ping');
  const pongDeadline = Date.now() + 2000;
  while (!received.includes('pong') && Date.now() < pongDeadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(received.includes('pong'), true, 'hibernating DO answers ping with pong');

  // Internal service binding notify (mf.dispatchFetch) delivers inbox wake-up to the open WebSocket.
  const notifyRes = await mf.dispatchFetch(`${BASE}/relay/v1/public-inbox/notify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ps-notify-token': notifySecret },
    body: JSON.stringify({ mailboxId, type: 'inbox', submissionId: 'sub1234567890abcdef' }),
  });
  assert.equal(notifyRes.status, 200);
  const notifyBody = await notifyRes.json();
  assert.equal(notifyBody.delivered, 1);

  const wakeDeadline = Date.now() + 2000;
  while (!received.some((m) => String(m).includes('sub1234567890abcdef')) && Date.now() < wakeDeadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  const wakeFrame = received.find((m) => String(m).includes('sub1234567890abcdef'));
  assert.ok(wakeFrame, 'WebSocket receives live inbox wake notification');
  assert.deepEqual(JSON.parse(wakeFrame), { type: 'inbox', submissionId: 'sub1234567890abcdef' });
  socket.close(1000, 'done');
});

test('PublicInboxHub sanitizes reserved close codes (1005 -> 1000) and handles webSocketError cleanly', async () => {
  const hub = new PublicInboxHub({ getWebSockets: () => [] }, {});
  const closed = [];
  const makeSock = () => ({
    close(code, reason) { closed.push({ code, reason }); },
  });

  await hub.webSocketClose(makeSock(), 1005, '');
  await hub.webSocketClose(makeSock(), 4000, 'pong-timeout');
  await hub.webSocketError(makeSock());

  assert.deepEqual(closed, [
    { code: 1000, reason: '' },
    { code: 4000, reason: 'pong-timeout' },
    { code: 1011, reason: 'ws-error' },
  ]);
});
