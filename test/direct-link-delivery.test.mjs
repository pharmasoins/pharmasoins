import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pharmacyCaseAction } from '../cloudflare/worker/consultation-cases.mjs';
import { emailFrom, sendDirectLinkEmail } from '../cloudflare/worker/consultation-email.mjs';
import { composeDirectLinkSms, isGsm7, resetSmsSenderCacheForTests, sendDirectLinkSms } from '../cloudflare/worker/consultation-sms.mjs';
import { purgeConsultations } from '../cloudflare/worker/consultation-handoff.mjs';
import { onRequest as onDirectLink } from '../functions/api/direct-link.js';
import { onRequest as onShortLink } from '../functions/p/[id].js';
import { sha256Hex } from '../cloudflare/worker/pages-guard.mjs';
import { buildPages } from '../scripts/build-pages.mjs';
import { startVaultServer } from '../scripts/pharmacy-vault-server.mjs';
import { consultationWorker, derivationKey, fixtureOtp, origin, prefix } from './helpers/consultation-handoff.mjs';

const cookieFrom = (res) => res.headers.get('set-cookie').split(';')[0];

test('sendDirectLinkEmail sends live zero-PHI Resend payload and ignores injected clinical fields', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init: { ...init, body: JSON.parse(init.body) } });
    return new Response(JSON.stringify({ id: 'resend-msg-123' }), { status: 200 });
  };
  const reply = await sendDirectLinkEmail({ RESEND_API_KEY: 're_test_key_12345' }, {
    to: 'patient.fictif@example.invalid',
    url: 'https://pharmasoins.ca/p/ph-demo-1',
    pharmacyName: 'Pharmacie Fictive',
    locale: 'fr',
    patientName: 'Camille Confidentielle',
    symptoms: 'Douleur thoracique secrète',
    ramq: 'CONC85510100',
  }, fakeFetch);

  assert.equal(reply.ok, true);
  assert.equal(reply.simulated, false);
  assert.equal(reply.provider, 'resend');
  assert.equal(reply.id, 'resend-msg-123');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].init.headers.authorization, 'Bearer re_test_key_12345');
  assert.equal(calls[0].init.body.from, 'Pharmasoins <noreply@pharmasoins.ca>');
  assert.deepEqual(calls[0].init.body.to, ['patient.fictif@example.invalid']);
  assert.match(calls[0].init.body.subject, /Pharmacie Fictive/);
  assert.match(calls[0].init.body.text, /https:\/\/pharmasoins\.ca\/p\/ph-demo-1/);
  assert.doesNotMatch(calls[0].init.body.text + calls[0].init.body.html, /Camille|Confidentielle|thoracique|CONC85510100/);

  const badEmail = await sendDirectLinkEmail({ RESEND_API_KEY: 're_test_key_12345' }, {
    to: 'not-an-email',
    url: 'https://pharmasoins.ca/p/ph-demo-1',
  }, fakeFetch);
  assert.deepEqual(badEmail, { ok: false, code: 'email-invalid' });

  const simulated = await sendDirectLinkEmail({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' }, {
    to: 'patient.fictif@example.invalid',
    url: 'https://pharmasoins.ca/p/ph-demo-1?l=en',
    locale: 'en',
  }, fakeFetch);
  assert.equal(simulated.ok, true);
  assert.equal(simulated.simulated, true);

  const unavailable = await sendDirectLinkEmail({}, {
    to: 'patient.fictif@example.invalid',
    url: 'https://pharmasoins.ca/p/ph-demo-1',
  }, fakeFetch);
  assert.deepEqual(unavailable, { ok: false, code: 'email-unavailable' });

  const providerFail = await sendDirectLinkEmail({ RESEND_API_KEY: 're_test_key_12345' }, {
    to: 'patient.fictif@example.invalid',
    url: 'https://pharmasoins.ca/p/ph-demo-1',
  }, async () => new Response('fail', { status: 502 }));
  assert.deepEqual(providerFail, { ok: false, code: 'email-failed' });
});

test('sendDirectLinkSms sends live Telnyx GSM-7 <= 160 char payload and enforces zero-PHI contract', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init: { ...init, body: JSON.parse(init.body) } });
    return new Response(JSON.stringify({ data: { id: 'telnyx-msg-999' } }), { status: 200 });
  };
  const longAccentedName = 'Pharmacie St-Étienne — Côte-des-Neiges · Santé Québec Centrale Plus';
  const reply = await sendDirectLinkSms({
    SELF_HOSTED_MODE: 'true',
    TELNYX_API_KEY: 'KEY018F_FAKE_TELNYX_KEY_123456',
    TELNYX_FROM: '514-555-0100',
    TELNYX_MESSAGING_PROFILE_ID: 'prof-qc-1',
  }, {
    to: '(514) 555-0199',
    url: 'https://pharmasoins.ca/p/ph-1234567890abcdef',
    pharmacyName: longAccentedName,
    locale: 'fr',
    patientName: 'Jean Confidentiel',
    symptoms: 'Fièvre sévère secrète',
    ramq: 'CONJ80010100',
  }, fakeFetch);

  assert.equal(reply.ok, true);
  assert.equal(reply.simulated, false);
  assert.equal(reply.provider, 'telnyx');
  assert.equal(reply.id, 'telnyx-msg-999');
  assert.equal(reply.segments, 1);
  assert.equal(reply.gsm7, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.telnyx.com/v2/messages');
  assert.equal(calls[0].init.headers.authorization, 'Bearer KEY018F_FAKE_TELNYX_KEY_123456');
  assert.equal(calls[0].init.body.from, '+15145550100');
  assert.equal(calls[0].init.body.messaging_profile_id, 'prof-qc-1');
  assert.equal(calls[0].init.body.to, '+15145550199');
  assert.equal(calls[0].init.body.type, 'SMS');
  assert.equal(calls[0].init.body.auto_detect, false);
  assert.ok(calls[0].init.body.text.length <= 160, `SMS exceeded 160 chars: ${calls[0].init.body.text.length}`);
  assert.equal(isGsm7(calls[0].init.body.text), true);
  assert.doesNotMatch(calls[0].init.body.text, /Jean|Confidentiel|Fièvre|CONJ80010100/);

  const enSms = composeDirectLinkSms({
    url: 'https://pharmasoins.ca/p/ph-demo',
    pharmacyName: longAccentedName,
    locale: 'en',
  });
  assert.ok(enSms.length <= 160);
  assert.equal(isGsm7(enSms), true);

  const badPhone = await sendDirectLinkSms({
    TELNYX_API_KEY: 'KEY018F_FAKE_TELNYX_KEY_123456',
    TELNYX_FROM: '+15145550100',
  }, {
    to: '514-CALL-NOW',
    url: 'https://pharmasoins.ca/p/ph-demo',
  }, fakeFetch);
  assert.deepEqual(badPhone, { ok: false, code: 'phone-invalid' });

  const unavailable = await sendDirectLinkSms({}, {
    to: '5145550199',
    url: 'https://pharmasoins.ca/p/ph-demo',
  }, fakeFetch);
  assert.deepEqual(unavailable, { ok: false, code: 'sms-unavailable', reason: 'self-hosted-only' });

  const providerFail = await sendDirectLinkSms({
    SELF_HOSTED_MODE: 'true',
    TELNYX_API_KEY: 'KEY018F_FAKE_TELNYX_KEY_123456',
    TELNYX_FROM: '+15145550100',
  }, {
    to: '5145550199',
    url: 'https://pharmasoins.ca/p/ph-demo',
  }, async () => new Response('telnyx down', { status: 502 }));
  assert.deepEqual(providerFail, { ok: false, code: 'sms-failed' });
});

test('functions/p/[id] redirects valid short pharmacy links cleanly and refuses invalid paths', async () => {
  const resFr = await onShortLink({
    request: new Request('https://pharmasoins.ca/p/fx-qc-founder'),
    params: { id: 'fx-qc-founder' },
  });
  assert.equal(resFr.status, 302);
  assert.equal(resFr.headers.get('location'), '/formulaire?pharmacy=fx-qc-founder');
  assert.equal(resFr.headers.get('cache-control'), 'no-store');
  assert.equal(resFr.headers.get('x-robots-tag'), 'noindex');

  const resEnCat = await onShortLink({
    request: new Request('https://pharmasoins.ca/p/ph-abc_123?l=en&c=nouveau-dossier'),
    params: { id: 'ph-abc_123' },
  });
  assert.equal(resEnCat.status, 302);
  assert.equal(resEnCat.headers.get('location'), '/formulaire?pharmacy=ph-abc_123&lang=en&category=nouveau-dossier');

  const badId = await onShortLink({
    request: new Request('https://pharmasoins.ca/p/..'),
    params: { id: '..' },
  });
  assert.equal(badId.status, 404);

  const badMethod = await onShortLink({
    request: new Request('https://pharmasoins.ca/p/fx-qc-founder', { method: 'POST' }),
    params: { id: 'fx-qc-founder' },
  });
  assert.equal(badMethod.status, 405);
});

test('worker direct-link endpoints enforce auth, hash destinations in D1, rate-limit, and purge stale rows', async () => {
  const runner = await consultationWorker();
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  const send = (action, body, cookie) => runner.proxy(new Request(origin + prefix + action, {
    method: body === null ? 'GET' : 'POST',
    headers: {
      origin,
      ...(cookie ? { cookie } : {}),
      ...(body === null ? {} : { 'content-type': 'application/json' }),
    },
    body: body === null ? undefined : JSON.stringify(body),
  }));

  try {
    const unauth = await send('pharmacy-direct-link-status', null);
    assert.equal(unauth.status, 401);
    const unauthSend = await send('pharmacy-send-direct-link', { channel: 'sms', destination: '5145550199' });
    assert.equal(unauthSend.status, 401);

    const began = await (await send('pharmacy-start', { phone: '5141111111', flow: 'signup' })).json();
    const staffCookie = cookieFrom(await send('pharmacy-verify', {
      challenge: began.challenge, code: await fixtureOtp(derivationKey, began.challenge), authorized: true,
    }));

    const statusRes = await send('pharmacy-direct-link-status', null, staffCookie);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.ok, true);
    assert.equal(statusBody.shortPath, '/p/fx-qc-founder');
    assert.deepEqual(statusBody.email, { ready: true, mode: 'simulated', provider: 'resend' });
    assert.deepEqual(statusBody.sms, { ready: true, mode: 'simulated', provider: 'telnyx' });

    const smsRes = await send('pharmacy-send-direct-link', {
      channel: 'sms',
      destination: '514-555-0199',
      locale: 'fr',
      origin,
      patientName: 'Secret Name Should Not Be Stored',
    }, staffCookie);
    assert.equal(smsRes.status, 200);
    const smsBody = await smsRes.json();
    assert.equal(smsBody.ok, true);
    assert.equal(smsBody.simulated, true);
    assert.equal(smsBody.provider, 'telnyx');
    assert.equal(smsBody.url, 'https://pharmasoins.ca/p/fx-qc-founder');
    assert.equal(smsBody.segments, 1);
    assert.equal(smsBody.gsm7, true);

    const emailRes = await send('pharmacy-send-direct-link', {
      channel: 'email',
      destination: 'Patient.Test@Example.Invalid',
      locale: 'en',
      origin,
    }, staffCookie);
    assert.equal(emailRes.status, 200);
    const emailBody = await emailRes.json();
    assert.equal(emailBody.ok, true);
    assert.equal(emailBody.simulated, true);
    assert.equal(emailBody.provider, 'resend');
    assert.equal(emailBody.url, 'https://pharmasoins.ca/p/fx-qc-founder?l=en');

    // Cooldown triggers immediately on same hashed destination.
    const dupSms = await send('pharmacy-send-direct-link', {
      channel: 'sms',
      destination: '(514) 555-0199',
      origin,
    }, staffCookie);
    assert.equal(dupSms.status, 429);
    const dupBody = await dupSms.json();
    assert.equal(dupBody.code, 'recipient-rate-limited');
    assert.ok(dupBody.retryAfterSec >= 1);

    // D1 log must never contain raw phone or email addresses.
    const rows = await runner.db.prepare('SELECT channel, dest_hash, sent_at FROM consultation_direct_link_sends').all();
    assert.equal(rows.results.length, 2);
    const dumped = JSON.stringify(rows.results);
    assert.doesNotMatch(dumped, /5145550199|patient\.test|example\.invalid|Secret Name/i);
    for (const row of rows.results) {
      assert.match(row.dest_hash, /^[a-f0-9]{64}$/);
    }

    // Purge cleans rows older than 24h while preserving recent rows.
    await runner.db.prepare(`
      INSERT INTO consultation_direct_link_sends (pharmacy_id, channel, dest_hash, sent_at)
      VALUES ('fx-qc-founder', 'sms', '0000000000000000000000000000000000000000000000000000000000000000', ?)
    `).bind(Date.now() - 25 * 60 * 60_000).run();
    await purgeConsultations({ CONSULTATION_DB: runner.db, CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
    const afterPurge = await runner.db.prepare('SELECT count(*) AS n FROM consultation_direct_link_sends').first();
    assert.equal(Number(afterPurge.n), 2);
  } finally {
    await runner.mf.dispose();
  }
});

test('composeDirectLinkSms preserves long waiting-room URLs intact in GSM-7 and calculates multi-segment count', async () => {
  const vaultId = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const pk = `${'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-'.slice(0, 43)}.${'zyxwvutsrqponmlkjihgfedcba9876543210_-'.slice(0, 43)}`;
  const longUrl = `https://pharmasoins.ca/formulaire#mode=qr&patient=1&v=${vaultId}&pk=${pk}&pn=Pharmacie+St-%C3%89tienne`;
  assert.ok(longUrl.length > 160);

  const frText = composeDirectLinkSms({ url: longUrl, pharmacyName: 'Pharmacie St-Étienne', locale: 'fr' });
  assert.ok(frText.includes(longUrl), 'French SMS must preserve full waiting-room URL without truncation');
  assert.equal(isGsm7(frText), true);
  assert.ok(frText.length > 160);
  assert.ok(frText.startsWith('Formulaire Pharmasoins : '));
  assert.ok(frText.endsWith(' (911)'));

  const enText = composeDirectLinkSms({ url: longUrl, pharmacyName: 'Pharmacie St-Étienne', locale: 'en' });
  assert.ok(enText.includes(longUrl), 'English SMS must preserve full waiting-room URL without truncation');
  assert.equal(isGsm7(enText), true);
  assert.ok(enText.startsWith('Fill your Pharmasoins form: '));
  assert.ok(enText.endsWith(' (911)'));

  // Non-GSM-7 characters in an unencoded URL query/hash are percent-encoded safely without truncating.
  const nonGsmUrl = `https://pharmasoins.ca/formulaire#mode=qr&patient=1&v=${vaultId}&pk=${pk}&pn=Pharmacie~F%C3%AAte`;
  const safeText = composeDirectLinkSms({ url: nonGsmUrl, locale: 'fr' });
  assert.equal(isGsm7(safeText), true);
  assert.ok(safeText.includes('%7E'));
  assert.ok(safeText.includes(pk));

  const simReply = await sendDirectLinkSms({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' }, {
    to: '514-555-0191',
    url: longUrl,
    pharmacyName: 'Pharmacie St-Étienne',
    locale: 'fr',
  });
  assert.equal(simReply.ok, true);
  assert.equal(simReply.simulated, true);
  assert.equal(simReply.gsm7, true);
  assert.equal(simReply.segments, Math.ceil(frText.length / 153));
  assert.ok(simReply.segments >= 2);
  assert.ok(simReply.text.includes(longUrl));

  let postedBody = null;
  const liveReply = await sendDirectLinkSms({
    SELF_HOSTED_MODE: 'true',
    TELNYX_API_KEY: 'KEY018F_FAKE_TELNYX_KEY_123456',
    TELNYX_FROM: '+15145550100',
  }, {
    to: '514-555-0192',
    url: longUrl,
    pharmacyName: 'Pharmacie St-Étienne',
    locale: 'en',
  }, async (_endpoint, init) => {
    postedBody = JSON.parse(init.body);
    return new Response(JSON.stringify({ data: { id: 'telnyx-long-1' } }), { status: 200 });
  });
  assert.equal(liveReply.ok, true);
  assert.equal(liveReply.simulated, false);
  assert.equal(liveReply.segments, Math.ceil(enText.length / 153));
  assert.equal(liveReply.gsm7, true);
  assert.ok(postedBody.text.includes(longUrl));
});

test('sendDirectLinkEmail renders branded zero-PHI HTML card and respects RESEND_RECEIPT_FROM fallback', async () => {
  assert.equal(emailFrom({ RESEND_RECEIPT_FROM: 'Suivi <suivi@pharmasoins.ca>' }), 'Suivi <suivi@pharmasoins.ca>');
  assert.equal(
    emailFrom({ RESEND_FROM: 'Noreply <noreply@pharmasoins.ca>', RESEND_RECEIPT_FROM: 'Suivi <suivi@pharmasoins.ca>' }),
    'Noreply <noreply@pharmasoins.ca>',
  );

  let posted = null;
  const res = await sendDirectLinkEmail({
    RESEND_API_KEY: 're_test_key_12345',
    RESEND_RECEIPT_FROM: 'Pharmasoins <suivi@pharmasoins.ca>',
  }, {
    to: 'patient@example.invalid',
    url: 'https://pharmasoins.ca/formulaire?pharmacy=fx-qc-founder',
    pharmacyName: 'Pharmacie <Nord> & Co',
    locale: 'fr',
  }, async (_url, init) => {
    posted = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: 'resend-card-1' }), { status: 200 });
  });

  assert.equal(res.ok, true);
  assert.equal(posted.from, 'Pharmasoins <suivi@pharmasoins.ca>');
  assert.match(posted.html, /#086b65/);
  assert.match(posted.html, /Pharmacie &lt;Nord&gt; &amp; Co/);
  assert.match(posted.html, /911/);
  assert.match(posted.html, /811/);
  assert.match(posted.html, /href="https:\/\/pharmasoins\.ca\/formulaire\?pharmacy=fx-qc-founder"/);
  assert.match(posted.html, /aucun renseignement clinique/i);
});

test('functions/api/direct-link GET and POST enforce security, URL allowlist, and hashed rate limits', async (t) => {
  const mkPost = (body, {
    originUrl = 'https://pharmasoins.ca',
    headers = {},
  } = {}) => new Request(`${originUrl}/api/direct-link`, {
    method: 'POST',
    headers: {
      origin: originUrl,
      'content-type': 'application/json',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  // GET unavailable without credentials or fixture mode, never exposing vendor names.
  const getUnavail = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', { method: 'GET' }),
    env: {},
  });
  assert.equal(getUnavail.status, 200);
  assert.equal(getUnavail.headers.get('strict-transport-security'), 'max-age=31536000');
  const unavailJson = await getUnavail.json();
  assert.deepEqual(unavailJson, {
    ok: true,
    email: { ready: false, mode: 'unavailable', reason: 'self-hosted-only' },
    sms: { ready: false, mode: 'unavailable', reason: 'self-hosted-only' },
  });
  assert.doesNotMatch(JSON.stringify(unavailJson), /telnyx|resend/i);

  // GET simulated in isolated-fixtures mode.
  const getSim = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', { method: 'GET' }),
    env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
  });
  assert.deepEqual(await getSim.json(), {
    ok: true,
    email: { ready: true, mode: 'simulated' },
    sms: { ready: true, mode: 'simulated' },
  });

  // GET live fails closed with auth-required unless DIRECT_LINK_AUTH_TOKEN or TURNSTILE_SECRET_KEY is configured, never exposing vendor names.
  const getLiveUnauth = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', { method: 'GET' }),
    env: {
      SELF_HOSTED_MODE: 'true',
      RESEND_API_KEY: 're_test_key_12345',
      TELNYX_API_KEY: 'KEY018F_FAKE_TELNYX_KEY_123456',
      TELNYX_FROM: '+15145550100',
    },
  });
  const liveUnauthJson = await getLiveUnauth.json();
  assert.deepEqual(liveUnauthJson, {
    ok: true,
    email: { ready: false, mode: 'auth-required', reason: 'auth-required' },
    sms: { ready: false, mode: 'auth-required', reason: 'auth-required' },
  });
  assert.doesNotMatch(JSON.stringify(liveUnauthJson), /telnyx|resend/i);

  const liveEnvWithGate = {
    SELF_HOSTED_MODE: 'true',
    RESEND_API_KEY: 're_test_key_12345',
    TELNYX_API_KEY: 'KEY018F_FAKE_TELNYX_KEY_123456',
    TELNYX_FROM: '+15145550100',
    DIRECT_LINK_AUTH_TOKEN: 'dl-secret-token-2026',
    // Live non-loopback POSTs require a durable rate-limit backend (D1 or CF RL).
    RL: { limit: async () => ({ success: true }) },
  };
  const getLive = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', { method: 'GET' }),
    env: liveEnvWithGate,
  });
  const liveJson = await getLive.json();
  assert.deepEqual(liveJson, {
    ok: true,
    email: { ready: true, mode: 'live' },
    sms: { ready: true, mode: 'live' },
  });
  assert.doesNotMatch(JSON.stringify(liveJson), /telnyx|resend/i);
  assert.equal(getLive.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");

  // Live POST on public origin rejects requests without auth token/Turnstile, accepts with valid token, and strips CR/LF in pharmacyName.
  const livePostUnauth = await onDirectLink({
    request: mkPost({
      channel: 'email',
      destination: 'patient@example.invalid',
      url: 'https://pharmasoins.ca/p/fx-qc-founder',
    }, { headers: { 'cf-connecting-ip': '198.51.100.77' } }),
    env: liveEnvWithGate,
  });
  assert.equal(livePostUnauth.status, 403);
  assert.equal((await livePostUnauth.json()).code, 'direct-link-auth-required');

  let sentSubject = '';
  const livePostOk = await onDirectLink({
    request: mkPost({
      channel: 'email',
      destination: 'patient@example.invalid',
      url: 'https://pharmasoins.ca/p/fx-qc-founder',
      pharmacyName: "Pharmacie Nord\r\nBcc: attacker@evil.invalid",
    }, {
      headers: {
        'cf-connecting-ip': '198.51.100.77',
        'x-ps-direct-link-token': 'dl-secret-token-2026',
      },
    }),
    env: liveEnvWithGate,
    fetchImpl: async (_url, init) => {
      sentSubject = JSON.parse(init.body).subject;
      return new Response(JSON.stringify({ id: 'live-msg-1' }), { status: 200 });
    },
  });
  assert.equal(livePostOk.status, 200);
  assert.doesNotMatch(sentSubject, /[\r\n]/);

  // SMS URL longer than MAX_SMS_URL_LENGTH (512) is rejected cleanly.
  const longSmsUrl = `https://pharmasoins.ca/formulaire#mode=qr&patient=1&v=${'a'.repeat(32)}&pk=${'B'.repeat(43)}.${'C'.repeat(43)}&pn=${'x'.repeat(420)}`;
  const longSmsRes = await onDirectLink({
    request: mkPost({ channel: 'sms', destination: '5145550199', url: longSmsUrl }),
    env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
  });
  assert.equal(longSmsRes.status, 400);
  assert.equal((await longSmsRes.json()).code, 'url-invalid');

  // Unsupported method -> 405.
  const badMethod = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', { method: 'DELETE' }),
    env: {},
  });
  assert.equal(badMethod.status, 405);
  assert.equal((await badMethod.json()).code, 'method-not-allowed');

  const simEnv = { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' };
  const validQrUrl = `https://pharmasoins.ca/formulaire#mode=qr&patient=1&v=${'a'.repeat(32)}&pk=${'B'.repeat(43)}.${'C'.repeat(43)}&pn=Pharmacie+Test`;

  // Missing or mismatched origin, or cross-site Sec-Fetch-Site -> 403.
  const missingOrigin = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'sms', destination: '5145550101', url: validQrUrl }),
    }),
    env: simEnv,
  });
  assert.equal(missingOrigin.status, 403);
  assert.equal((await missingOrigin.json()).code, 'origin-refused');

  const evilOrigin = await onDirectLink({
    request: mkPost({ channel: 'sms', destination: '5145550101', url: validQrUrl }, {
      headers: { origin: 'https://evil.invalid' },
    }),
    env: simEnv,
  });
  assert.equal(evilOrigin.status, 403);

  const crossSite = await onDirectLink({
    request: mkPost({ channel: 'sms', destination: '5145550101', url: validQrUrl }, {
      headers: { 'sec-fetch-site': 'cross-site' },
    }),
    env: simEnv,
  });
  assert.equal(crossSite.status, 403);

  // Oversized JSON body -> 413.
  const tooBig = await onDirectLink({
    request: mkPost(JSON.stringify({ channel: 'sms', destination: '5145550101', url: validQrUrl, pharmacyName: 'x'.repeat(4200) })),
    env: simEnv,
  });
  assert.equal(tooBig.status, 413);
  assert.equal((await tooBig.json()).code, 'body-too-large');

  // Unexpected top-level keys rejected -> 400 request-invalid.
  const extraKey = await onDirectLink({
    request: mkPost({ channel: 'sms', destination: '5145550101', url: validQrUrl, ramq: 'ABCD80010100' }),
    env: simEnv,
  });
  assert.equal(extraKey.status, 400);
  assert.equal((await extraKey.json()).code, 'request-invalid');

  // Invalid URLs rejected -> 400 url-invalid.
  for (const badUrl of [
    'https://evil.invalid/p/fx-qc-founder',
    'https://pharmasoins.ca/remise#case=' + 'a'.repeat(64),
    'https://pharmasoins.ca/formulaire',
    'https://pharmasoins.ca/formulaire?pharmacy=fx-qc-founder&evil=1',
    'https://pharmasoins.ca/formulaire#mode=qr&patient=1&v=short&pk=abcdefgh12345678',
    `https://pharmasoins.ca/formulaire#mode=qr&patient=1&v=${'a'.repeat(32)}&pk=abcdefgh12345678&extra=phi`,
    'https://pharmasoins.ca/p/ab',
    'https://pharmasoins.ca/p/fx-qc-founder#unexpected',
    'https://pharmasoins.ca/p/fx-qc-founder?bad=1',
    `https://pharmasoins.ca/formulaire?pharmacy=${'a'.repeat(1025)}`,
  ]) {
    const res = await onDirectLink({
      request: mkPost({ channel: 'email', destination: 'patient@example.invalid', url: badUrl }),
      env: simEnv,
    });
    assert.equal(res.status, 400, `Expected 400 for ${badUrl}`);
    assert.equal((await res.json()).code, 'url-invalid', badUrl);
  }

  // Unconfigured provider returns 503 and does not burn rate limit.
  const unavailSend = await onDirectLink({
    request: mkPost({
      channel: 'sms',
      destination: '514-555-0140',
      url: validQrUrl,
    }, { headers: { 'cf-connecting-ip': '198.51.100.10' } }),
    env: {},
  });
  assert.equal(unavailSend.status, 503);
  assert.equal((await unavailSend.json()).code, 'sms-unavailable');

  // Valid local-first long QR SMS on local preview origin -> 200 with segments >= 2 and gsm7=true.
  const localQrUrl = `http://127.0.0.1:8788/formulaire#mode=qr&patient=1&v=${'a'.repeat(32)}&pk=${'B'.repeat(43)}.${'C'.repeat(43)}&pn=Pharmacie+Locale`;
  const okSms = await onDirectLink({
    request: mkPost({
      channel: 'sms',
      destination: '514-555-0140',
      url: localQrUrl,
      pharmacyName: 'Pharmacie Locale',
      locale: 'fr',
    }, { originUrl: 'http://127.0.0.1:8788', headers: { 'cf-connecting-ip': '198.51.100.10', 'sec-fetch-site': 'same-origin' } }),
    env: simEnv,
  });
  assert.equal(okSms.status, 200);
  const okSmsJson = await okSms.json();
  assert.equal(okSmsJson.ok, true);
  assert.equal(okSmsJson.sent, true);
  assert.equal(okSmsJson.channel, 'sms');
  assert.equal(okSmsJson.simulated, true);
  assert.equal(okSmsJson.url, localQrUrl);
  assert.equal(okSmsJson.gsm7, true);
  assert.ok(okSmsJson.segments >= 2);
  assert.equal('provider' in okSmsJson, false);

  // Immediate repeat to same phone (different formatting) -> 429 recipient-rate-limited.
  const dupSms = await onDirectLink({
    request: mkPost({
      channel: 'sms',
      destination: '(514) 555-0140',
      url: localQrUrl,
    }, { originUrl: 'http://127.0.0.1:8788', headers: { 'cf-connecting-ip': '198.51.100.10' } }),
    env: simEnv,
  });
  assert.equal(dupSms.status, 429);
  const dupSmsJson = await dupSms.json();
  assert.equal(dupSmsJson.code, 'recipient-rate-limited');
  assert.ok(dupSmsJson.retryAfterSec >= 1);

  // Valid email dispatch with /formulaire?pharmacy=<id>&lang=en -> 200.
  const okEmail = await onDirectLink({
    request: mkPost({
      channel: 'email',
      destination: 'Direct.Patient@Example.Invalid',
      url: 'https://pharmasoins.ca/formulaire?pharmacy=fx-qc-founder&lang=en',
      pharmacyName: 'Pharmacie Fictive',
      locale: 'en',
    }, { headers: { 'cf-connecting-ip': '198.51.100.10' } }),
    env: simEnv,
  });
  assert.equal(okEmail.status, 200);
  const okEmailJson = await okEmail.json();
  assert.deepEqual(okEmailJson, {
    ok: true,
    sent: true,
    channel: 'email',
    simulated: true,
    url: 'https://pharmasoins.ca/formulaire?pharmacy=fx-qc-founder&lang=en',
  });

  // 15-minute recipient window (max 3) and IP hourly cap (30 SMS) tested with mocked Date.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * 60 * 60_000 });
  const winPhone = '514-555-0141';
  const winIp = '198.51.100.20';
  for (let i = 0; i < 3; i += 1) {
    const r = await onDirectLink({
      request: mkPost({
        channel: 'sms',
        destination: winPhone,
        url: 'https://pharmasoins.ca/p/fx-qc-founder?l=fr&c=consultation',
      }, { headers: { 'cf-connecting-ip': winIp } }),
      env: simEnv,
    });
    assert.equal(r.status, 200, `window send ${i + 1}`);
    t.mock.timers.tick(61_000);
  }
  const fourthInWindow = await onDirectLink({
    request: mkPost({
      channel: 'sms',
      destination: winPhone,
      url: 'https://pharmasoins.ca/p/fx-qc-founder',
    }, { headers: { 'cf-connecting-ip': winIp } }),
    env: simEnv,
  });
  assert.equal(fourthInWindow.status, 429);
  assert.equal((await fourthInWindow.json()).code, 'recipient-rate-limited');

  // IP hourly cap: 27 more SMS (total 30 on winIp) succeed, 31st returns pharmacy-rate-limited.
  for (let i = 0; i < 27; i += 1) {
    const phone = `514555${String(1000 + i).padStart(4, '0')}`;
    const r = await onDirectLink({
      request: mkPost({
        channel: 'sms',
        destination: phone,
        url: 'https://pharmasoins.ca/p/fx-qc-founder',
      }, { headers: { 'cf-connecting-ip': winIp } }),
      env: simEnv,
    });
    assert.equal(r.status, 200, `hourly SMS ${i + 4}`);
  }
  const capHit = await onDirectLink({
    request: mkPost({
      channel: 'sms',
      destination: '5145559999',
      url: 'https://pharmasoins.ca/p/fx-qc-founder',
    }, { headers: { 'cf-connecting-ip': winIp } }),
    env: simEnv,
  });
  assert.equal(capHit.status, 429);
  assert.equal((await capHit.json()).code, 'pharmacy-rate-limited');
});

test('direct-link accepts the pharmacy public-inbox session as the live send gate', async () => {
  const token = 'a'.repeat(64);
  const sessionHash = await sha256Hex(`pubinbox-sess|${token}`);
  const mockDb = {
    prepare() {
      return {
        bind(key) {
          return {
            async first() {
              return key === sessionHash
                ? { vault_id: `pub-${'b'.repeat(32)}`, expires_at: Date.now() + 60_000 }
                : null;
            },
            async run() {
              return { success: true };
            },
          };
        },
      };
    },
  };
  const env = {
    SELF_HOSTED_MODE: 'true',
    RESEND_API_KEY: 're_test_key_12345',
    RESEND_FROM: 'receipts@example.invalid',
    REMOTE_VAULT_DB: mockDb,
  };
  const headers = {
    origin: 'https://pharmasoins.ca',
    'content-type': 'application/json',
    'x-ps-inbox-token': token,
    'cf-connecting-ip': '203.0.113.55',
  };
  const getRes = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', { method: 'GET', headers }),
    env,
  });
  assert.equal(getRes.status, 200);
  assert.equal((await getRes.json()).email.mode, 'live');

  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ id: 'resend-session-1' }), { status: 200 });
  };
  const postRes = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        channel: 'email',
        destination: 'patient.fictif@example.invalid',
        url: 'https://pharmasoins.ca/formulaire?pharmacy=ph-demo-1',
        locale: 'fr',
      }),
    }),
    env,
    fetchImpl: fakeFetch,
  });
  assert.equal(postRes.status, 200, await postRes.text());
  assert.equal(calls.length, 1);
});

test('pharmacy-vault-server mounts /api/direct-link GET and POST over HTTP', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-link-vault-'));
  const distDir = path.join(tmpRoot, 'dist');
  const vaultDir = path.join(tmpRoot, 'vault');
  buildPages({ outDir: distDir });
  const savedEnv = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    TELNYX_API_KEY: process.env.TELNYX_API_KEY,
    CONSULTATION_PHARMACY_MODE: process.env.CONSULTATION_PHARMACY_MODE,
  };
  delete process.env.RESEND_API_KEY;
  delete process.env.TELNYX_API_KEY;
  process.env.CONSULTATION_PHARMACY_MODE = 'isolated-fixtures';
  const srv = await startVaultServer({ dir: vaultDir, distDir, port: 0, host: '127.0.0.1' });
  try {
    const getRes = await fetch(`${srv.origin}/api/direct-link`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get('strict-transport-security'), null);
    const getBody = await getRes.json();
    assert.deepEqual(getBody, {
      ok: true,
      email: { ready: true, mode: 'simulated' },
      sms: { ready: true, mode: 'simulated' },
    });
    assert.doesNotMatch(JSON.stringify(getBody), /telnyx|resend/i);

    const qrUrl = `${srv.origin}/formulaire#mode=qr&patient=1&v=${'b'.repeat(32)}&pk=${'A'.repeat(43)}.${'C'.repeat(43)}&pn=Vault+Local`;
    const postRes = await fetch(`${srv.origin}/api/direct-link`, {
      method: 'POST',
      headers: { origin: srv.origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        channel: 'sms',
        destination: '514-555-0149',
        url: qrUrl,
        pharmacyName: 'Pharmacie Coffre',
        locale: 'fr',
      }),
    });
    assert.equal(postRes.status, 200);
    const postBody = await postRes.json();
    assert.equal(postBody.ok, true);
    assert.equal(postBody.sent, true);
    assert.equal(postBody.channel, 'sms');
    assert.equal(postBody.simulated, true);
    assert.equal(postBody.url, qrUrl);
    assert.equal(postBody.gsm7, true);
    assert.ok(postBody.segments >= 2);
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await srv.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('onDirectLink returns 502 with sanitized error code when live Resend or Telnyx upstream fails', async () => {
  const env = {
    SELF_HOSTED_MODE: 'true',
    RESEND_API_KEY: 're_test_key_12345',
    TELNYX_API_KEY: 'KEY018F_FAKE_TELNYX_KEY_123456',
    TELNYX_FROM: '+15145550100',
    DIRECT_LINK_AUTH_TOKEN: 'dl-secret-token-2026',
    RL: { limit: async () => ({ success: true }) },
  };
  const failFetch = async () => new Response('upstream failure secret stack', { status: 500 });
  const emailFail = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', {
      method: 'POST',
      headers: {
        origin: 'https://pharmasoins.ca',
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.88',
        'x-ps-direct-link-token': 'dl-secret-token-2026',
      },
      body: JSON.stringify({
        channel: 'email',
        destination: 'patient-502@example.invalid',
        url: 'https://pharmasoins.ca/p/fx-qc-founder',
        pharmacyName: 'Pharmacie Test',
      }),
    }),
    env,
    fetchImpl: failFetch,
  });
  assert.equal(emailFail.status, 502);
  const emailBody = await emailFail.json();
  assert.equal(emailBody.ok, false);
  assert.equal(emailBody.code, 'email-failed');
  assert.doesNotMatch(JSON.stringify(emailBody), /resend|stack/i);

  const smsFail = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', {
      method: 'POST',
      headers: {
        origin: 'https://pharmasoins.ca',
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.89',
        'x-ps-direct-link-token': 'dl-secret-token-2026',
      },
      body: JSON.stringify({
        channel: 'sms',
        destination: '514-555-0188',
        url: 'https://pharmasoins.ca/p/fx-qc-founder',
        pharmacyName: 'Pharmacie Test',
      }),
    }),
    env,
    fetchImpl: failFetch,
  });
  assert.equal(smsFail.status, 502);
  const smsBody = await smsFail.json();
  assert.equal(smsBody.ok, false);
  assert.equal(smsBody.code, 'sms-failed');
  assert.doesNotMatch(JSON.stringify(smsBody), /telnyx|stack/i);
});

test('onDirectLink fails closed on a live public origin when no durable rate-limit backend is bound', async () => {
  const response = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', {
      method: 'POST',
      headers: {
        origin: 'https://pharmasoins.ca',
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.99',
        'x-ps-direct-link-token': 'dl-secret-token-2026',
      },
      body: JSON.stringify({
        channel: 'email',
        destination: 'no-backend@example.invalid',
        url: 'https://pharmasoins.ca/p/fx-qc-founder',
      }),
    }),
    env: {
      SELF_HOSTED_MODE: 'true',
      RESEND_API_KEY: 're_test_key_12345',
      DIRECT_LINK_AUTH_TOKEN: 'dl-secret-token-2026',
    },
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'rate-limit-backend-required');
});

test('Security Wave 1 (C2/M2): concurrent bursts cannot bypass reserve-before-send and D1 enforces durable rate limits across isolates', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const d1MigrationSql = await fs.readFile(new URL('../cloudflare/remote-vault-migrations/0002_rate_limits.sql', import.meta.url), 'utf8');
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(d1MigrationSql);
  const durableDb = {
    prepare(sql) {
      return {
        bind(...args) {
          const stmt = sqlite.prepare(sql);
          return {
            first: async () => stmt.get(...args) ?? null,
            all: async () => ({ results: stmt.all(...args) }),
            run: async () => {
              const info = stmt.run(...args);
              return { success: true, meta: { changes: Number(info.changes ?? 0) } };
            },
          };
        },
      };
    },
  };

  let upstreamSends = 0;
  let releaseUpstream;
  const gate = new Promise((resolve) => { releaseUpstream = resolve; });
  const slowFetch = async () => {
    upstreamSends += 1;
    await gate;
    return new Response(JSON.stringify({ id: 'slow-1' }), { status: 200 });
  };
  const liveEnv = {
    SELF_HOSTED_MODE: 'true',
    RESEND_API_KEY: 're_test_key_12345',
    RESEND_FROM: 'Pharmasoins <noreply@pharmasoins.ca>',
    DIRECT_LINK_AUTH_TOKEN: 'dl-race-token',
    RATE_LIMIT_DB: durableDb,
  };
  const mkRaceReq = (ip = '198.51.100.90') => new Request('https://pharmasoins.ca/api/direct-link', {
    method: 'POST',
    headers: {
      origin: 'https://pharmasoins.ca',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      'cf-connecting-ip': ip,
      'x-ps-direct-link-token': 'dl-race-token',
    },
    body: JSON.stringify({
      channel: 'email',
      destination: 'race-victim@example.invalid',
      url: 'https://pharmasoins.ca/p/fx-qc-founder',
      pharmacyName: 'Pharmacie Test',
    }),
  });

  const p1 = onDirectLink({ request: mkRaceReq('198.51.100.90'), env: liveEnv, fetchImpl: slowFetch });
  const p2 = onDirectLink({ request: mkRaceReq('198.51.100.91'), env: liveEnv, fetchImpl: slowFetch });
  releaseUpstream();
  const [r1, r2] = await Promise.all([p1, p2]);
  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 429]);
  assert.equal(upstreamSends, 1, 'reserve-before-send must block the concurrent duplicate before calling upstream');
});

test('Security Wave 2 (M2 worker): pharmacy-send-direct-link reserves atomically before send and refunds on provider failure', async () => {
  const runner = await consultationWorker();
  await runner.set({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' });
  const origFetch = globalThis.fetch;
  const send = (action, body, cookie) => runner.proxy(new Request(origin + prefix + action, {
    method: body === null ? 'GET' : 'POST',
    headers: {
      ...(body !== null && { origin, 'content-type': 'application/json' }),
      ...(cookie && { cookie }),
    },
    body: body === null ? undefined : JSON.stringify(body),
  }));
  const cookieFrom = (res) => res.headers.get('set-cookie')?.split(';')[0];

  try {
    const began = await (await send('pharmacy-start', { phone: '5141111111', flow: 'signup' })).json();
    const staffCookie = cookieFrom(await send('pharmacy-verify', {
      challenge: began.challenge, code: await fixtureOtp(derivationKey, began.challenge), authorized: true,
    }));
    const selfRes = await (await send('pharmacy-self', null, staffCookie)).json();
    assert.ok(selfRes?.pharmacy?.id);

    // 1. Concurrent / mid-flight sends against the same destination invoke the upstream provider at most once.
    const liveEnv = {
      CONSULTATION_DB: runner.db,
      CONSULTATION_MODE: 'open',
      CONSULTATION_PHARMACY_MODE: 'live',
      CONSULTATION_DERIVATION_KEY: derivationKey,
      RESEND_API_KEY: 're_worker_race_12345',
      RESEND_FROM: 'Pharmasoins <noreply@pharmasoins.ca>',
    };
    let upstreamCount = 0;
    let enteredResolve;
    const enteredPromise = new Promise((resolve) => { enteredResolve = resolve; });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let failUpstream = false;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('api.resend.com')) {
        upstreamCount += 1;
        enteredResolve?.();
        enteredResolve = null;
        await gate;
        if (failUpstream) return new Response('down', { status: 502 });
        return new Response(JSON.stringify({ id: `worker-msg-${upstreamCount}` }), { status: 200 });
      }
      return origFetch(url, init);
    };

    const callDirectLink = (dest, ts) => pharmacyCaseAction(
      'pharmacy-send-direct-link',
      liveEnv,
      new Request(origin + prefix + 'pharmacy-send-direct-link', {
        method: 'POST',
        headers: { origin, cookie: staffCookie },
      }),
      { channel: 'email', destination: dest, origin },
      ts,
      ts + 86_400_000,
    );

    const nowTs = Date.now();
    const p1 = callDirectLink('race-worker@example.invalid', nowTs);
    await enteredPromise;
    const res2 = await callDirectLink('race-worker@example.invalid', nowTs + 100);
    assert.equal(res2.status, 429);
    assert.equal((await res2.json()).code, 'recipient-rate-limited');
    release();
    const res1 = await p1;
    assert.equal(res1.status, 200);
    assert.equal(upstreamCount, 1);

    // 2. Upstream failure refunds the reserved quota row so immediate retry succeeds.
    failUpstream = true;
    const failedRes = await callDirectLink('refund-worker@example.invalid', nowTs + 200);
    assert.equal(failedRes.status, 502);
    assert.equal((await failedRes.json()).code, 'email-failed');

    failUpstream = false;
    const retryRes = await callDirectLink('refund-worker@example.invalid', nowTs + 300);
    assert.equal(retryRes.status, 200);
  } finally {
    globalThis.fetch = origFetch;
    await runner.mf.dispose();
  }
});

test('sendDirectLinkSms auto-resolves and caches profile sender when TELNYX_FROM is unset and Number Pool is off', async () => {
  resetSmsSenderCacheForTests();
  try {
    const calls = [];
    let failStatus = 409;
    const fakeFetch = async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      calls.push({ url, method: init?.method || 'GET', body });
      if (url === 'https://api.telnyx.com/v2/messages' && !body?.from) {
        return new Response(JSON.stringify({ errors: [{ code: '40321', title: 'No usable numbers on messaging profile' }] }), { status: failStatus });
      }
      if (url.startsWith('https://api.telnyx.com/v2/messaging_profiles/prof-pool-off/phone_numbers')) {
        return new Response(JSON.stringify({
          data: [
            { phone_number: '+14389541868', features: { sms: { domestic_two_way: true } } },
          ],
        }), { status: 200 });
      }
      if (url === 'https://api.telnyx.com/v2/messages' && body?.from === '+14389541868') {
        return new Response(JSON.stringify({ data: { id: 'telnyx-resolved-1' } }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    };

    const env = {
      SELF_HOSTED_MODE: 'true',
      TELNYX_API_KEY: 'KEY018F_CACHE_TEST_123456',
      TELNYX_MESSAGING_PROFILE_ID: 'prof-pool-off',
    };
    const first = await sendDirectLinkSms(env, {
      to: '514-555-0199',
      url: 'https://pharmasoins.ca/p/ph-demo',
      pharmacyName: 'Pharmacie Cache Test',
      locale: 'fr',
    }, fakeFetch);
    assert.equal(first.ok, true);
    assert.equal(first.id, 'telnyx-resolved-1');
    assert.equal(calls.length, 3, 'initial 409 POST without from -> profile number lookup -> retry POST with resolved from');
    assert.equal(calls[2].body.from, '+14389541868');
    assert.equal(calls[2].body.messaging_profile_id, 'prof-pool-off');

    // Second send reuses the cached sender in a single POST without re-querying Telnyx.
    calls.length = 0;
    const second = await sendDirectLinkSms(env, {
      to: '514-555-0188',
      url: 'https://pharmasoins.ca/p/ph-demo',
      pharmacyName: 'Pharmacie Cache Test',
      locale: 'fr',
    }, fakeFetch);
    assert.equal(second.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.from, '+14389541868');

    // Also verify 400 and 422 trigger profile resolution after clearing cache.
    for (const st of [400, 422]) {
      resetSmsSenderCacheForTests();
      calls.length = 0;
      failStatus = st;
      const res = await sendDirectLinkSms(env, {
        to: '514-555-0177',
        url: 'https://pharmasoins.ca/p/ph-demo',
        pharmacyName: 'Pharmacie Cache Test',
        locale: 'fr',
      }, fakeFetch);
      assert.equal(res.ok, true, `status ${st} should auto-resolve sender`);
      assert.equal(calls.length, 3);
    }

    // JSON error returns sanitized alphanumeric detailCode without leaking provider details.
    const errRes = await onDirectLink({
      request: new Request('https://pharmasoins.ca/api/direct-link', {
        method: 'POST',
        headers: {
          origin: 'https://pharmasoins.ca',
          'content-type': 'application/json',
          'cf-connecting-ip': '198.51.100.91',
          'x-ps-direct-link-token': 'dl-secret-token-2026',
        },
        body: JSON.stringify({
          channel: 'sms',
          destination: '514-555-0177',
          url: 'https://pharmasoins.ca/p/fx-qc-founder',
          pharmacyName: 'Pharmacie Test',
        }),
      }),
      env: {
        ...env,
        DIRECT_LINK_AUTH_TOKEN: 'dl-secret-token-2026',
        RL: { limit: async () => ({ success: true }) },
      },
      fetchImpl: async () => new Response(JSON.stringify({ errors: [{ code: '40321', detail: 'Telnyx secret leak' }] }), { status: 422 }),
    });
    assert.equal(errRes.status, 502);
    const errBody = await errRes.json();
    assert.equal(errBody.ok, false);
    assert.equal(errBody.code, 'sms-failed');
    assert.equal(errBody.detailCode, '40321');
    assert.doesNotMatch(JSON.stringify(errBody), /telnyx|secret/i);
  } finally {
    resetSmsSenderCacheForTests();
  }
});
