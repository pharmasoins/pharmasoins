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
import { EventEmitter } from 'node:events';
import {
  BYOK_BUNDLE_SCHEMA,
  CLICKSEND_SMS_URL,
  CQL_BYOK_DEFAULT_ENDPOINT,
  CQL_BYOK_PINNED_MODELS,
  LOCAL_BYOK_DEFAULT_ENDPOINT,
  PINGRAM_CA_SMS_URL,
  SMS_BYOK_PROVIDERS,
  TELNYX_API_MESSAGES_URL,
  VOIPMS_REST_URL,
  buildCompactPmsShare,
  buildCqlDpaRequestDraft,
  buildZeroPhiEmailDraft,
  buildZeroPhiSmsText,
  callCqlByok,
  callLocalByok,
  classifyByokEndpoint,
  clearBrowserByokKeys,
  decryptByokSecrets,
  encryptByokSecrets,
  exportEncryptedByokBundle,
  fetchLocalByokModels,
  generateClinicCacheSalt,
  importEncryptedByokBundle,
  normalizeByokConfig,
  readBrowserByokConfig,
  saveBrowserByokConfig,
  sendByokSms,
  sendTelnyxByokSms,
  testCqlByokConnection,
  testLocalByokConnection,
  validateSmsRelayUrl,
  validateTelnyxRelayUrl,
  validateZeroPhiSmsText,
} from '../clinical/shared/byok-client.mjs';
import { sendSms, smsConfigured, smsConfigReason } from '../clinical/shared/sms/index.mjs';
import { sendSmtpEmail, smtpConfigured, smtpConfigReason } from '../clinical/shared/email-smtp.mjs';
import { onRequest as onEmailReceipt } from '../functions/api/email-receipt.js';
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
  assert.deepEqual(dec, {
    cqlApiKey: 'cql-secret-xyz',
    telnyxApiKey: 'KEY_TELNYX_XYZ',
    localApiKey: '',
    smsApiKey: '',
    smsWebhookToken: '',
  });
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

test('classifyByokEndpoint isolates CQL direct, localhost/127.0.0.1 local preset, and blocked untrusted endpoints', () => {
  assert.equal(classifyByokEndpoint('https://direct.api.cql.ca/v1'), 'cql-direct');
  assert.equal(classifyByokEndpoint('http://localhost:11434/v1'), 'local');
  assert.equal(classifyByokEndpoint('http://127.0.0.1:1234/v1', { allowCustom: false }), 'local');
  assert.equal(classifyByokEndpoint('http://localhost:11434/v1', { allowLocal: false, allowCustom: false }), 'custom-locked');
  assert.equal(classifyByokEndpoint('https://custom.example.ca/v1', { allowCustom: false }), 'custom-locked');
  assert.equal(classifyByokEndpoint('https://custom.example.ca/v1', { allowCustom: true }), 'public');
  assert.equal(classifyByokEndpoint('http://custom.example.ca/v1', { allowCustom: true }), 'blocked');
  assert.equal(classifyByokEndpoint('https://api.pharmasoins.ca/v1', { allowCustom: true }), 'blocked');
  assert.equal(classifyByokEndpoint('https://api.deepseek.com/v1', { allowCustom: true }), 'blocked');
  assert.equal(classifyByokEndpoint('javascript:alert(1)', { allowCustom: true }), 'blocked');
});

test('local BYOK helpers call localhost without X-CQL-* provenance headers while CQL stays fail-closed', async () => {
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push({ url, method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'llama3.2' }, { id: 'qwen2.5' }] }), { status: 200 });
    }
    return new Response(JSON.stringify({
      model: 'llama3.2',
      choices: [{ message: { content: '{"ok":true,"text":"local ok"}' } }],
    }), { status: 200 });
  };
  const cfg = normalizeByokConfig({
    localEnabled: true,
    localEndpoint: LOCAL_BYOK_DEFAULT_ENDPOINT,
    localModel: 'llama3.2',
  });
  const modelsRes = await fetchLocalByokModels(cfg.localEndpoint, { fetchImpl: fakeFetch });
  assert.equal(modelsRes.ok, true);
  assert.deepEqual(modelsRes.models, ['llama3.2', 'qwen2.5']);

  const callRes = await callLocalByok({
    config: cfg,
    systemInstruction: 'Return JSON',
    promptText: 'Bonjour',
    fetchImpl: fakeFetch,
  });
  assert.equal(callRes.ok, true);
  assert.equal(callRes.provider, 'local-byok');
  assert.equal(callRes.data?.text, 'local ok');
  assert.equal(callRes.localOffline, true);
  assert.equal(seen[1].body.prompt_cache_key, undefined);
  assert.equal(seen[1].body.reasoning_effort, undefined);

  const testRes = await testLocalByokConnection(cfg, { fetchImpl: fakeFetch });
  assert.equal(testRes.ok, true);
  assert.match(testRes.messageFr, /hors ligne/i);

  // Reject non-loopback host on local preset.
  const badLocal = await callLocalByok({
    config: { localEnabled: true, localEndpoint: 'https://evil.example/v1', localModel: 'llama3.2' },
    promptText: 'hi',
    fetchImpl: async () => { throw new Error('must not call non-localhost'); },
  });
  assert.equal(badLocal.ok, false);
  assert.equal(badLocal.error, 'LOCAL_ENDPOINT_REQUIRED');

  // Server-side cql-provider must fail closed when CQL_REQUIRE_PROVENANCE_HEADERS=true and headers are missing or wrong.
  const missingProv = await invokeCqlChatCompletion({
    env: { CQL_API_KEY: 'cql-test', CQL_REQUIRE_PROVENANCE_HEADERS: 'true' },
    messages: [{ role: 'user', content: 'ping' }],
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'pong' } }] }), { status: 200 }),
  });
  assert.equal(missingProv.ok, false);
  assert.equal(missingProv.error, 'CQL_PROVENANCE_MISMATCH');
});

test('buildZeroPhiEmailDraft generates safe mailto: URI and strips CR/LF and clinical terms', () => {
  const clean = buildZeroPhiEmailDraft({
    url: 'https://pharmasoins.ca/formulaire?pharmacy=ph-demo',
    pharmacyName: 'Pharmacie Démo',
    locale: 'fr',
  });
  assert.equal(clean.zeroPhiVerified, true);
  assert.match(clean.subject, /Pharmacie Démo/);
  assert.match(clean.body, /911/);
  assert.match(clean.body, /811/);

  const draft = buildZeroPhiEmailDraft({
    url: 'https://pharmasoins.ca/formulaire?pharmacy=ph-demo',
    pharmacyName: 'Pharmacie Démo\r\nBcc: evil@example.invalid',
    locale: 'fr',
  });
  assert.equal(draft.zeroPhiVerified, false);
  assert.doesNotMatch(draft.subject, /[\r\n]|evil@example\.invalid/);
  assert.match(draft.body, /911/);
  assert.match(draft.body, /811/);
  const href = draft.mailtoHref('patient@example.invalid\r\nX-Evil: 1');
  assert.match(href, /^mailto:\?/);
  assert.match(href, /subject=/);
  assert.match(href, /body=/);
  const okHref = draft.mailtoHref('patient@example.invalid');
  assert.match(okHref, /^mailto:patient%40example\.invalid\?/);
});

test('encrypted .pharmasoins BYOK bundle round-trips via both byok-client and PharmacyVault and rejects wrong passphrase or tampering', async () => {
  const sample = {
    cqlEnabled: true,
    cqlApiKey: 'cql-bundle-secret-42',
    localEnabled: false,
    localEndpoint: 'http://localhost:11434/v1',
    localModel: 'llama3.2',
    localApiKey: 'local-opt-secret',
    telnyxEnabled: true,
    telnyxApiKey: 'KEY_BUNDLE_SECRET_42',
    telnyxFromNumber: '+15145550199',
  };
  const bundle = await exportEncryptedByokBundle(sample, 'ClinicPassphrase2026!');
  const serialized = JSON.stringify(bundle);
  assert.equal(bundle.schema, BYOK_BUNDLE_SCHEMA);
  assert.equal(bundle.alg, 'AES-256-GCM');
  assert.equal(bundle.kdf, 'PBKDF2-SHA-256');
  assert.equal(serialized.includes('cql-bundle-secret-42'), false);
  assert.equal(serialized.includes('KEY_BUNDLE_SECRET_42'), false);
  assert.equal(serialized.includes('local-opt-secret'), false);

  const restored = await importEncryptedByokBundle(serialized, 'ClinicPassphrase2026!');
  assert.equal(restored.cqlApiKey, 'cql-bundle-secret-42');
  assert.equal(restored.telnyxApiKey, 'KEY_BUNDLE_SECRET_42');
  assert.equal(restored.localApiKey, 'local-opt-secret');
  assert.equal(restored.localModel, 'llama3.2');

  await assert.rejects(() => importEncryptedByokBundle(serialized, 'WrongPassphrase!'), /BYOK_DECRYPT_FAILED/);
  const tampered = { ...bundle, ct: `${bundle.ct.slice(0, -4)}AAAA` };
  await assert.rejects(() => importEncryptedByokBundle(tampered, 'ClinicPassphrase2026!'), /BYOK_DECRYPT_FAILED/);

  // Interop with PharmacyVault.exportEncryptedByokConfig / importEncryptedByokConfig.
  const store = createSharedMemoryStore();
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const adapter = new MemoryVaultAdapter(store, 'TransferVault');
  const { vault } = await PharmacyVault.create({
    adapter, pharmacy: { name: 'Pharmacie Transfert' }, passphrase: 'StrongPassword2026!', iterations: 310_000, modules, idleTimeoutMs: 0,
  });
  await vault.setByokConfig(sample);
  const vaultBundle = await vault.exportEncryptedByokConfig('ClinicPassphrase2026!');
  assert.equal(JSON.stringify(vaultBundle).includes('cql-bundle-secret-42'), false);
  await vault.clearByokKeys();
  assert.equal(vault.getByokConfig().cqlApiKey, '');
  const reimported = await vault.importEncryptedByokConfig(JSON.stringify(vaultBundle), 'ClinicPassphrase2026!');
  assert.equal(reimported.cqlApiKey, 'cql-bundle-secret-42');
  assert.equal(reimported.telnyxApiKey, 'KEY_BUNDLE_SECRET_42');
  assert.equal(JSON.stringify(vault.auditLog).includes('cql-bundle-secret-42'), false);
  vault.lock('done');
});

test('pluggable SMS adapters (webhook, pingram, voipms, telnyx) enforce zero-PHI guard and SELF_HOSTED_MODE', async () => {
  // Zero-PHI blocks BEFORE calling provider even when SELF_HOSTED_MODE=true.
  let called = false;
  const phiBlock = await sendSms({
    SELF_HOSTED_MODE: 'true',
    SMS_PROVIDER: 'webhook',
    SMS_WEBHOOK_URL: 'https://sms.example.ca/hook',
  }, {
    to: '514-555-0199',
    message: 'Patient: Jean Tremblay amoxicilline 500 mg',
  }, async () => { called = true; return new Response('{}', { status: 200 }); });
  assert.equal(phiBlock.ok, false);
  assert.equal(phiBlock.code, 'sms-phi-blocked');
  assert.equal(called, false);

  // Disabled without SELF_HOSTED_MODE.
  const disabled = await sendSms({
    SMS_PROVIDER: 'pingram',
    PINGRAM_API_KEY: 'pingram_sk_test123456',
  }, { to: '514-555-0199', url: 'https://pharmasoins.ca/p/ph-demo' }, async () => {
    throw new Error('must not dispatch when SELF_HOSTED_MODE is off');
  });
  assert.equal(disabled.ok, false);
  assert.equal(disabled.reason, 'self-hosted-only');

  const log = [];
  const mockFetch = async (url, init) => {
    log.push({ url: String(url), method: init?.method, headers: init?.headers, body: init?.body });
    if (String(url).includes('voip.ms')) {
      return new Response(JSON.stringify({ status: 'success', sms: '998877' }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 'msg-1', data: { id: 'tx-1' } }), { status: 200 });
  };

  // 1. webhook
  const wh = await sendSms({
    SELF_HOSTED_MODE: 'true',
    SMS_PROVIDER: 'webhook',
    SMS_WEBHOOK_URL: 'https://sms.example.ca/send',
    SMS_WEBHOOK_TOKEN: 'wh-tok',
  }, { to: '514-555-0199', url: 'https://pharmasoins.ca/p/ph-demo' }, mockFetch);
  assert.equal(wh.ok, true);
  assert.equal(wh.provider, 'webhook');
  assert.equal(log[0].headers.authorization, 'Bearer wh-tok');

  // 2. pingram (Canada/Montreal default endpoint)
  const pg = await sendSms({
    SELF_HOSTED_MODE: 'true',
    SMS_PROVIDER: 'pingram',
    PINGRAM_API_KEY: 'pingram_sk_test123456',
  }, { to: '514-555-0199', url: 'https://pharmasoins.ca/p/ph-demo' }, mockFetch);
  assert.equal(pg.ok, true);
  assert.equal(pg.provider, 'pingram');
  assert.equal(log[1].url, 'https://api.ca.pingram.io/sms');
  assert.equal(log[1].headers.authorization, 'Bearer pingram_sk_test123456');

  // 3. voipms (POST form body — never query-string secrets)
  const vm = await sendSms({
    SELF_HOSTED_MODE: 'true',
    SMS_PROVIDER: 'voipms',
    VOIPMS_API_USER: 'rx@example.ca',
    VOIPMS_API_PASSWORD: 'vp-password-secret',
    VOIPMS_DID: '5145550100',
  }, { to: '514-555-0199', url: 'https://pharmasoins.ca/p/ph-demo' }, mockFetch);
  assert.equal(vm.ok, true);
  assert.equal(vm.provider, 'voipms');
  assert.equal(log[2].url, 'https://voip.ms/api/v1/rest.php');
  assert.equal(log[2].method, 'POST');
  assert.match(log[2].body, /method=sendSMS/);
  assert.equal(log[2].url.includes('vp-password-secret'), false);

  // 4. telnyx
  const tx = await sendSms({
    SELF_HOSTED_MODE: 'true',
    SMS_PROVIDER: 'telnyx',
    TELNYX_API_KEY: 'KEY_TEST_1234567890',
    TELNYX_FROM: '+15145550100',
  }, { to: '514-555-0199', url: 'https://pharmasoins.ca/p/ph-demo' }, mockFetch);
  assert.equal(tx.ok, true);
  assert.equal(tx.provider, 'telnyx');
  assert.equal(log[3].url, 'https://api.telnyx.com/v2/messages');

  assert.equal(smsConfigured({ SMS_PROVIDER: 'pingram', PINGRAM_API_KEY: 'pingram_sk_test123456' }), true);
  assert.equal(smsConfigReason({ SMS_PROVIDER: 'pingram', PINGRAM_API_KEY: 'pingram_sk_test123456' }), 'self-hosted-only');
});

test('generic SMTP email adapter & hosted email endpoints enforce SELF_HOSTED_MODE, zero-PHI, and SMTP handshake', async () => {
  const smtpEnv = {
    SMTP_HOST: 'smtp.example.ca',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'rx@example.ca',
    SMTP_PASS: 'smtp-secret',
    SMTP_FROM: 'Pharmacie <suivi@example.ca>',
  };
  assert.equal(smtpConfigured(smtpEnv), true);
  assert.equal(smtpConfigReason(smtpEnv), 'self-hosted-only');

  const blocked = await sendSmtpEmail(smtpEnv, {
    to: 'patient@example.invalid',
    subject: 'Lien de suivi',
    text: 'Bonjour https://pharmasoins.ca/p/demo',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'self-hosted-only');

  // Public /api/direct-link email and /api/email-receipt both fail closed without SELF_HOSTED_MODE=true.
  const dlEmail = await onDirectLink({
    request: new Request('https://pharmasoins.ca/api/direct-link', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'email', destination: 'patient@example.invalid', url: 'https://pharmasoins.ca/formulaire?pharmacy=demo' }),
    }),
    env: { RESEND_API_KEY: 're_test_123456', ...smtpEnv },
  });
  assert.equal(dlEmail.status, 503);
  assert.equal((await dlEmail.json()).reason, 'self-hosted-only');

  const erRes = await onEmailReceipt({
    request: new Request('https://pharmasoins.ca/api/email-receipt', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'patient@example.invalid', url: `https://pharmasoins.ca/remise#case=${'a'.repeat(64)}` }),
    }),
    env: { RESEND_API_KEY: 're_test_123456', ...smtpEnv },
  });
  assert.equal(erRes.status, 503);
  assert.equal((await erRes.json()).reason, 'self-hosted-only');

  // Header injection and clinical PHI rejected.
  const crlfRes = await sendSmtpEmail({ ...smtpEnv, SELF_HOSTED_MODE: 'true' }, {
    to: 'patient@example.invalid\r\nBcc: attacker@example.invalid',
    subject: 'Lien',
    text: 'https://pharmasoins.ca/p/demo',
  });
  assert.equal(crlfRes.ok, false);
  assert.equal(crlfRes.code, 'email-invalid');

  const phiRes = await sendSmtpEmail({ ...smtpEnv, SELF_HOSTED_MODE: 'true' }, {
    to: 'patient@example.invalid',
    subject: 'Suivi ordonnance amoxicilline 500 mg',
    text: 'https://pharmasoins.ca/p/demo',
  });
  assert.equal(phiRes.ok, false);
  assert.equal(phiRes.code, 'email-phi-blocked');

  // Mock SMTP socket handshake (EHLO -> AUTH PLAIN -> MAIL FROM -> RCPT TO -> DATA -> QUIT).
  const written = [];
  const fakeSocket = new EventEmitter();
  fakeSocket.write = (data, _enc, cb) => {
    const strData = String(data);
    written.push(strData);
    cb?.();
    const reply = (line) => setImmediate(() => fakeSocket.emit('data', Buffer.from(`${line}\r\n`)));
    if (strData.startsWith('EHLO')) reply('250-smtp.example.ca\r\n250 AUTH PLAIN');
    else if (strData.startsWith('AUTH PLAIN')) reply('235 Authentication successful');
    else if (strData.startsWith('MAIL FROM:')) reply('250 OK');
    else if (strData.startsWith('RCPT TO:')) reply('250 OK');
    else if (strData.startsWith('DATA')) reply('354 End data with <CR><LF>.<CR><LF>');
    else if (strData.endsWith('\r\n.\r\n')) reply('250 Queued');
    else if (strData.startsWith('QUIT')) reply('221 Bye');
  };
  fakeSocket.end = () => {};
  fakeSocket.destroy = () => {};
  const okSmtp = await sendSmtpEmail({ ...smtpEnv, SELF_HOSTED_MODE: 'true' }, {
    to: 'patient@example.invalid',
    subject: 'Pharmacie Démo — Lien de suivi',
    text: 'Bonjour,\nLien : https://pharmasoins.ca/p/demo\nUrgence : 911 · Info-Santé 811',
  }, {
    connectImpl: async () => {
      setImmediate(() => fakeSocket.emit('data', Buffer.from('220 smtp.example.ca ESMTP\r\n')));
      return fakeSocket;
    },
  });
  assert.equal(okSmtp.ok, true);
  assert.equal(okSmtp.provider, 'smtp');
  assert.ok(written.some((w) => w.startsWith('AUTH PLAIN ')));
  assert.ok(written.some((w) => w.startsWith('MAIL FROM:<suivi@example.ca>')));
  assert.ok(written.some((w) => w.startsWith('RCPT TO:<patient@example.invalid>')));
});

test('sendByokSms dispatches across pingram, clicksend, voipms, telnyx, and webhook while enforcing zero-PHI first', async () => {
  assert.deepEqual(SMS_BYOK_PROVIDERS, ['none', 'pingram', 'clicksend', 'voipms', 'telnyx', 'webhook']);

  // Backwards compatibility: legacy telnyxEnabled migrates to smsProvider: 'telnyx'.
  const migrated = normalizeByokConfig({ telnyxEnabled: true, telnyxApiKey: 'KEY_LEGACY', telnyxFromNumber: '514-555-0199' });
  assert.equal(migrated.smsProvider, 'telnyx');
  assert.equal(migrated.smsApiKey, 'KEY_LEGACY');
  assert.equal(migrated.smsFromNumber, '+15145550199');

  // Zero-PHI blocks BEFORE any fetch across providers.
  const phiBlock = await sendByokSms({
    config: { smsProvider: 'pingram', smsApiKey: 'pingram_sk_test' },
    to: '514-555-0100',
    textOverride: 'Patient: Jean Tremblay ABCD 1234 5678 amoxicilline 500 mg',
    piiScanner: scanPublicModePii,
    fetchImpl: async () => { throw new Error('must not call network when PHI detected'); },
  });
  assert.equal(phiBlock.ok, false);
  assert.equal(phiBlock.error, 'SMS_PHI_BLOCKED');

  const seen = [];
  const mockFetch = async (url, init) => {
    seen.push({ url: String(url), method: init?.method, headers: init?.headers || {}, body: init?.body });
    if (String(url).includes('voip.ms')) {
      return new Response(JSON.stringify({ status: 'success', sms: '12345' }), { status: 200 });
    }
    if (String(url).includes('clicksend.com')) {
      return new Response(JSON.stringify({ response_code: 'SUCCESS' }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: 'ok-1' }), { status: 200 });
  };

  // 1. Pingram Canada (Montréal)
  const pg = await sendByokSms({
    config: { smsProvider: 'pingram', smsApiKey: 'pingram_sk_123' },
    to: '514-555-0100',
    url: 'https://pharmasoins.ca/p/ph-demo',
    pharmacyName: 'Pharmacie Démo',
    fetchImpl: mockFetch,
  });
  assert.equal(pg.ok, true);
  assert.equal(pg.provider, 'pingram');
  assert.equal(pg.endpoint, 'pingram-ca');
  assert.equal(seen[0].url, PINGRAM_CA_SMS_URL);
  assert.equal(seen[0].headers.Authorization, 'Bearer pingram_sk_123');

  // 2. ClickSend (Basic auth, shared CA pool)
  const cs = await sendByokSms({
    config: { smsProvider: 'clicksend', smsUsername: 'rx@example.ca', smsApiKey: 'cs-key-123' },
    to: '514-555-0100',
    url: 'https://pharmasoins.ca/p/ph-demo',
    fetchImpl: mockFetch,
  });
  assert.equal(cs.ok, true);
  assert.equal(cs.provider, 'clicksend');
  assert.equal(seen[1].url, CLICKSEND_SMS_URL);
  assert.match(seen[1].headers.Authorization, /^Basic /);

  // 3. VoIP.ms (POST form-urlencoded; no credentials in query string)
  const vm = await sendByokSms({
    config: { smsProvider: 'voipms', smsUsername: 'rx@example.ca', smsApiKey: 'vp-pass', smsFromNumber: '514-555-0199' },
    to: '514-555-0100',
    url: 'https://pharmasoins.ca/p/ph-demo',
    fetchImpl: mockFetch,
  });
  assert.equal(vm.ok, true);
  assert.equal(vm.provider, 'voipms');
  assert.equal(seen[2].url, VOIPMS_REST_URL);
  assert.equal(seen[2].headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.match(seen[2].body, /method=sendSMS/);
  assert.equal(seen[2].url.includes('vp-pass'), false);

  // VoIP.ms IP allowlist error surfaces helpful guidance.
  const vmIpErr = await sendByokSms({
    config: { smsProvider: 'voipms', smsUsername: 'rx@example.ca', smsApiKey: 'vp-pass', smsFromNumber: '514-555-0199' },
    to: '514-555-0100',
    url: 'https://pharmasoins.ca/p/ph-demo',
    fetchImpl: async () => new Response(JSON.stringify({ status: 'ip_not_enabled' }), { status: 200 }),
  });
  assert.equal(vmIpErr.ok, false);
  assert.equal(vmIpErr.error, 'VOIPMS_IP_NOT_ENABLED');
  assert.match(vmIpErr.message, /IP/i);

  // 4. Telnyx
  const tx = await sendByokSms({
    config: { smsProvider: 'telnyx', smsApiKey: 'KEY_TX_123', smsFromNumber: '+15145550199' },
    to: '514-555-0100',
    url: 'https://pharmasoins.ca/p/ph-demo',
    fetchImpl: mockFetch,
  });
  assert.equal(tx.ok, true);
  assert.equal(tx.provider, 'telnyx');
  assert.equal(seen[3].url, TELNYX_API_MESSAGES_URL);

  // 5. Local webhook
  assert.equal(validateSmsRelayUrl('https://api.pharmasoins.ca/sms').ok, false);
  const wh = await sendByokSms({
    config: { smsProvider: 'webhook', smsWebhookUrl: 'http://localhost:8080/sms', smsWebhookToken: 'tok-local' },
    to: '514-555-0100',
    url: 'https://pharmasoins.ca/p/ph-demo',
    fetchImpl: mockFetch,
  });
  assert.equal(wh.ok, true);
  assert.equal(wh.provider, 'webhook');
  assert.equal(seen[4].url, 'http://localhost:8080/sms');
  assert.equal(seen[4].headers.Authorization, 'Bearer tok-local');

  // Secrets stay out of localStorage and wipe cleanly on clearBrowserByokKeys.
  const local = memoryStorage();
  const session = memoryStorage();
  saveBrowserByokConfig({
    smsProvider: 'pingram',
    smsApiKey: 'pingram_sk_session_only',
    smsWebhookToken: 'wh_secret_only',
    emailClientPref: 'outlook',
    pharmacySenderEmail: 'rx@pharmacie.example.ca',
    emailSignature: 'Pharmacie Exemple · 514-555-0100',
  }, local, session);
  assert.equal(local.getItem('pharmasoins:byok-config-v1').includes('pingram_sk_session_only'), false);
  assert.equal(local.getItem('pharmasoins:byok-config-v1').includes('wh_secret_only'), false);
  const loaded = readBrowserByokConfig(local, session);
  assert.equal(loaded.smsProvider, 'pingram');
  assert.equal(loaded.emailClientPref, 'outlook');
  assert.equal(loaded.pharmacySenderEmail, 'rx@pharmacie.example.ca');
  clearBrowserByokKeys(local, session);
  const cleared = readBrowserByokConfig(local, session);
  assert.equal(cleared.smsProvider, 'none');
  assert.equal(cleared.smsApiKey, '');
  assert.equal(cleared.smsWebhookToken, '');
});

test('buildCompactPmsShare, own-email launchers, vault compact URL, and .pharmasoins round-trip cover new fields', async () => {
  const shortPms = buildCompactPmsShare({
    url: 'https://pharmasoins.ca/p/ph-demo',
    pharmacyName: 'Pharmacie Érable Montréal',
    locale: 'fr',
  });
  assert.equal(shortPms.singleSmsSegment, true);
  assert.equal(shortPms.zeroPhiVerified, true);
  assert.ok(shortPms.charCount <= 160);
  assert.doesNotMatch(shortPms.text, /[^\x20-\x7E]/);

  const longUrl = `https://pharmasoins.ca/formulaire#mode=qr&patient=1&v=${'a'.repeat(32)}&pk=${'b'.repeat(160)}&pn=Pharmacie`;
  const longPms = buildCompactPmsShare({
    url: longUrl,
    shortFallbackUrl: 'https://pharmasoins.ca/formulaire',
    pharmacyName: 'Pharmacie Démo',
  });
  assert.equal(longPms.singleSmsSegment, false);
  assert.ok(longPms.shortFallbackCharCount <= 160);

  // Own-email launchers (Outlook Web, Gmail, mailto:) + signature zero-PHI filtering.
  const draft = buildZeroPhiEmailDraft({
    url: 'https://pharmasoins.ca/p/ph-demo',
    pharmacyName: 'Pharmacie Démo',
    senderEmail: 'info@pharmacie.example.ca',
    signature: 'Pharmacie Démo · 514-555-0100',
    locale: 'fr',
  });
  assert.equal(draft.zeroPhiVerified, true);
  assert.equal(draft.senderEmail, 'info@pharmacie.example.ca');
  assert.match(draft.body, /Pharmacie Démo · 514-555-0100/);
  assert.match(draft.body, /911/);
  assert.match(draft.body, /811/);
  assert.match(draft.outlookWebHref('patient@example.invalid'), /^https:\/\/outlook\.office\.com\/mail\/deeplink\/compose\?/);
  assert.match(draft.gmailHref('patient@example.invalid'), /^https:\/\/mail\.google\.com\/mail\/\?view=cm&fs=1/);

  const badSigDraft = buildZeroPhiEmailDraft({
    url: 'https://pharmasoins.ca/p/ph-demo',
    pharmacyName: 'Pharmacie Démo',
    signature: 'Rx amoxicilline 500 mg prête',
    locale: 'fr',
  });
  assert.doesNotMatch(badSigDraft.body, /amoxicilline/i);

  // Encrypted .pharmasoins bundle preserves new multi-SMS & email preference fields.
  const cfg = {
    smsProvider: 'clicksend',
    smsUsername: 'rx@example.ca',
    smsApiKey: 'cs-bundle-secret',
    smsWebhookToken: 'wh-bundle-secret',
    emailClientPref: 'gmail',
    pharmacySenderEmail: 'rx@pharmacie.example.ca',
    emailSignature: 'Équipe pharmacie',
  };
  const bundle = await exportEncryptedByokBundle(cfg, 'ClinicPass2026!');
  const raw = JSON.stringify(bundle);
  assert.equal(raw.includes('cs-bundle-secret'), false);
  assert.equal(raw.includes('wh-bundle-secret'), false);
  const restored = await importEncryptedByokBundle(raw, 'ClinicPass2026!');
  assert.equal(restored.smsProvider, 'clicksend');
  assert.equal(restored.smsUsername, 'rx@example.ca');
  assert.equal(restored.smsApiKey, 'cs-bundle-secret');
  assert.equal(restored.smsWebhookToken, 'wh-bundle-secret');
  assert.equal(restored.emailClientPref, 'gmail');
  assert.equal(restored.pharmacySenderEmail, 'rx@pharmacie.example.ca');

  // PharmacyVault compact waiting-room URL trims long pharmacy names safely.
  const store = createSharedMemoryStore();
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const adapter = new MemoryVaultAdapter(store, 'CompactUrlVault');
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Avec Un Nom Extrêmement Long Pour Tester La Troncature' },
    passphrase: 'StrongPassword2026!',
    iterations: 310_000,
    modules,
    idleTimeoutMs: 0,
  });
  const fullUrl = vault.buildWaitingRoomUrl({ origin: 'https://pharmasoins.ca' });
  const compactUrl = vault.buildWaitingRoomUrl({ origin: 'https://pharmasoins.ca', compact: true });
  assert.ok(compactUrl.length < fullUrl.length);
  const hp = new URLSearchParams(new URL(compactUrl).hash.slice(1));
  assert.ok((hp.get('pn') || '').length <= 24);
  await vault.setByokConfig(cfg);
  assert.equal(vault.getByokConfig().smsProvider, 'clicksend');
  assert.equal(vault.getByokConfig().emailClientPref, 'gmail');
  assert.equal(JSON.stringify(vault.auditLog).includes('cs-bundle-secret'), false);
  await vault.clearByokKeys();
  assert.equal(vault.getByokConfig().smsProvider, 'none');
  assert.equal(vault.getByokConfig().smsApiKey, '');
  assert.equal(vault.getByokConfig().emailClientPref, 'gmail');
  vault.lock('done');
});

test('plain-language UI copy omits PMS and unnecessary technical jargon in Parametres and sharing modal', () => {
  const tableauHtml = fs.readFileSync(new URL('../site/tableau.html', import.meta.url), 'utf8');
  const tableauJs = fs.readFileSync(new URL('../site/tableau.js', import.meta.url), 'utf8');
  const siteLangJs = fs.readFileSync(new URL('../site/site-lang.js', import.meta.url), 'utf8');

  const visibleText = (html) => html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');

  const htmlVisible = visibleText(tableauHtml);
  assert.doesNotMatch(htmlVisible, /\bPMS\b/, 'visible tableau.html must not mention PMS');

  const settingsStart = tableauHtml.indexOf('id="settings-panel"');
  const settingsEnd = tableauHtml.indexOf('id="result" role="status"');
  const settingsSlice = visibleText(tableauHtml.slice(settingsStart, settingsEnd));
  const qrStart = tableauHtml.indexOf('id="patient-qr-dialog"');
  const qrEnd = tableauHtml.indexOf('</dialog>', qrStart);
  const qrSlice = visibleText(tableauHtml.slice(qrStart, qrEnd));
  const wizStart = tableauHtml.indexOf('id="production-wizard-dialog"');
  const wizEnd = tableauHtml.indexOf('</dialog>', wizStart);
  const wizSlice = visibleText(tableauHtml.slice(wizStart, wizEnd));

  const bannedUiJargon = /\bPMS\b|\bBYOK\b|PBKDF2|AES-256|cache KV|sovereign_models|cql-hardware|fail-closed|E\.164|CDR\/MDR|Data Locality|CSP_EXTRA_CONNECT_SRC|ca-montreal-1|DNS-Only|mailto:/i;
  assert.doesNotMatch(settingsSlice, bannedUiJargon, 'Parametres visible copy must stay plain language');
  assert.doesNotMatch(qrSlice, bannedUiJargon, '#patient-qr-dialog visible copy must stay plain language');
  assert.doesNotMatch(wizSlice, bannedUiJargon, '#production-wizard-dialog visible copy must stay plain language');
  const siteLangValuesOnly = siteLangJs
    .replace(/\['(?:byok-[a-z0-9-]+|settings-byok-[a-z0-9-]+|direct-link-copy-pms-btn)',/g, "['',")
    .replace(/#(?:byok|settings-byok)[a-z0-9-]*/gi, '')
    .replace(/\bbyId\('(?:byok|settings-byok)-[a-z0-9-]+'\)/gi, 'byId("")')
    .replace(/\.byok-[a-z0-9-]+/gi, '')
    .replace(/^\s*mailto:/gm, 'pref_email_app:')
    .replace(/\bmailto:[a-z0-9._%+-]+@[a-z0-9.-]+/gi, '');
  assert.doesNotMatch(siteLangValuesOnly, /\bPMS\b|\bBYOK\b|mailto:/i, 'site-lang.js visible copy must stay plain language');
  const tableauNoComments = tableauJs
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/direct-link-(?:copy-)?pms-(?:chars|btn)/g, '');
  assert.doesNotMatch(tableauNoComments, /'[^'\r\n]*\bPMS\b[^'\r\n]*'|`[^`\r\n]*\bPMS\b[^`\r\n]*`/, 'user-facing strings in tableau.js must not mention PMS');
});

test('end-to-end audit invariants: unified site-lang versions, no duplicate modulepreload, no stale Art. 77 v1 or jargon overwrites', () => {
  const siteDir = new URL('../site/', import.meta.url);
  const formulaireHtml = fs.readFileSync(new URL('formulaire.html', siteDir), 'utf8');
  const intakeVers = [...formulaireHtml.matchAll(/\/intake\.js\?v=([^"'\s>]+)/g)].map((m) => m[1]);
  assert.ok(intakeVers.length >= 2, 'formulaire.html must preload and load intake.js');
  assert.equal(new Set(intakeVers).size, 1, `formulaire.html intake.js versions must match: ${intakeVers.join(', ')}`);

  const htmlFiles = fs.readdirSync(siteDir).filter((f) => f.endsWith('.html')).sort();
  const siteLangVers = new Set();
  for (const f of htmlFiles) {
    const html = fs.readFileSync(new URL(f, siteDir), 'utf8');
    if (html.includes('id="site-lang-toggle"')) {
      const hasSharedLang = /src="\/site-lang\.js\?v=([^"]+)"/.exec(html);
      const hasDedicated = /src="\/(commentaires|don|statistiques)\.js\?v=/.test(html);
      assert.ok(hasSharedLang || hasDedicated, `${f} has #site-lang-toggle without a language controller script`);
      if (hasSharedLang) siteLangVers.add(hasSharedLang[1]);
    }
  }
  assert.equal(siteLangVers.size, 1, `All pages must share one /site-lang.js?v= tag, found: ${[...siteLangVers].join(', ')}`);

  const siteLangJs = fs.readFileSync(new URL('site-lang.js', siteDir), 'utf8');
  assert.doesNotMatch(siteLangJs, /2026-12-23-v1/, 'site-lang.js must not contain stale Art. 77 v1 version');
  assert.doesNotMatch(siteLangJs, /Montreal proxy|DNS-Only|\bZDR\b/i, 'site-lang.js must stay plain-language without legacy proxy/ZDR jargon');
  for (const fnName of ['applyDocumentsPage', 'applyArt77Page', 'applyNotFoundPage']) {
    assert.ok(siteLangJs.includes(`function ${fnName}(`), `site-lang.js missing ${fnName}`);
  }

  const tableauJs = fs.readFileSync(new URL('tableau.js', siteDir), 'utf8');
  assert.doesNotMatch(tableauJs, /Montreal proxy|Proxy Montréal|DNS-Only|\bZDR\b/i, 'tableau.js must not overwrite plain-language AI labels with jargon');
  const statsJs = fs.readFileSync(new URL('statistiques.js', siteDir), 'utf8');
  assert.match(statsJs, /lastErrorKey/, 'statistiques.js must store error keys so lang toggles re-translate errors');
  assert.doesNotMatch(statsJs, /state\.lastError\s*=\s*copyFor\(\)/, 'statistiques.js must not freeze translated error text');
});

test('buildCqlDpaRequestDraft pre-fills pharmacy details, sanitizes headers, and generates FR/EN launchers', () => {
  const fr = buildCqlDpaRequestDraft({
    pharmacyName: 'Pharmacie Jean-Talon\r\nBcc: bad@example.invalid',
    pharmacistName: 'Dre Marie Tremblay',
    pharmacyAddress: '123 rue Jean-Talon Est, Montréal QC H2R 1W8',
    pharmacyPhone: '514-555-0100',
    pharmacyEmail: 'rx@pharmacie.example.ca',
    locale: 'fr',
  });
  assert.equal(fr.to, 'privacy@cql.ca');
  assert.equal(fr.cc, 'paul@cql.ca');
  assert.doesNotMatch(fr.subject, /[\r\n]/);
  assert.match(fr.subject, /Loi 25|LRSSS/);
  assert.match(fr.body, /Pharmacie Jean-Talon/);
  assert.match(fr.body, /Dre Marie Tremblay/);
  assert.match(fr.body, /514-555-0100/);
  assert.match(fr.body, /rx@pharmacie\.example\.ca/);
  assert.match(fr.body, /CA-BC/);
  assert.match(fr.mailtoHref(), /^mailto:privacy%40cql\.ca\?cc=paul%40cql\.ca&subject=/);
  assert.match(fr.outlookWebHref(), /^https:\/\/outlook\.office\.com\/mail\/deeplink\/compose\?/);
  assert.match(fr.gmailHref(), /^https:\/\/mail\.google\.com\/mail\/\?view=cm&fs=1/);

  const en = buildCqlDpaRequestDraft({
    pharmacyName: 'Demo Pharmacy',
    pharmacistName: 'Dr. Alex Roy',
    pharmacyEmail: 'invalid-email',
    locale: 'en',
  });
  assert.match(en.subject, /Quebec Law 25 \/ LRSSS/);
  assert.match(en.body, /Demo Pharmacy/);
  assert.match(en.body, /CQL account email: \[To complete\]/);
});

test('production mode state persists cleanly across browser, .pharmasoins bundle, and PharmacyVault without breaking 4-step checklist', async () => {
  const local = memoryStorage();
  const session = memoryStorage();
  const savedAt = '2026-12-24T19:00:00.000Z';
  saveBrowserByokConfig({
    cqlEnabled: true,
    cqlDpaSigned: true,
    cqlApiKey: 'cql-prod-key',
    productionModeEnabled: true,
    productionModeActivatedAt: savedAt,
    productionLawAck: true,
  }, local, session);
  const loaded = readBrowserByokConfig(local, session);
  assert.equal(loaded.cqlDpaSigned, true);
  assert.equal(loaded.productionModeEnabled, true);
  assert.equal(loaded.productionModeActivatedAt, savedAt);
  assert.equal(loaded.productionLawAck, true);

  const bundle = await exportEncryptedByokBundle(loaded, 'ClinicPass2026!');
  const restored = await importEncryptedByokBundle(JSON.stringify(bundle), 'ClinicPass2026!');
  assert.equal(restored.cqlDpaSigned, true);
  assert.equal(restored.productionModeEnabled, true);
  assert.equal(restored.productionModeActivatedAt, savedAt);
  assert.equal(restored.productionLawAck, true);

  clearBrowserByokKeys(local, session);
  const cleared = readBrowserByokConfig(local, session);
  assert.equal(cleared.cqlDpaSigned, false);
  assert.equal(cleared.productionModeEnabled, false);
  assert.equal(cleared.productionModeActivatedAt, '');
  assert.equal(cleared.productionLawAck, true);

  const store = createSharedMemoryStore();
  const modules = { crypto: vaultCrypto, metrics: clinicalMetrics, definitions: { fr: standaloneDefinition('fr') } };
  const adapter = new MemoryVaultAdapter(store, 'ProdStateVault');
  const { vault } = await PharmacyVault.create({
    adapter, pharmacy: { name: 'Pharmacie Production' }, passphrase: 'StrongPassword2026!', iterations: 310_000, modules, idleTimeoutMs: 0,
  });
  await vault.setByokConfig({
    cqlDpaSigned: true,
    productionModeEnabled: true,
    productionModeActivatedAt: savedAt,
    productionLawAck: true,
  });
  assert.equal(vault.getByokConfig().cqlDpaSigned, true);
  assert.equal(vault.getByokConfig().productionModeEnabled, true);
  assert.equal(vault.getComplianceChecklist().totalCount, 4);
  await vault.clearByokKeys();
  assert.equal(vault.getByokConfig().cqlDpaSigned, false);
  assert.equal(vault.getByokConfig().productionModeEnabled, false);
  assert.equal(vault.getByokConfig().productionLawAck, true);
  vault.lock('done');
});

test('tableau.html exposes Mode démo badge, sleek status tiles, self-contained 4-step wizard, mandatory CQL DPA, and collapsed kiosk', () => {
  const tableauHtml = fs.readFileSync(new URL('../site/tableau.html', import.meta.url), 'utf8');
  assert.match(tableauHtml, /<button type="button" id="workspace-mode-badge"[^>]*>Démo<\/button>/);
  for (const id of [
    'settings-tile-ai', 'settings-tile-sms', 'settings-tile-email',
    'settings-overview-ai', 'settings-overview-sms', 'settings-overview-email',
    'production-setup-card', 'production-wizard-open-btn', 'production-wizard-dialog',
    'production-activate-btn', 'prod-law-ack-check', 'prod-cql-draft-email-btn',
    'prod-cql-copy-req-btn', 'production-dpa-details',
    'wiz-pharmacy-name', 'wiz-pharmacy-save-btn', 'wiz-migrate-test-btn',
    'wiz-ai-choice-off', 'wiz-ai-choice-cql', 'wiz-ai-choice-local',
    'wiz-cql-dpa-signed', 'byok-cql-dpa-signed', 'ai-cql-active-panel',
    'ai-disabled-panel', 'ai-reasoning-field', 'vault-kiosk-details',
    'prod-print-pack-btn', 'demo-reminder-popup', 'info-tip-popover',
  ]) {
    assert.ok(tableauHtml.includes(`id="${id}"`), `tableau.html missing #${id}`);
  }
  assert.equal(tableauHtml.includes('id="prod-opt-offline-check"'), false, 'strict offline removed from onboarding wizard');
  assert.equal(tableauHtml.includes('id="byok-local-card"'), false, 'duplicate local AI card merged into #ai-self-hosted-fields');
  assert.equal(tableauHtml.includes('id="settings-tab-hours"'), false, 'Horaire tab merged into Pharmacie');
  assert.ok(tableauHtml.includes('class="info-tip-btn"'), 'tableau.html missing .info-tip-btn triggers');
});

test('ux11 audit invariants: readable wizard/SMS hover CSS, full EN parity, zero-intermediary docs, and scrubbed internal refs', () => {
  const intakeCss = fs.readFileSync(new URL('../site/intake.css', import.meta.url), 'utf8');
  const siteLangJs = fs.readFileSync(new URL('../site/site-lang.js', import.meta.url), 'utf8');
  const tableauJs = fs.readFileSync(new URL('../site/tableau.js', import.meta.url), 'utf8');
  const tableauHtml = fs.readFileSync(new URL('../site/tableau.html', import.meta.url), 'utf8');
  const srcEnt = fs.readFileSync(new URL('../docs/source-entitlement-resolution.md', import.meta.url), 'utf8');
  const runbook = fs.readFileSync(new URL('../docs/oracle-vps-cql-runbook.md', import.meta.url), 'utf8');
  const browserDoc = fs.readFileSync(new URL('../docs/browser-checks.md', import.meta.url), 'utf8');

  assert.match(intakeCss, /\.wiz-choice-btn\b[\s\S]*color:\s*var\(--ps-ink\)/);
  assert.match(intakeCss, /\.byok-provider-card:hover\s*\{[^}]*color:\s*var\(--ps-ink\)/);
  assert.match(intakeCss, /\.status\.is-error\b/);
  assert.match(siteLangJs, /\['prod-law-ack-text',/);
  assert.match(siteLangJs, /\['wiz-svg-canada-sub',\s*'Zero retention'\]/);
  assert.match(siteLangJs, /\['wiz-ai-opt-off-pill',\s*'1 click'\]/);
  assert.match(tableauJs, /Select user/);
  assert.match(tableauJs, /\/relay\/v1\/client-config/);
  assert.equal(tableauHtml.includes('id="wiz-sms-none-hint"'), false, 'duplicate Step 3 SMS hint removed');
  assert.doesNotMatch(srcEnt, /192\.168\.4\.199|\/root\/aipharmagent-cg/);
  assert.doesNotMatch(runbook, /pharmasoins-mcp\.service|127\.0\.0\.1:27133/);
  assert.doesNotMatch(browserDoc, /\/root\/\.openclaw|\/root\/\.cache/);
});

test('wizard Step 3 completion, Step 4 active Done button, and truthful workspace mode badge', () => {
  const tableauHtml = fs.readFileSync(new URL('../site/tableau.html', import.meta.url), 'utf8');
  const tableauJs = fs.readFileSync(new URL('../site/tableau.js', import.meta.url), 'utf8');
  const intakeCss = fs.readFileSync(new URL('../site/intake.css', import.meta.url), 'utf8');
  const siteLangJs = fs.readFileSync(new URL('../site/site-lang.js', import.meta.url), 'utf8');

  assert.ok(tableauHtml.includes('id="production-wizard-done"'), 'Step 4 footer must include #production-wizard-done');
  assert.match(siteLangJs, /\['production-wizard-done',\s*'Done'\]/);
  assert.match(intakeCss, /\.workspace-mode-badge\.is-active/);
  assert.doesNotMatch(tableauJs, /done\s*&&\s*sNum\s*!==\s*3/, 'Step 3 must be allowed to turn green when SMS or email is configured');
  assert.match(tableauJs, /stepDoneMap\s*=\s*\{\s*1:\s*vaultOk,\s*2:\s*aiOk,\s*3:\s*optionsConfigured,\s*4:\s*prodActive\s*\|\|\s*lawOk\s*\}/);
  assert.match(tableauJs, /Mode pharmacie actif/);
  assert.match(tableauJs, /label = en \? 'Live' : 'Actif'/);
  assert.match(tableauJs, /let label = en \? 'Demo' : 'Démo'/);
  assert.doesNotMatch(tableauHtml, /id="global-qr-open"|id="global-claim-open"/, 'duplicate topbar QR/Scan buttons removed');
  assert.match(tableauHtml, /id="schedule-print-btn"/);
  assert.match(tableauJs, /staff-avatar/);
});
