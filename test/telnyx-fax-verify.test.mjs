import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_BODY_BYTES,
  decodeTelnyxPublicKey,
  extractSafeFaxEvent,
  onRequest as onFaxWebhook,
  resetFaxReplayCache,
  telnyxWebhookConfigured,
  verifyTelnyxWebhookSignature,
} from '../functions/api/telnyx/fax-webhook.js';
import { checkVerifyOtp, normalizeVerifyPhone, sendVerifyOtp, verifyConfigured } from '../cloudflare/worker/consultation-verify.mjs';
import { fixtureOtp, phoneAction } from '../cloudflare/worker/consultation-phone.mjs';
import { consultationWorker, derivationKey, origin } from './helpers/consultation-handoff.mjs';

const b64 = (bytes) => Buffer.from(bytes).toString('base64');

async function signTelnyx(privateKey, timestamp, rawBody) {
  const payload = new TextEncoder().encode(`${timestamp}|${rawBody}`);
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, payload));
  return b64(sig);
}

test('fax-webhook verifies raw 32-byte and SPKI/PEM Ed25519 keys, enforces zero-PHI and rejects forged/stale requests', async () => {
  const kp = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const spkiPub = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
  const rawPubB64 = b64(rawPub);
  const spkiPem = `-----BEGIN PUBLIC KEY-----\n${b64(spkiPub)}\n-----END PUBLIC KEY-----`;

  assert.equal(decodeTelnyxPublicKey(rawPubB64)?.format, 'raw');
  assert.equal(decodeTelnyxPublicKey(spkiPem)?.format, 'spki');
  assert.equal(decodeTelnyxPublicKey('not-valid'), null);
  assert.equal(telnyxWebhookConfigured({ SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64 }), true);
  assert.equal(telnyxWebhookConfigured({ TELNYX_PUBLIC_KEY: rawPubB64 }), false);
  assert.equal(telnyxWebhookConfigured({}), false);

  const nowSec = 1_765_000_000;
  const faxPayload = {
    data: {
      id: 'evt-fax-1',
      event_type: 'fax.delivered',
      occurred_at: '2026-12-05T14:50:00Z',
      payload: {
        fax_id: 'fax-abc-123',
        connection_id: '1943999888777666555',
        direction: 'outbound',
        status: 'delivered',
        page_count: 2,
        from: '+15145550100',
        to: '+15145550199',
        media_url: 'https://secret.example.invalid/fax.pdf?token=secret',
        original_media_url: 'https://secret.example.invalid/orig.pdf',
        stored_media_url: 'https://secret.example.invalid/stored.pdf',
        client_state: 'secret-patient-state',
      },
    },
  };
  const rawJson = JSON.stringify(faxPayload);
  const sig = await signTelnyx(kp.privateKey, String(nowSec), rawJson);

  // Raw 32-byte key + matching TELNYX_FAX_APP_ID -> 200 zero-PHI
  const okRawRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'telnyx-timestamp': String(nowSec),
        'telnyx-signature-ed25519': sig,
      },
      body: rawJson,
    }),
    env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64, TELNYX_FAX_APP_ID: '1943999888777666555' },
    nowSec,
  });
  assert.equal(okRawRes.status, 200);
  const okText = await okRawRes.text();
  assert.doesNotMatch(okText, /5145550100|5145550199|secret\.example|secret-patient-state|media_url/);
  assert.deepEqual(JSON.parse(okText), {
    ok: true,
    received: true,
    recognized: true,
    eventType: 'fax.delivered',
    faxId: 'fax-abc-123',
    status: 'delivered',
  });

  // Duplicate event within replay window is marked duplicate: true; reset clears cache for PEM test.
  const dupRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'telnyx-timestamp': String(nowSec),
        'telnyx-signature-ed25519': sig,
      },
      body: rawJson,
    }),
    env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64, TELNYX_FAX_APP_ID: '1943999888777666555' },
    nowSec: nowSec + 5,
  });
  assert.equal(dupRes.status, 200);
  assert.equal((await dupRes.json()).duplicate, true);
  resetFaxReplayCache();

  // SPKI PEM key within 300s clock skew -> 200
  const okPemRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'telnyx-timestamp': String(nowSec),
        'telnyx-signature-ed25519': sig,
      },
      body: rawJson,
    }),
    env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: spkiPem },
    nowSec: nowSec + 60,
  });
  assert.equal(okPemRes.status, 200);

  // Unrecognized event type still ACKs 200 with recognized: false
  const unknownPayload = JSON.stringify({ data: { event_type: 'fax.custom.unknown', payload: { fax_id: 'f-2', status: 'queued' } } });
  const unknownSig = await signTelnyx(kp.privateKey, String(nowSec), unknownPayload);
  const unknownRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
      method: 'POST',
      headers: { 'telnyx-timestamp': String(nowSec), 'telnyx-signature-ed25519': unknownSig },
      body: unknownPayload,
    }),
    env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64 },
    nowSec,
  });
  assert.equal(unknownRes.status, 200);
  assert.equal((await unknownRes.json()).recognized, false);

  // Missing connection_id when TELNYX_FAX_APP_ID is configured -> 403 fax-app-mismatch
  const missingConnPayload = JSON.stringify({ data: { id: 'evt-missing-conn', event_type: 'fax.delivered', payload: { fax_id: 'f-3', status: 'delivered' } } });
  const missingConnSig = await signTelnyx(kp.privateKey, String(nowSec), missingConnPayload);
  const missingConnRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
      method: 'POST',
      headers: { 'telnyx-timestamp': String(nowSec), 'telnyx-signature-ed25519': missingConnSig },
      body: missingConnPayload,
    }),
    env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64, TELNYX_FAX_APP_ID: '1943999888777666555' },
    nowSec,
  });
  assert.equal(missingConnRes.status, 403);
  assert.equal((await missingConnRes.json()).code, 'fax-app-mismatch');

  // App ID mismatch -> 403
  const mismatchRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
      method: 'POST',
      headers: { 'telnyx-timestamp': String(nowSec), 'telnyx-signature-ed25519': sig },
      body: rawJson,
    }),
    env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64, TELNYX_FAX_APP_ID: 'different-app-id' },
    nowSec,
  });
  assert.equal(mismatchRes.status, 403);
  assert.equal((await mismatchRes.json()).code, 'fax-app-mismatch');

  // Tampered body -> 401
  const tamperedRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
      method: 'POST',
      headers: { 'telnyx-timestamp': String(nowSec), 'telnyx-signature-ed25519': sig },
      body: rawJson + ' ',
    }),
    env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64 },
    nowSec,
  });
  assert.equal(tamperedRes.status, 401);
  assert.equal((await tamperedRes.json()).code, 'signature-invalid');

  // Invalid signature -> 401
  const badSigCheck = await verifyTelnyxWebhookSignature({
    rawBody: rawJson,
    signatureHeader: b64(new Uint8Array(64)),
    timestampHeader: String(nowSec),
    publicKey: rawPubB64,
    nowSec,
  });
  assert.deepEqual(badSigCheck, { ok: false, reason: 'signature-invalid' });

  // Stale & future timestamps -> 401 timestamp-out-of-range
  for (const drifted of [nowSec - 301, nowSec + 301]) {
    const driftedSig = await signTelnyx(kp.privateKey, String(drifted), rawJson);
    const staleRes = await onFaxWebhook({
      request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
        method: 'POST',
        headers: { 'telnyx-timestamp': String(drifted), 'telnyx-signature-ed25519': driftedSig },
        body: rawJson,
      }),
      env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64 },
      nowSec,
    });
    assert.equal(staleRes.status, 401);
    assert.equal((await staleRes.json()).code, 'timestamp-out-of-range');
  }

  // GET -> 405
  const getRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', { method: 'GET' }),
    env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64 },
    nowSec,
  });
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get('allow'), 'POST');

  // Missing public key -> 503
  const unconfiguredRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', { method: 'POST', body: rawJson }),
    env: {},
    nowSec,
  });
  assert.equal(unconfiguredRes.status, 503);
  assert.equal((await unconfiguredRes.json()).code, 'webhook-not-configured');

  // Oversized body > 64KB -> 413
  const oversizedRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
      method: 'POST',
      headers: { 'telnyx-timestamp': String(nowSec), 'telnyx-signature-ed25519': sig },
      body: 'x'.repeat(MAX_BODY_BYTES + 1),
    }),
    env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64 },
    nowSec,
  });
  assert.equal(oversizedRes.status, 413);
  assert.equal((await oversizedRes.json()).code, 'payload-too-large');

  // Direct helper zero-PHI assertion
  const extracted = extractSafeFaxEvent(faxPayload, '1943999888777666555');
  assert.equal(extracted.ok, true);
  assert.deepEqual(Object.keys(extracted.event).sort(), [
    'connectionId', 'direction', 'eventId', 'eventType', 'failureReason', 'faxId', 'occurredAt', 'pageCount', 'status',
  ]);
});

test('consultation-verify sends SMS/Voice verifications and checks codes cleanly', async () => {
  assert.equal(verifyConfigured({ TELNYX_API_KEY: 'KEY_TEST_123456', TELNYX_VERIFY_PROFILE_ID: 'prof-1' }), true);
  assert.equal(verifyConfigured({ TELNYX_API_KEY: 'KEY_TEST_123456' }), false);
  assert.equal(normalizeVerifyPhone('(514) 555-0199'), '+15145550199');
  assert.equal(normalizeVerifyPhone('bad'), null);

  const calls = [];
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.authorization, body });
    if (url.endsWith('/verifications/sms')) {
      return new Response(JSON.stringify({ data: { id: 'ver-sms-1' } }), { status: 200 });
    }
    if (url.endsWith('/verifications/call')) {
      return new Response(JSON.stringify({ data: { id: 'ver-call-1' } }), { status: 200 });
    }
    if (body.code === '12345') {
      return new Response(JSON.stringify({ data: { response_code: 'accepted' } }), { status: 200 });
    }
    if (body.code === '99999') {
      return new Response(JSON.stringify({ data: { response_code: 'rejected' } }), { status: 400 });
    }
    return new Response('upstream error', { status: 502 });
  };

  const env = { TELNYX_API_KEY: 'KEY_TEST_123456', TELNYX_VERIFY_PROFILE_ID: 'prof-qc-verify' };
  const smsRes = await sendVerifyOtp(env, { phone: '514-555-0199', channel: 'sms' }, fakeFetch);
  assert.deepEqual(smsRes, { ok: true, simulated: false, provider: 'telnyx-verify', channel: 'sms', verificationId: 'ver-sms-1' });
  assert.equal(calls[0].url, 'https://api.telnyx.com/v2/verifications/sms');
  assert.deepEqual(calls[0].body, { phone_number: '+15145550199', verify_profile_id: 'prof-qc-verify' });

  const callRes = await sendVerifyOtp(env, { phone: '514-555-0199', channel: 'voice' }, fakeFetch);
  assert.deepEqual(callRes, { ok: true, simulated: false, provider: 'telnyx-verify', channel: 'voice', verificationId: 'ver-call-1' });
  assert.equal(calls[1].url, 'https://api.telnyx.com/v2/verifications/call');

  const okCode = await checkVerifyOtp(env, { phone: '5145550199', code: '12345' }, fakeFetch);
  assert.deepEqual(okCode, { ok: true, accepted: true, provider: 'telnyx-verify' });
  assert.equal(calls[2].url, 'https://api.telnyx.com/v2/verifications/by_phone_number/%2B15145550199/actions/verify');

  const badCode = await checkVerifyOtp(env, { phone: '5145550199', code: '99999' }, fakeFetch);
  assert.deepEqual(badCode, { ok: true, accepted: false, provider: 'telnyx-verify' });

  const outage = await checkVerifyOtp(env, { phone: '5145550199', code: '77777' }, fakeFetch);
  assert.deepEqual(outage, { ok: false, code: 'verify-failed' });

  assert.deepEqual(await sendVerifyOtp({}, { phone: '5145550199' }, fakeFetch), { ok: false, code: 'verify-unavailable' });
  assert.deepEqual(await checkVerifyOtp(env, { phone: '5145550199', code: 'abc' }, fakeFetch), { ok: false, code: 'code-invalid' });
});

test('consultation-phone uses Telnyx Verify for demo/live phones while keeping synthetic fixture OTPs offline', async () => {
  const worker = await consultationWorker();
  try {
    const now = Date.now();
    const end = now + 3_600_000;
    const baseEnv = {
      CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
      CONSULTATION_DERIVATION_KEY: derivationKey,
      LOCAL_PREVIEW_DEMO_PHONES: '5145550199',
      TELNYX_API_KEY: 'KEY_TEST_123456',
      TELNYX_VERIFY_PROFILE_ID: 'prof-verify-1',
    };

    let mode = 'ok';
    const calls = [];
    const fakeFetch = async (url, init) => {
      const parsed = JSON.parse(init.body);
      calls.push({ url, parsed });
      if (url.includes('/verifications/call') || url.includes('/verifications/sms')) {
        if (mode === 'fail-send') return new Response('down', { status: 502 });
        return new Response(JSON.stringify({ data: { id: 'ver-live-1' } }), { status: 200 });
      }
      if (url.includes('/actions/verify')) {
        if (mode === 'fail-check') return new Response('down', { status: 502 });
        if (parsed.code === '54321') {
          return new Response(JSON.stringify({ data: { response_code: 'accepted' } }), { status: 200 });
        }
        return new Response(JSON.stringify({ data: { response_code: 'rejected' } }), { status: 400 });
      }
      throw new Error('Unexpected fetch: ' + url);
    };

    const dummyReq = new Request(`${origin}/relay/v1/handoff/pharmacy-start`, { method: 'POST', headers: { origin } });
    const signupPayload = {
      phone: '5145550199',
      flow: 'signup',
      channel: 'sms',
      branch: {
        name: 'Pharmacie Réelle Démo',
        street: '123 Rue Principale',
        city: 'Montréal',
        province: 'QC',
        postalCode: 'H2X 1A1',
      },
      email: 'demo-verify@example.invalid',
      password: 'Fictional-Pass-2026!',
      applicantName: 'Pharmacien Démo',
      authority: true,
    };

    // 1. Upstream failure rolls back pending challenge row so an immediate retry does not hit 429 cooldown
    mode = 'fail-send';
    const failStart = await phoneAction('pharmacy-start', baseEnv, worker.db, signupPayload, dummyReq, now, end, fakeFetch);
    assert.equal(failStart.status, 502);
    assert.equal((await failStart.json()).code, 'verify-failed');
    assert.equal(calls.length, 1);

    // 2. Immediate retry succeeds -> calls Telnyx Verify SMS endpoint and stores telnyx-verify proof prefix
    mode = 'ok';
    const liveStart = await phoneAction('pharmacy-start', baseEnv, worker.db, signupPayload, dummyReq, now + 100, end, fakeFetch);
    assert.equal(liveStart.status, 200);
    const liveBody = await liveStart.json();
    assert.equal(liveBody.provider, 'telnyx-verify');
    assert.equal(liveBody.simulated, false);
    assert.equal(liveBody.channel, 'sms');
    assert.equal(calls.length, 2);

    // 3. 45s cooldown enforces 429 without invoking Telnyx again
    const cooldownStart = await phoneAction('pharmacy-start', baseEnv, worker.db, signupPayload, dummyReq, now + 10_000, end, fakeFetch);
    assert.equal(cooldownStart.status, 429);
    assert.equal(calls.length, 2);

    // 4. Transient verify 502 outage returns 502 without burning attempts
    mode = 'fail-check';
    const checkOutage = await phoneAction('pharmacy-verify', baseEnv, worker.db, {
      challenge: liveBody.challenge,
      code: '54321',
      authorized: true,
    }, dummyReq, now + 11_000, end, fakeFetch);
    assert.equal(checkOutage.status, 502);
    const afterOutageRow = await worker.db.prepare('SELECT attempts FROM consultation_phone_challenges WHERE phone = ?')
      .bind('5145550199').first();
    assert.equal(afterOutageRow.attempts, 0);

    // 5. Wrong 5-digit code returns 403 and increments attempts
    mode = 'ok';
    const wrongVerify = await phoneAction('pharmacy-verify', baseEnv, worker.db, {
      challenge: liveBody.challenge,
      code: '11111',
      authorized: true,
    }, dummyReq, now + 12_000, end, fakeFetch);
    assert.equal(wrongVerify.status, 403);
    const afterWrongRow = await worker.db.prepare('SELECT attempts FROM consultation_phone_challenges WHERE phone = ?')
      .bind('5145550199').first();
    assert.equal(afterWrongRow.attempts, 1);

    // 6. Correct 5-digit code accepted by Telnyx Verify issues staff session cookie
    const okVerify = await phoneAction('pharmacy-verify', baseEnv, worker.db, {
      challenge: liveBody.challenge,
      code: '54321',
      authorized: true,
    }, dummyReq, now + 13_000, end, fakeFetch);
    assert.equal(okVerify.status, 200);
    assert.match(okVerify.headers.get('set-cookie') || '', /__Host-ps_consultation_staff=/);

    // 7. Built-in synthetic fixture phones stay offline via fixtureOtp even when Telnyx Verify env keys are loaded
    const callsBeforeFixture = calls.length;
    const fxStart = await phoneAction('pharmacy-start', baseEnv, worker.db, {
      phone: '5145550100',
      flow: 'signup',
    }, dummyReq, now + 14_000, end, fakeFetch);
    assert.equal(fxStart.status, 200);
    const fxBody = await fxStart.json();
    assert.equal(calls.length, callsBeforeFixture);
    assert.equal(fxBody.provider, undefined);
    const fxVerify = await phoneAction('pharmacy-verify', baseEnv, worker.db, {
      challenge: fxBody.challenge,
      code: await fixtureOtp(derivationKey, fxBody.challenge),
      authorized: true,
    }, dummyReq, now + 15_000, end, fakeFetch);
    assert.equal(fxVerify.status, 200);
    assert.equal(calls.length, callsBeforeFixture);
  } finally {
    await worker.mf.dispose();
  }
});
