import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ALLOWED_FEEDBACK_KEYS,
  FEEDBACK_AREAS,
  FEEDBACK_CATEGORIES,
  FEEDBACK_ROLES,
  composeFeedbackEmail,
  detectFeedbackPii,
  extractFeedbackKeywords,
  summarizeUserAgent,
  validateFeedbackInput,
} from '../clinical/shared/feedback-schema.mjs';
import { onRequest, resolveFeedbackTo } from '../functions/api/feedback.js';
import { resetPagesRateLimits } from '../cloudflare/worker/pages-guard.mjs';

const privacyPipelineUrl = pathToFileURL(
  path.resolve(import.meta.dirname, '../clinical/shared/privacy-pipeline.mjs'),
).href;
const commentairesSource = (await fs.readFile(new URL('../site/commentaires.js', import.meta.url), 'utf8'))
  .replace('/relay/v1/privacy-pipeline.js', privacyPipelineUrl);
const { FEEDBACK_COPY, detectClientPii, resolveInitialContext } = await import(
  `data:text/javascript;base64,${Buffer.from(commentairesSource, 'utf8').toString('base64')}`,
);

function createMockRateLimitDb() {
  const rows = new Map();
  return {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async first() {
              if (sql.includes('INSERT INTO api_rate_limits')) {
                const [bucketKey, now, expiresAt] = params;
                const existing = rows.get(bucketKey);
                if (!existing || existing.expires_at <= now) {
                  const next = { bucket_key: bucketKey, window_start: now, count: 1, expires_at: expiresAt };
                  rows.set(bucketKey, next);
                  return { count: next.count, expires_at: next.expires_at };
                }
                existing.count += 1;
                return { count: existing.count, expires_at: existing.expires_at };
              }
              return null;
            },
            async run() {
              if (sql.includes('UPDATE api_rate_limits SET count = MAX(0, count - 1)')) {
                const [bucketKey, now] = params;
                const existing = rows.get(bucketKey);
                if (existing && existing.expires_at > now) {
                  existing.count = Math.max(0, existing.count - 1);
                }
              }
              return { success: true };
            },
          };
        },
      };
    },
  };
}

function feedbackPostRequest(body, { origin = 'https://pharmasoins.ca', ip = '198.51.100.42', ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/130.0.0.0' } = {}) {
  return new Request('https://pharmasoins.ca/api/feedback', {
    method: 'POST',
    headers: {
      origin,
      'cf-connecting-ip': ip,
      'user-agent': ua,
      'content-type': 'application/json',
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('feedback-schema validates roles/categories/areas, extracts keywords, blocks PII, and formats agent-ready JSON', () => {
  assert.deepEqual(FEEDBACK_ROLES, ['patient', 'pharmacist', 'other']);
  assert.ok(FEEDBACK_CATEGORIES.includes('clinical-workflow'));
  assert.ok(FEEDBACK_AREAS.includes('tableau'));
  assert.ok(ALLOWED_FEEDBACK_KEYS.includes('companyUrl'));

  const valid = validateFeedbackInput({
    role: 'pharmacist',
    category: 'enhancement',
    area: 'tableau',
    locale: 'fr',
    sourcePath: '/tableau?tab=horaire#abc',
    title: 'Ajouter raccourci impression QR et suivi Loi 67',
    message: 'Dans le tableau de bord, un raccourci pour réimprimer l’affiche QR sur mobile serait très utile.',
    replyEmail: 'pharmacien@example.ca',
    privacyConfirmed: true,
    companyUrl: '',
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.honeypot, false);
  assert.equal(valid.value.sourcePath, '/tableau');

  const kw = extractFeedbackKeywords(valid.value);
  assert.ok(kw.includes('qr'));
  assert.ok(kw.includes('impression-pdf'));
  assert.ok(kw.includes('loi-67'));
  assert.ok(kw.includes('mobile'));

  assert.equal(summarizeUserAgent('Mozilla/5.0 (Windows NT 10.0) Edg/130.0'), 'Edge / Windows');
  assert.equal(summarizeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1'), 'Safari / iOS');

  const composed = composeFeedbackEmail({
    ...valid.value,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0) Edg/130.0',
    now: new Date('2026-12-12T15:00:00.000Z'),
  });
  assert.match(composed.feedbackId, /^fb-20261212-[0-9a-f]{8}$/);
  assert.equal(
    composed.subject,
    '[PHARMASOINS-FEEDBACK] [role:pharmacist] [cat:enhancement] [area:tableau] [lang:fr] Ajouter raccourci impression QR et suivi Loi 67',
  );
  assert.equal(composed.headers['X-Pharmasoins-Schema'], 'pharmasoins.feedback.v1');
  assert.equal(composed.headers['X-Pharmasoins-Role'], 'pharmacist');
  assert.equal(composed.headers['X-Pharmasoins-Category'], 'enhancement');
  assert.equal(composed.headers['X-Pharmasoins-Area'], 'tableau');
  assert.equal(composed.headers['X-Pharmasoins-Locale'], 'fr');

  const jsonMatch = composed.text.match(/--- BEGIN PHARMASOINS_FEEDBACK_JSON ---\n([\s\S]*?)\n--- END PHARMASOINS_FEEDBACK_JSON ---/);
  assert.ok(jsonMatch, 'text email must contain delimited JSON block');
  const parsedPayload = JSON.parse(jsonMatch[1]);
  assert.equal(parsedPayload.schema, 'pharmasoins.feedback.v1');
  assert.equal(parsedPayload.feedbackId, composed.feedbackId);
  assert.equal(parsedPayload.replyEmail, 'pharmacien@example.ca');
  assert.equal(parsedPayload.privacyConfirmed, true);
  assert.equal(parsedPayload.piiBlocked, false);
  assert.equal(parsedPayload.userAgentSummary, 'Edge / Windows');
  assert.ok(parsedPayload.tags.includes('role:pharmacist'));
  assert.ok(parsedPayload.tags.includes('triage:new'));

  // Release dates must be permitted while direct identifiers are blocked.
  assert.equal(detectFeedbackPii('Version du 2026-12-12 fonctionne très bien sur le formulaire.').hasPii, false);
  for (const [sample, expectedType] of [
    ['Mon RAMQ est TREM 8001 0101 merci', 'ramq'],
    ['Appelez-moi au 514-555-0199 SVP', 'phone'],
    ['Mon courriel est patient@example.com dans le texte', 'email'],
    ['Code postal H2X 1Y4 Montréal', 'postal'],
    ['J habite au 123 rue Sainte-Catherine', 'address'],
  ]) {
    const res = detectFeedbackPii(sample);
    assert.equal(res.hasPii, true, `expected PII detection for ${expectedType}`);
    assert.ok(res.types.includes(expectedType), `expected ${expectedType} in ${JSON.stringify(res.types)}`);
  }
});

test('POST /api/feedback dispatches to pharmasoinsqc@gmail.com via Resend, enforces PII, origin, honeypot, and rate limits', async () => {
  resetPagesRateLimits();
  try {
    assert.equal(resolveFeedbackTo({}), 'pharmasoinsqc@gmail.com');
    assert.equal(resolveFeedbackTo({ FEEDBACK_TO_EMAIL: 'override@example.ca' }), 'override@example.ca');

    // GET & OPTIONS & unsupported method
    const getRes = await onRequest({
      request: new Request('https://pharmasoins.ca/api/feedback', { method: 'GET' }),
      env: { RESEND_API_KEY: 're_test_mock_key_123' },
    });
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.deepEqual(getBody, { ok: true, available: true });
    assert.doesNotMatch(JSON.stringify(getBody), /gmail\.com/);

    const optRes = await onRequest({
      request: new Request('https://pharmasoins.ca/api/feedback', { method: 'OPTIONS' }),
      env: {},
    });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('allow'), 'GET, POST, OPTIONS');

    const putRes = await onRequest({
      request: new Request('https://pharmasoins.ca/api/feedback', { method: 'PUT' }),
      env: {},
    });
    assert.equal(putRes.status, 405);

    // Cross-origin refused
    const badOrigin = await onRequest({
      request: feedbackPostRequest({
        role: 'patient',
        category: 'bug',
        area: 'formulaire',
        locale: 'fr',
        title: 'Bug affichage',
        message: 'Bouton caché sur écran étroit en français.',
        privacyConfirmed: true,
      }, { origin: 'https://evil.example' }),
      env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: createMockRateLimitDb() },
    });
    assert.equal(badOrigin.status, 403);

    // Oversized body refused
    const oversized = await onRequest({
      request: feedbackPostRequest({
        role: 'patient',
        category: 'bug',
        area: 'formulaire',
        locale: 'fr',
        title: 'Test',
        message: 'x'.repeat(9000),
        privacyConfirmed: true,
      }),
      env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: createMockRateLimitDb() },
    });
    assert.equal(oversized.status, 413);

    // Unknown keys and unchecked privacy rejected
    const unknownKey = await onRequest({
      request: feedbackPostRequest({
        role: 'patient',
        category: 'bug',
        area: 'formulaire',
        locale: 'fr',
        title: 'Test',
        message: 'Message valide de dix caractères.',
        privacyConfirmed: true,
        unexpected: 'bad',
      }),
      env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: createMockRateLimitDb() },
    });
    assert.equal(unknownKey.status, 400);

    const noPrivacy = await onRequest({
      request: feedbackPostRequest({
        role: 'patient',
        category: 'bug',
        area: 'formulaire',
        locale: 'fr',
        title: 'Test',
        message: 'Message valide de dix caractères.',
        privacyConfirmed: false,
      }),
      env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: createMockRateLimitDb() },
    });
    assert.equal(noPrivacy.status, 400);
    assert.equal((await noPrivacy.json()).code, 'privacy-confirmation-required');

    // PII rejected 422 before calling Resend
    let fetchCount = 0;
    const countingFetch = async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ id: 'email_1' }), { status: 200 });
    };
    const piiRes = await onRequest({
      request: feedbackPostRequest({
        role: 'patient',
        category: 'question',
        area: 'formulaire',
        locale: 'fr',
        title: 'Question sur mon dossier',
        message: 'Mon numéro RAMQ est TREM 8001 0101 et mon téléphone est 514-555-0199.',
        privacyConfirmed: true,
      }),
      env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: createMockRateLimitDb() },
      fetchImpl: countingFetch,
    });
    assert.equal(piiRes.status, 422);
    const piiJson = await piiRes.json();
    assert.equal(piiJson.code, 'pii-detected');
    assert.ok(piiJson.piiTypes.includes('ramq'));
    assert.ok(piiJson.piiTypes.includes('phone'));
    assert.equal(fetchCount, 0);

    // Honeypot returns 200 without invoking Resend
    const honeyRes = await onRequest({
      request: feedbackPostRequest({
        role: 'other',
        category: 'other',
        area: 'autre',
        locale: 'en',
        title: 'Spam',
        message: 'Spam message longer than 10 chars',
        privacyConfirmed: true,
        companyUrl: 'https://spam.example',
      }),
      env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: createMockRateLimitDb() },
      fetchImpl: countingFetch,
    });
    assert.equal(honeyRes.status, 200);
    assert.equal(fetchCount, 0);

    // Fail-closed in production when Resend is unconfigured or durable D1 is absent
    const missingKey = await onRequest({
      request: feedbackPostRequest({
        role: 'patient',
        category: 'enhancement',
        area: 'formulaire',
        locale: 'fr',
        title: 'Texte plus grand',
        message: 'Avoir un bouton pour agrandir les questions.',
        privacyConfirmed: true,
      }),
      env: { RATE_LIMIT_DB: createMockRateLimitDb() },
    });
    assert.equal(missingKey.status, 503);
    assert.equal((await missingKey.json()).code, 'feedback-unavailable');

    const missingD1 = await onRequest({
      request: feedbackPostRequest({
        role: 'patient',
        category: 'enhancement',
        area: 'formulaire',
        locale: 'fr',
        title: 'Texte plus grand',
        message: 'Avoir un bouton pour agrandir les questions.',
        privacyConfirmed: true,
      }),
      env: { RESEND_API_KEY: 're_test_mock_key_123' },
    });
    assert.equal(missingD1.status, 503);
    assert.equal((await missingD1.json()).code, 'rate-limit-backend-required');

    // Valid send without replyEmail -> omits reply_to, targets pharmasoinsqc@gmail.com
    const db = createMockRateLimitDb();
    let sentCall = null;
    const okFetch = async (url, init) => {
      sentCall = { url, init, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ id: 're_msg_123' }), { status: 200 });
    };

    const patientRes = await onRequest({
      request: feedbackPostRequest({
        role: 'patient',
        category: 'ux-copy',
        area: 'formulaire',
        locale: 'en',
        sourcePath: '/formulaire',
        title: 'Clearer QR instructions on mobile',
        message: 'On mobile screens, adding a quick tip above the QR code helps first-time patients.',
        replyEmail: '',
        privacyConfirmed: true,
        companyUrl: '',
      }, { ip: '198.51.100.77' }),
      env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: db },
      fetchImpl: okFetch,
    });
    assert.equal(patientRes.status, 200);
    const patientData = await patientRes.json();
    assert.equal(patientData.ok, true);
    assert.equal(patientData.simulated, false);
    assert.match(patientData.feedbackId, /^fb-/);
    assert.equal(sentCall.url, 'https://api.resend.com/emails');
    assert.deepEqual(sentCall.body.to, ['pharmasoinsqc@gmail.com']);
    assert.equal(Object.hasOwn(sentCall.body, 'reply_to'), false);
    assert.equal(sentCall.body.headers['X-Pharmasoins-Role'], 'patient');
    assert.ok(sentCall.body.tags.some((t) => t.name === 'role' && t.value === 'patient'));

    // Upstream Resend 500 -> rolls back rate limit and returns 502
    const errRes = await onRequest({
      request: feedbackPostRequest({
        role: 'pharmacist',
        category: 'bug',
        area: 'tableau',
        locale: 'fr',
        title: 'Erreur test rollback',
        message: 'Test de retour arrière si Resend échoue temporairement.',
        replyEmail: 'pharmacie@example.ca',
        privacyConfirmed: true,
      }, { ip: '198.51.100.77' }),
      env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: db },
      fetchImpl: async () => new Response('upstream error', { status: 500 }),
    });
    assert.equal(errRes.status, 502);
    assert.equal((await errRes.json()).code, 'feedback-send-failed');

    // 4 more valid requests succeed (since the 500 rolled back, total allowed = 5 per 15 min)
    for (let i = 0; i < 4; i += 1) {
      const r = await onRequest({
        request: feedbackPostRequest({
          role: 'pharmacist',
          category: 'enhancement',
          area: 'vaccination',
          locale: 'fr',
          title: `Suggestion numéro ${i + 1}`,
          message: 'Amélioration suggérée pour la file de vaccination en pharmacie.',
          replyEmail: 'pharmacie@example.ca',
          privacyConfirmed: true,
        }, { ip: '198.51.100.77' }),
        env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: db },
        fetchImpl: okFetch,
      });
      assert.equal(r.status, 200);
      assert.equal(sentCall.body.reply_to, 'pharmacie@example.ca');
    }

    // 6th active submission from same IP hits durable 429 rate limit
    const rateLimited = await onRequest({
      request: feedbackPostRequest({
        role: 'pharmacist',
        category: 'enhancement',
        area: 'vaccination',
        locale: 'fr',
        title: 'Sixième envoi',
        message: 'Devrait être bloqué par la limite de 5 envois par 15 minutes.',
        privacyConfirmed: true,
      }, { ip: '198.51.100.77' }),
      env: { RESEND_API_KEY: 're_test_mock_key_123', RATE_LIMIT_DB: db },
      fetchImpl: okFetch,
    });
    assert.equal(rateLimited.status, 429);
    assert.equal((await rateLimited.json()).code, 'rate-limited');
    assert.ok(Number(rateLimited.headers.get('retry-after')) >= 1);
  } finally {
    resetPagesRateLimits();
  }
});

test('site/commentaires.html and site/commentaires.js keep strict CSP, email_off, zero Gmail exposure, 911/811, and FR/EN parity', async () => {
  const [html, js] = await Promise.all([
    fs.readFile(new URL('../site/commentaires.html', import.meta.url), 'utf8'),
    fs.readFile(new URL('../site/commentaires.js', import.meta.url), 'utf8'),
  ]);

  assert.match(html, /<html lang="fr-CA">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/pharmasoins\.ca\/commentaires">/);
  assert.doesNotMatch(html, /<script(?![^>]*(?:\bsrc=|type="application\/ld\+json"))/i);
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(html, /gmail\.com/i);
  assert.doesNotMatch(js, /gmail\.com/i);
  assert.doesNotMatch(js, /\.innerHTML\b/);

  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'IDs must be unique on commentaires.html');

  assert.match(html, /href="tel:911"/);
  assert.match(html, /href="tel:811"/);
  assert.equal((html.match(/<!--email_off-->/g) ?? []).length, (html.match(/<!--\/email_off-->/g) ?? []).length);
  const unprotected = html.replace(/<!--email_off-->[\s\S]*?<!--\/email_off-->/g, '');
  assert.doesNotMatch(unprotected, /@pharmasoins\.ca/);

  const keys = new Set([
    ...[...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]),
    ...[...html.matchAll(/data-i18n-aria-label="([^"]+)"/g)].map((m) => m[1]),
  ]);
  for (const locale of ['fr', 'en']) {
    for (const key of keys) {
      assert.equal(typeof FEEDBACK_COPY[locale][key], 'string', `missing ${locale}.${key}`);
      assert.ok(FEEDBACK_COPY[locale][key].trim().length > 0, `empty ${locale}.${key}`);
    }
  }

  assert.deepEqual(resolveInitialContext('?role=pharmacist&from=tableau'), {
    role: 'pharmacist',
    area: 'tableau',
    sourcePath: '/tableau',
  });
  assert.deepEqual(detectClientPii('Test RAMQ TREM 8001 0101'), ['ramq']);
  assert.deepEqual(detectClientPii('Release 2026-12-12 works great'), []);
});
