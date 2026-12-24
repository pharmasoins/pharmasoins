import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { emailConfigured, emailFrom, receiptEmailFrom, sendOpaqueLinkEmail } from '../cloudflare/worker/consultation-email.mjs';
import { describeRateLimitBackend, resetPagesRateLimits } from '../cloudflare/worker/pages-guard.mjs';
import { onRequest as emailReceiptOnRequest } from '../functions/api/email-receipt.js';

function makeRateLimitDb() {
  const sqlite = new DatabaseSync(':memory:');
  const migration = fs.readFileSync(new URL('../cloudflare/remote-vault-migrations/0002_rate_limits.sql', import.meta.url), 'utf8');
  sqlite.exec(migration);
  return {
    sqlite,
    db: {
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
    },
  };
}

const RELAY_CASE = '#case=' + 'c'.repeat(64);
const liveRequest = (body, headers = {}) => new Request('https://pharmasoins.ca/api/email-receipt', {
  method: 'POST',
  headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ email: 'patient@example.invalid', url: `https://pharmasoins.ca/remise${RELAY_CASE}`, locale: 'fr', ...body }),
});

test('emailConfigured and emailFrom detect credentials cleanly', () => {
  assert.equal(emailConfigured({}), false);
  assert.equal(emailConfigured({ RESEND_API_KEY: 'short' }), false);
  assert.equal(emailConfigured({ RESEND_API_KEY: 're_test_key_123456' }), true);

  assert.equal(emailFrom({}), 'Pharmasoins <noreply@pharmasoins.ca>');
  assert.equal(emailFrom({ RESEND_FROM: 'Équipe <clinique@pharmasoins.ca>' }), 'Équipe <clinique@pharmasoins.ca>');
  assert.equal(receiptEmailFrom({}), 'Pharmasoins <suivi@pharmasoins.ca>');
  assert.equal(receiptEmailFrom({ RESEND_RECEIPT_FROM: 'Suivi <custom@pharmasoins.ca>' }), 'Suivi <custom@pharmasoins.ca>');
});

test('sendOpaqueLinkEmail simulates only in isolated-fixtures mode without key, fails closed otherwise', async () => {
  const unavailable = await sendOpaqueLinkEmail({}, {
    to: 'patient@example.invalid',
    url: 'https://pharmasoins.ca/remise#case=' + 'a'.repeat(64),
    caseCode: 'PS-1111-2222',
  });
  assert.deepEqual(unavailable, { ok: false, code: 'email-unavailable' });

  const simulated = await sendOpaqueLinkEmail({ CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' }, {
    to: 'patient@example.invalid',
    kind: 'receipt',
    url: 'https://pharmasoins.ca/remise#case=' + 'a'.repeat(64),
    caseCode: 'PS-1111-2222',
    pharmacyName: 'Pharmacie du Nord',
    locale: 'fr',
  });
  assert.equal(simulated.ok, true);
  assert.equal(simulated.simulated, true);
  assert.equal(simulated.caseCode, 'PS-1111-2222');
  assert.match(simulated.subject, /PS-1111-2222/);
});

test('sendOpaqueLinkEmail validates address, URL and caseCode', async () => {
  const env = { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' };
  assert.deepEqual(await sendOpaqueLinkEmail(env, { to: 'not-an-email', url: 'https://pharmasoins.ca/r', caseCode: 'PS-1' }), { ok: false, code: 'email-invalid' });
  assert.deepEqual(await sendOpaqueLinkEmail(env, { to: 'p@example.invalid', url: 'javascript:alert(1)', caseCode: 'PS-1' }), { ok: false, code: 'email-invalid' });
  assert.deepEqual(await sendOpaqueLinkEmail(env, { to: 'p@example.invalid', url: 'https://pharmasoins.ca/r', caseCode: '' }), { ok: false, code: 'email-invalid' });
});

test('sendOpaqueLinkEmail posts strictly zero-PHI HTML & text payloads to Resend API', async () => {
  const calls = [];
  const fetchMock = async (endpoint, init) => {
    calls.push({ endpoint, init });
    return new Response(JSON.stringify({ id: 're_msg_001' }), { status: 200 });
  };
  const env = { RESEND_API_KEY: 're_secret_test_key', RESEND_FROM: 'Pharmasoins <noreply@pharmasoins.ca>' };
  const result = await sendOpaqueLinkEmail(env, {
    to: 'patient@example.invalid',
    kind: 'summary',
    url: 'https://pharmasoins.ca/remise#case=' + 'b'.repeat(64),
    caseCode: 'PS-AAAA-BBBB',
    pharmacyName: 'Pharmacie du Centre & Co',
    locale: 'en',
    // Planted PHI props that must NEVER be read or forwarded by sendOpaqueLinkEmail:
    firstName: 'Jean-Secret',
    ramq: 'SECR80010100',
    reason: 'Douleur thoracique secrète',
    allergies: 'Pénicilline',
  }, fetchMock);

  assert.deepEqual(result, { ok: true, simulated: false, id: 're_msg_001' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, 'https://api.resend.com/emails');
  assert.equal(calls[0].init.headers.authorization, 'Bearer re_secret_test_key');

  const rawBody = calls[0].init.body;
  const payload = JSON.parse(rawBody);
  assert.equal(payload.from, 'Pharmasoins <noreply@pharmasoins.ca>');
  assert.deepEqual(payload.to, ['patient@example.invalid']);
  assert.match(payload.subject, /PS-AAAA-BBBB/);
  assert.match(payload.text, /911/);
  assert.match(payload.text, /811/);
  assert.match(payload.html, /Pharmacie du Centre &amp; Co/);
  assert.match(payload.html, /pharmasoins\.ca\/remise/);
  assert.match(payload.html, /Encrypted · No clinical data here/);
  assert.match(payload.html, /Open my summary/);
  assert.match(payload.html, /href="https:\/\/pharmasoins\.ca\/remise#case=/);
  for (const phi of ['Jean-Secret', 'SECR80010100', 'Douleur thoracique', 'Pénicilline']) {
    assert.equal(rawBody.includes(phi), false, `Email body must never include ${phi}`);
  }

  // Upstream Resend failure returns { ok: false, code: 'email-failed' } without throwing.
  const failing = await sendOpaqueLinkEmail(env, {
    to: 'patient@example.invalid',
    url: 'https://pharmasoins.ca/remise#case=' + 'b'.repeat(64),
    caseCode: 'PS-AAAA-BBBB',
  }, async () => new Response('upstream error', { status: 500 }));
  assert.deepEqual(failing, { ok: false, code: 'email-failed' });
});

test('sendOpaqueLinkEmail defaults to suivi@pharmasoins.ca and /api/email-receipt enforces strict zero-PHI validation', async () => {
  resetPagesRateLimits();
  const defaultCalls = [];
  const res = await sendOpaqueLinkEmail({ RESEND_API_KEY: 're_secret_test_key' }, {
    to: 'patient@example.invalid',
    url: 'https://pharmasoins.ca/remise#case=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
    caseCode: 'QR',
    locale: 'fr',
  }, async (endpoint, init) => {
    defaultCalls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: 're_msg_default' }), { status: 200 });
  });
  assert.equal(res.ok, true);
  assert.equal(defaultCalls[0].from, 'Pharmasoins <suivi@pharmasoins.ca>');

  const methodDenied = await emailReceiptOnRequest({
    request: new Request('https://pharmasoins.ca/api/email-receipt', { method: 'GET' }),
    env: {},
  });
  assert.equal(methodDenied.status, 405);

  const originDenied = await emailReceiptOnRequest({
    request: new Request('https://pharmasoins.ca/api/email-receipt', {
      method: 'POST',
      headers: { origin: 'https://evil.invalid', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'patient@example.invalid', url: 'https://pharmasoins.ca/remise#case=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' }),
    }),
    env: {},
  });
  assert.equal(originDenied.status, 403);

  const badUrl = await emailReceiptOnRequest({
    request: new Request('https://pharmasoins.ca/api/email-receipt', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'patient@example.invalid', url: 'https://evil.invalid/remise#q=ABCDEFGHIJKL' }),
    }),
    env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
  });
  assert.equal(badUrl.status, 400);
  assert.equal((await badUrl.json()).code, 'url-invalid');

  const extraField = await emailReceiptOnRequest({
    request: new Request('https://pharmasoins.ca/api/email-receipt', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'patient@example.invalid', url: 'https://pharmasoins.ca/remise#case=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', ramq: 'ABCD95031500' }),
    }),
    env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
  });
  assert.equal(extraField.status, 400);

  const simulatedOk = await emailReceiptOnRequest({
    request: new Request('https://pharmasoins.ca/api/email-receipt', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'patient@example.invalid', url: 'https://pharmasoins.ca/remise#case=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', locale: 'fr', caseCode: 'QR' }),
    }),
    env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
  });
  assert.equal(simulatedOk.status, 200);
  assert.deepEqual(await simulatedOk.json(), { ok: true, sent: true, simulated: true, caseCode: 'QR' });
});

test('/api/email-receipt accepts only opaque relayed hashes and rejects legacy offline QR hashes', async () => {
  resetPagesRateLimits();
  let hashIdx = 0;
  for (const hash of [
    `#case=${'c'.repeat(64)}`,
    `#r=${'a'.repeat(64)}`,
  ]) {
    hashIdx += 1;
    const response = await emailReceiptOnRequest({
      request: new Request('https://pharmasoins.ca/api/email-receipt', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
        body: JSON.stringify({
          email: `patient-hash-${hashIdx}@example.invalid`,
          url: `https://pharmasoins.ca/remise${hash}`,
          locale: 'fr',
          caseCode: 'QR',
        }),
      }),
      env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
    });
    assert.equal(response.status, 200, `expected 200 for ${hash}`);
    assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000', hash);
    assert.deepEqual(await response.json(), { ok: true, sent: true, simulated: true, caseCode: 'QR' });
  }

  // Offline QR payloads and short PIN codes must never be emailed: only opaque relayed refs are allowed.
  for (const hash of [
    '#q=PSQ1:eyJ2IjoxLCJwaW4iOiIxMjM0NTYifQ',
    '#q=ABCDEFGHIJKL',
    '#v=PSV1:eyJ2IjoxLCJwYXlsb2FkIjoiYWJjZGVmIn0',
    '#q=PSQ1:bad:colon',
  ]) {
    const rejected = await emailReceiptOnRequest({
      request: new Request('https://pharmasoins.ca/api/email-receipt', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
        body: JSON.stringify({
          email: `patient-rejected-${hash.replace(/[^a-z0-9]/gi, '').slice(0, 12)}@example.invalid`,
          url: `https://pharmasoins.ca/remise${hash}`,
          locale: 'fr',
        }),
      }),
      env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
    });
    assert.equal(rejected.status, 400, `legacy hash must be rejected: ${hash}`);
    assert.equal(rejected.headers.get('strict-transport-security'), 'max-age=31536000');
    assert.equal((await rejected.json()).code, 'url-invalid', hash);
  }
});

test('sendOpaqueLinkEmail and /api/email-receipt localize the zero-PHI preview email across all 8 locales', async () => {
  resetPagesRateLimits();
  const expectedByLocale = {
    fr: { subject: /Votre lien sécurisé Pharmasoins/, cta: /Ouvrir mon formulaire/, lock: /Aucun renseignement clinique/ },
    en: { subject: /Your secure Pharmasoins link/, cta: /Open my form/, lock: /No clinical data/ },
    vi: { subject: /Liên kết bảo mật Pharmasoins/, cta: /Mở biểu mẫu của tôi/, lock: /Không chứa dữ liệu y tế/ },
    es: { subject: /Su enlace seguro de Pharmasoins/, cta: /Abrir mi formulario/, lock: /Sin datos clínicos/ },
    el: { subject: /Ο ασφαλής σύνδεσμός σας Pharmasoins/, cta: /Άνοιγμα της φόρμας μου/, lock: /Χωρίς κλινικά δεδομένα/ },
    it: { subject: /Il suo link sicuro Pharmasoins/, cta: /Apri il mio modulo/, lock: /Nessun dato clinico/ },
    'zh-Hans': { subject: /您的 Pharmasoins 安全链接/, cta: /打开我的表单/, lock: /不含临床隐私信息/ },
    'zh-Hant': { subject: /您的 Pharmasoins 安全連結/, cta: /開啟我的表單/, lock: /不含臨床隱私資料/ },
  };
  for (const [locale, expected] of Object.entries(expectedByLocale)) {
    let posted = null;
    const res = await sendOpaqueLinkEmail({ RESEND_API_KEY: 're_secret_test_key' }, {
      to: 'patient@example.invalid',
      kind: 'receipt',
      url: 'https://pharmasoins.ca/remise#case=' + 'c'.repeat(64),
      caseCode: 'PS-1234-5678',
      locale,
    }, async (_url, init) => {
      posted = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: `re_${locale}` }), { status: 200 });
    });
    assert.equal(res.ok, true, locale);
    assert.match(posted.subject, expected.subject, locale);
    assert.match(posted.html, expected.cta, locale);
    assert.match(posted.html, expected.lock, locale);
    assert.match(posted.html, /pharmasoins\.ca\/remise/, locale);
    assert.match(posted.html, /PS-1234-5678/, locale);
    assert.match(posted.html, /911/, locale);
    assert.match(posted.html, /811/, locale);

    const apiResp = await emailReceiptOnRequest({
      request: new Request('https://pharmasoins.ca/api/email-receipt', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
        body: JSON.stringify({
          email: `patient-${locale.toLowerCase()}@example.invalid`,
          url: 'https://pharmasoins.ca/remise#case=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
          locale,
          caseCode: 'QR',
        }),
      }),
      env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
    });
    assert.equal(apiResp.status, 200, locale);
    assert.equal((await apiResp.json()).ok, true, locale);
  }
});

test('Security Wave 1 (H1): /api/email-receipt requires Origin, Turnstile when configured, and per-recipient cooldown', async () => {
  resetPagesRateLimits();
  try {
    const noOrigin = await emailReceiptOnRequest({
      request: new Request('https://pharmasoins.ca/api/email-receipt', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'h1-test@example.invalid',
          url: 'https://pharmasoins.ca/remise#case=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        }),
      }),
      env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
    });
    assert.equal(noOrigin.status, 403);
    assert.equal((await noOrigin.json()).code, 'origin-refused');

    const turnstileDenied = await emailReceiptOnRequest({
      request: new Request('https://pharmasoins.ca/api/email-receipt', {
        method: 'POST',
        headers: {
          origin: 'https://pharmasoins.ca',
          'cf-connecting-ip': '198.51.100.31',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          email: 'h1-turnstile@example.invalid',
          url: 'https://pharmasoins.ca/remise#case=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        }),
      }),
      env: {
        SELF_HOSTED_MODE: 'true',
        RESEND_API_KEY: 're_test_key_123456',
        RESEND_RECEIPT_FROM: 'Suivi <suivi@pharmasoins.ca>',
        TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      },
    });
    assert.equal(turnstileDenied.status, 403);
    assert.equal((await turnstileDenied.json()).code, 'auth-required');

    const first = await emailReceiptOnRequest({
      request: new Request('https://pharmasoins.ca/api/email-receipt', {
        method: 'POST',
        headers: {
          origin: 'https://pharmasoins.ca',
          'cf-connecting-ip': '198.51.100.32',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          email: 'h1-cooldown@example.invalid',
          url: 'https://pharmasoins.ca/remise#case=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        }),
      }),
      env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
    });
    assert.equal(first.status, 200);

    const rapidRepeat = await emailReceiptOnRequest({
      request: new Request('https://pharmasoins.ca/api/email-receipt', {
        method: 'POST',
        headers: {
          origin: 'https://pharmasoins.ca',
          'cf-connecting-ip': '198.51.100.33',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          email: 'H1-Cooldown@Example.Invalid',
          url: 'https://pharmasoins.ca/remise#case=cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        }),
      }),
      env: { CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
    });
    assert.equal(rapidRepeat.status, 429);
    assert.equal((await rapidRepeat.json()).code, 'recipient-rate-limited');
    assert.ok(Number(rapidRepeat.headers.get('retry-after')) >= 1);
  } finally {
    resetPagesRateLimits();
  }
});

test('live /api/email-receipt fails closed without auth, succeeds with auth token or Turnstile, and requires a durable rate-limit backend', async () => {
  resetPagesRateLimits();
  const sent = [];
  const liveFetch = async (url, init) => {
    if (String(url).includes('siteverify')) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: `re-live-${sent.length}` }), { status: 200 });
  };

  assert.equal(describeRateLimitBackend({}), 'memory');

  // No Turnstile secret and no receipt token on a public origin: fail closed before rate limiting.
  const noAuth = await emailReceiptOnRequest({
    request: liveRequest({ email: 'live-noauth@example.invalid' }, { 'cf-connecting-ip': '198.51.100.41' }),
    env: { SELF_HOSTED_MODE: 'true', RESEND_API_KEY: 're_test_key_123456' },
    fetchImpl: liveFetch,
  });
  assert.equal(noAuth.status, 403);
  assert.equal((await noAuth.json()).code, 'auth-required');
  assert.equal(sent.length, 0);

  const { db } = makeRateLimitDb();
  const tokenEnv = {
    SELF_HOSTED_MODE: 'true',
    RESEND_API_KEY: 're_test_key_123456',
    RESEND_RECEIPT_FROM: 'Suivi <suivi@pharmasoins.ca>',
    EMAIL_RECEIPT_AUTH_TOKEN: 'receipt-secret-token-2026',
    RATE_LIMIT_DB: db,
  };
  assert.equal(describeRateLimitBackend(tokenEnv), 'd1');

  for (const headers of [
    { 'x-ps-email-receipt-token': 'receipt-secret-token-2026' },
    { authorization: 'Bearer receipt-secret-token-2026' },
  ]) {
    const ok = await emailReceiptOnRequest({
      request: liveRequest({
        email: `live-token-${headers.authorization ? 'bearer' : 'header'}@example.invalid`,
      }, { 'cf-connecting-ip': `198.51.100.${headers.authorization ? 43 : 42}`, ...headers }),
      env: tokenEnv,
      fetchImpl: liveFetch,
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true, sent: true, simulated: false, caseCode: 'QR' });
  }
  assert.equal(sent.length, 2, 'each authenticated receipt triggers exactly one Resend send');

  const turnstileEnv = {
    SELF_HOSTED_MODE: 'true',
    RESEND_API_KEY: 're_test_key_123456',
    RESEND_RECEIPT_FROM: 'Suivi <suivi@pharmasoins.ca>',
    TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
    RATE_LIMIT_DB: db,
  };
  const turnstileOk = await emailReceiptOnRequest({
    request: liveRequest({
      email: 'live-turnstile@example.invalid',
      turnstileToken: 'valid-turnstile-token',
    }, { 'cf-connecting-ip': '198.51.100.44' }),
    env: turnstileEnv,
    fetchImpl: liveFetch,
  });
  assert.equal(turnstileOk.status, 200);
  assert.equal((await turnstileOk.json()).ok, true);
  assert.equal(sent.length, 3);

  // Authenticated live call without D1 or env.RL must refuse to burn non-durable memory buckets.
  const memoryEnv = {
    SELF_HOSTED_MODE: 'true',
    RESEND_API_KEY: 're_test_key_123456',
    EMAIL_RECEIPT_AUTH_TOKEN: 'receipt-secret-token-2026',
  };
  assert.equal(describeRateLimitBackend(memoryEnv), 'memory');
  const noBackend = await emailReceiptOnRequest({
    request: liveRequest({ email: 'live-nobackend@example.invalid' }, {
      'cf-connecting-ip': '198.51.100.45',
      'x-ps-email-receipt-token': 'receipt-secret-token-2026',
    }),
    env: memoryEnv,
    fetchImpl: liveFetch,
  });
  assert.equal(noBackend.status, 503);
  assert.equal((await noBackend.json()).code, 'rate-limit-backend-required');
  assert.equal(sent.length, 3, 'no email is sent without a durable rate-limit backend');
});
