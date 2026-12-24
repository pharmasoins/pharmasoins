// Comprehensive unit & invariant tests for the Two-Mode Zero-Intermediary Architecture:
// - Mode 1 Public Mode synchronous PII/PHI guard & auto-redaction
// - Mode 2 Direct BYOK CQL & Telnyx clients (encryption, salt, pinned models, provenance headers, 503, zero-PHI SMS)
// - Server-side cql-provider.mjs pinned models, network-error regression fix, provenance check, prompt_cache_key
// - Server-side SELF_HOSTED_MODE gate on /api/direct-link (SMS) & /api/telnyx/fax-webhook
// - PharmacyVault encrypted BYOK persistence, zero-leak to public-inbox, and clearByokKeys()
// - Static zero-leak invariant: tableau.js never attaches cqlApiKey or telnyxApiKey to /api/* requests

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';

import {
  formatPublicModePiiSummary,
  redactPublicModePii,
  scanPublicModePii,
} from '../clinical/shared/pii-guard.mjs';
import {
  CQL_BYOK_DEFAULT_ENDPOINT,
  CQL_BYOK_PINNED_MODELS,
  TELNYX_API_MESSAGES_URL,
  buildZeroPhiSmsText,
  callCqlByok,
  clearBrowserByokKeys,
  decryptByokSecrets,
  encryptByokSecrets,
  generateClinicCacheSalt,
  normalizeByokConfig,
  readBrowserByokConfig,
  saveBrowserByokConfig,
  sendTelnyxByokSms,
  testCqlByokConnection,
  validateTelnyxRelayUrl,
  validateZeroPhiSmsText,
} from '../clinical/shared/byok-client.mjs';
import {
  ALLOWED_CQL_MODELS,
  MODEL_PRICING_CAD_PER_1M,
  invokeCqlChatCompletion,
} from '../clinical/shared/cql-provider.mjs';
import { onRequest as onDirectLink } from '../functions/api/direct-link.js';
import { onRequest as onFaxWebhook, telnyxWebhookConfigured } from '../functions/api/telnyx/fax-webhook.js';
import {
  ART77_MANDATE_CANONICAL_TEXT,
  ART77_MANDATE_SHA256,
  ART77_MANDATE_VERSION,
  PharmacyVault,
} from '../site/pharmacy-vault.js';
import { MemoryVaultAdapter, createSharedMemoryStore } from '../site/vault-adapters.js';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import * as clinicalMetrics from '../clinical/shared/clinical-metrics.mjs';
import { standaloneDefinition } from '../clinical/consultation/handoff-definition.mjs';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

test('pii-guard blocks RAMQ, phone, email, postal code, names/salutations, and full DOBs while allowing age/DIN/labs', () => {
  const cases = [
    ['ABCD 1234 5678', 'ramq'],
    ['Tél: 514-555-0199', 'phone'],
    ['contact patient.fake@example.ca', 'email'],
    ['Adresse H2X 1Y4 Montréal', 'postal'],
    ['Patient: Jean Tremblay', 'name'],
    ['Mme Tremblay consulte', 'name'],
    ['DDN 1954-08-12', 'dob'],
    ['Né le 12/08/1954', 'dob'],
  ];
  for (const [sample, expectedKind] of cases) {
    const res = scanPublicModePii(sample);
    assert.equal(res.blocked, true, `expected blocked for ${expectedKind}: ${sample}`);
    assert.ok(res.categories.includes(expectedKind), `expected ${expectedKind} in ${res.categories}`);
    // Summary must never echo raw matched identifier values.
    const summary = formatPublicModePiiSummary(res, 'fr');
    assert.equal(summary.includes(sample), false, 'summary must not echo raw PII');
    const redacted = redactPublicModePii(sample);
    assert.equal(scanPublicModePii(redacted).blocked, false, `redacted text should pass guard: ${redacted}`);
  }

  // Safe clinical queries must pass cleanly.
  const safe = scanPublicModePii('Femme de 72 ans, CrCl 38 mL/min, zona thoracique, DIN 02242919');
  assert.equal(safe.blocked, false);
  assert.deepEqual(safe.findings, []);
});

test('byok-client encrypts secrets with AES-256-GCM + PBKDF2 600k, generates random salts, and locks CQL endpoint', async () => {
  const s1 = generateClinicCacheSalt();
  const s2 = generateClinicCacheSalt();
  assert.match(s1, /^[a-f0-9]{32}$/);
  assert.notEqual(s1, s2);

  const enc = await encryptByokSecrets({ cqlApiKey: 'cql-secret-xyz', telnyxApiKey: 'KEY_TELNYX_XYZ' }, 'ClinicPass2026!');
  assert.equal(enc.alg, 'AES-256-GCM');
  assert.equal(enc.iterations, 600_000);
  assert.equal(JSON.stringify(enc).includes('cql-secret-xyz'), false);
  assert.equal(JSON.stringify(enc).includes('KEY_TELNYX_XYZ'), false);
  const dec = await decryptByokSecrets(enc, 'ClinicPass2026!');
  assert.deepEqual(dec, { cqlApiKey: 'cql-secret-xyz', telnyxApiKey: 'KEY_TELNYX_XYZ' });
  await assert.rejects(() => decryptByokSecrets(enc, 'WrongPass!'));

  // Endpoint locked to direct.api.cql.ca unless custom explicitly enabled.
  const locked = normalizeByokConfig({ cqlEnabled: true, cqlEndpoint: 'https://evil.example/v1', cqlCustomEndpointEnabled: false });
  assert.equal(locked.cqlEndpoint, CQL_BYOK_DEFAULT_ENDPOINT);

  // Browser storage keeps secrets in sessionStorage only and clears cleanly.
  const local = memoryStorage();
  const session = memoryStorage();
  saveBrowserByokConfig({ cqlEnabled: true, cqlApiKey: 'cql-local-key', telnyxEnabled: true, telnyxApiKey: 'KEY_LOCAL', telnyxFromNumber: '514-555-0199' }, local, session);
  assert.equal(local.getItem('pharmasoins:byok-config-v1').includes('cql-local-key'), false);
  assert.equal(local.getItem('pharmasoins:byok-config-v1').includes('KEY_LOCAL'), false);
  const read = readBrowserByokConfig(local, session);
  assert.equal(read.cqlApiKey, 'cql-local-key');
  assert.equal(read.telnyxFromNumber, '+15145550199');
  clearBrowserByokKeys(local, session);
  const after = readBrowserByokConfig(local, session);
  assert.equal(after.cqlEnabled, false);
  assert.equal(after.cqlApiKey, '');
  assert.equal(after.telnyxApiKey, '');
});

test('callCqlByok enforces pinned models, prompt_cache_key, zero web tools, provenance headers, and graceful 503', async () => {
  const seen = [];
  const cfg = {
    cqlEnabled: true,
    cqlApiKey: 'cql-byok-test-key',
    cqlClinicCacheSalt: '0123456789abcdef0123456789abcdef',
  };

  // Happy path with CA-BC + cql-hardware provenance headers.
  const okRes = await callCqlByok({
    config: cfg,
    systemInstruction: 'Réponds en JSON.',
    promptText: 'Test dénominalisé 72 ans',
    model: 'Digby-Dart-1',
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({
        model: 'Digby-Dart-1',
        choices: [{ message: { content: '<think>hidden</think>```json\n{"ok":true}\n```' } }],
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-cql-serving-region': 'CA-BC',
          'x-cql-capacity-class': 'cql-hardware',
        },
      });
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(seen[0].url, 'https://direct.api.cql.ca/v1/chat/completions');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer cql-byok-test-key');
  const reqBody = JSON.parse(seen[0].init.body);
  assert.equal(reqBody.prompt_cache_key, '0123456789abcdef0123456789abcdef');
  assert.equal(reqBody.tools, undefined);
  assert.deepEqual(okRes.data, { ok: true });

  // Unpinned model rejected without network call.
  const badModel = await callCqlByok({
    config: cfg,
    promptText: 'hi',
    model: 'Muse-Glimmer-1.5-30B',
    fetchImpl: async () => { throw new Error('should not fetch'); },
  });
  assert.equal(badModel.ok, false);
  assert.equal(badModel.error, 'CQL_MODEL_NOT_PINNED');

  // Forbidden web tools rejected without network call.
  const badTool = await callCqlByok({
    config: cfg,
    promptText: 'hi',
    tools: [{ type: 'web_search' }],
    fetchImpl: async () => { throw new Error('should not fetch'); },
  });
  assert.equal(badTool.ok, false);
  assert.equal(badTool.error, 'CQL_FORBIDDEN_TOOL');

  // Missing/wrong provenance headers fail closed.
  const unpinned = await callCqlByok({
    config: cfg,
    promptText: 'hi',
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), {
      status: 200,
      headers: { 'x-cql-serving-region': 'CA-ON', 'x-cql-capacity-class': 'third-party' },
    }),
  });
  assert.equal(unpinned.ok, false);
  assert.equal(unpinned.error, 'CQL_PROVENANCE_UNVERIFIED');

  // Fail-closed 503 handled cleanly.
  const down = await callCqlByok({
    config: cfg,
    promptText: 'hi',
    fetchImpl: async () => new Response('', { status: 503 }),
  });
  assert.equal(down.ok, false);
  assert.equal(down.status, 503);
  assert.equal(down.sovereignUnavailable, true);

  // Synthetic self-test ping.
  const ping = await testCqlByokConnection(cfg, {
    fetchImpl: async () => new Response(JSON.stringify({ model: 'Digby-Dart-1', choices: [{ message: { content: 'pong' } }] }), {
      status: 200,
      headers: { 'x-cql-serving-region': 'CA-BC', 'x-cql-capacity-class': 'cql-hardware' },
    }),
  });
  assert.equal(ping.ok, true);
  assert.equal(ping.pinned, true);
  assert.match(ping.messageFr, /CA-BC/);
});

test('sendTelnyxByokSms blocks PHI/clinical text and forbids api.pharmasoins.ca relay', async () => {
  const generic = buildZeroPhiSmsText({ url: 'https://pharmasoins.ca/formulaire?pharmacy=demo', pharmacyName: 'Pharmacie Démo', locale: 'fr' });
  assert.equal(validateZeroPhiSmsText(generic, scanPublicModePii).ok, true);
  assert.equal(validateZeroPhiSmsText('Votre ordonnance valacyclovir 1000 mg est prête', scanPublicModePii).ok, false);
  assert.equal(validateZeroPhiSmsText('Patient: Jean Tremblay ABCD 1234 5678', scanPublicModePii).ok, false);
  assert.equal(validateTelnyxRelayUrl('https://api.pharmasoins.ca/sms').ok, false);
  assert.equal(validateTelnyxRelayUrl('http://insecure.example/sms').ok, false);
  assert.equal(validateTelnyxRelayUrl('https://relais.mapharmacie.ca/sms').ok, true);

  const calls = [];
  const res = await sendTelnyxByokSms({
    config: { telnyxEnabled: true, telnyxApiKey: 'KEY_TEST_123456', telnyxFromNumber: '+15145550199' },
    to: '514-555-0100',
    url: 'https://pharmasoins.ca/formulaire',
    pharmacyName: 'Pharmacie Démo',
    piiScanner: scanPublicModePii,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ data: { id: 'msg-1' } }), { status: 200 });
    },
  });
  assert.equal(res.ok, true);
  assert.equal(calls[0].url, TELNYX_API_MESSAGES_URL);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer KEY_TEST_123456');

  // Clinical text blocked before any network call.
  const blocked = await sendTelnyxByokSms({
    config: { telnyxEnabled: true, telnyxApiKey: 'KEY_TEST_123456', telnyxFromNumber: '+15145550199' },
    to: '514-555-0100',
    textOverride: 'Diagnostic zona — prenez valacyclovir 1000 mg',
    fetchImpl: async () => { throw new Error('must not call Telnyx'); },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'SMS_PHI_BLOCKED');
});

test('cql-provider removes Muse-Glimmer, fixes network error regression, checks provenance, and forwards promptCacheKey', async () => {
  assert.deepEqual(ALLOWED_CQL_MODELS, ['Digby-Dart-1', 'DeepSeek-V4.1-Flash-1214']);
  assert.deepEqual(ALLOWED_CQL_MODELS, CQL_BYOK_PINNED_MODELS);
  assert.equal('Muse-Glimmer-1.5-30B' in MODEL_PRICING_CAD_PER_1M, false);

  const env = { AI_PROVIDER: 'cql', CQL_API_KEY: 'cql-test-key', CQL_REQUIRE_PROVENANCE_HEADERS: 'true' };

  // Network error must return provider: 'cql' without throwing ReferenceError: useFallback is not defined.
  const netErr = await invokeCqlChatCompletion({
    env,
    messages: [{ role: 'user', content: 'ping' }],
    fetchImpl: async () => { throw new TypeError('network down'); },
  });
  assert.equal(netErr.ok, false);
  assert.equal(netErr.provider, 'cql');
  assert.equal(netErr.error, 'CQL_NETWORK_ERROR');

  // Missing required provenance headers fail closed.
  const missingHdr = await invokeCqlChatCompletion({
    env,
    messages: [{ role: 'user', content: 'ping' }],
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 }),
  });
  assert.equal(missingHdr.ok, false);
  assert.equal(missingHdr.error, 'CQL_PROVENANCE_MISMATCH');

  // Valid provenance + opaque hex promptCacheKey succeed.
  let sentBody = null;
  const ok = await invokeCqlChatCompletion({
    env,
    messages: [{ role: 'user', content: 'ping' }],
    promptCacheKey: 'abcdef0123456789abcdef0123456789',
    fetchImpl: async (_url, init) => {
      sentBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), {
        status: 200,
        headers: { 'x-cql-serving-region': 'CA-BC', 'x-cql-capacity-class': 'cql-hardware' },
      });
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.provenance.verified, true);
  assert.equal(sentBody.prompt_cache_key, 'abcdef0123456789abcdef0123456789');
});

test('public hosted Telnyx SMS and fax webhook stay disabled unless SELF_HOSTED_MODE=true', async () => {
  const pubEnv = { TELNYX_API_KEY: 'KEY_SHARED_SHOULD_NOT_RUN', TELNYX_FROM: '+15145550199', TELNYX_PUBLIC_KEY: Buffer.alloc(32, 1).toString('base64') };
  const getRes = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', { method: 'GET' }),
    env: pubEnv,
  });
  const getBody = await getRes.json();
  assert.equal(getBody.sms.ready, false);
  assert.equal(getBody.sms.reason, 'self-hosted-only');

  const postRes = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'sms', destination: '514-555-0100', url: 'https://pharmasoins.ca/formulaire?pharmacy=demo' }),
    }),
    env: pubEnv,
    fetchImpl: async () => { throw new Error('must not call Telnyx when SELF_HOSTED_MODE is off'); },
  });
  assert.equal(postRes.status, 503);
  assert.equal((await postRes.json()).reason, 'self-hosted-only');

  assert.equal(telnyxWebhookConfigured(pubEnv), false);
  const faxRes = await onFaxWebhook({
    request: new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', { method: 'POST', body: '{}' }),
    env: pubEnv,
  });
  assert.equal(faxRes.status, 503);
  assert.equal(telnyxWebhookConfigured({ ...pubEnv, SELF_HOSTED_MODE: 'true' }), true);
});

test('PharmacyVault stores BYOK keys encrypted in settings, omits them from meta/audit, and wipes cleanly', async () => {
  const actualHash = crypto.createHash('sha256').update(ART77_MANDATE_CANONICAL_TEXT, 'utf8').digest('hex');
  assert.equal(ART77_MANDATE_VERSION, '2026-12-24-v2');
  assert.equal(ART77_MANDATE_SHA256, actualHash);

  const store = createSharedMemoryStore();
  const modules = {
    crypto: vaultCrypto,
    metrics: clinicalMetrics,
    definitions: { fr: standaloneDefinition('fr') },
  };
  const adapter = new MemoryVaultAdapter(store, 'ByokVault');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Test' },
    passphrase: 'StrongPassword2026!',
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
  });
  const saved = await vault.setByokConfig({
    cqlEnabled: true,
    cqlApiKey: 'cql-vault-secret-999',
    telnyxEnabled: true,
    telnyxApiKey: 'KEY_VAULT_SECRET_999',
    telnyxFromNumber: '+15145550199',
  });
  assert.match(saved.cqlClinicCacheSalt, /^[a-f0-9]{32}$/);
  assert.equal(JSON.stringify(vault.meta).includes('cql-vault-secret-999'), false);
  assert.equal(JSON.stringify(vault.auditLog).includes('cql-vault-secret-999'), false);
  assert.equal(JSON.stringify(vault.auditLog).includes('KEY_VAULT_SECRET_999'), false);

  vault.lock('test');
  assert.equal(vault.getByokConfig().cqlApiKey, '');

  const reopened = await PharmacyVault.unlock({
    adapter,
    secret: 'StrongPassword2026!',
    modules,
    idleTimeoutMs: 0,
  });
  assert.equal(reopened.getByokConfig().cqlApiKey, 'cql-vault-secret-999');
  assert.equal(reopened.getByokConfig().telnyxApiKey, 'KEY_VAULT_SECRET_999');
  assert.equal(reopened.getByokConfig().cqlClinicCacheSalt, saved.cqlClinicCacheSalt);

  await reopened.clearByokKeys();
  assert.equal(reopened.getByokConfig().cqlEnabled, false);
  assert.equal(reopened.getByokConfig().cqlApiKey, '');
  assert.equal(reopened.getByokConfig().telnyxApiKey, '');
  reopened.lock('done');
});

test('static invariant: tableau.js never attaches cqlApiKey or telnyxApiKey to api.pharmasoins.ca /api/* calls', () => {
  const tableauJs = fs.readFileSync(new URL('../site/tableau.js', import.meta.url), 'utf8');
  const matches = [...tableauJs.matchAll(/fetchAiWithTimeout\([\s\S]{0,600}?\}\)/g)];
  assert.ok(matches.length >= 5, `expected >=5 fetchAiWithTimeout calls, got ${matches.length}`);
  for (const m of matches) {
    assert.doesNotMatch(m[0], /cqlApiKey|telnyxApiKey|Authorization/i, 'fetchAiWithTimeout must never carry BYOK keys');
  }
  assert.doesNotMatch(tableauJs, /\.innerHTML\b/);
  assert.doesNotMatch(tableauJs, /\.style\.cssText\b/);
});
