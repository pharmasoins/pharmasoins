// Phase 2 privacy invariants for the Montréal (Canada) Vertex AI route.
//
// Covers the six mandatory guarantees:
//   1. Region pinning to northamerica-northeast1 (no global / US fallback).
//   2. Model allowlist enforcement.
//   3. Zero-Data-Retention payload shape (no tools / grounding / caching / store).
//   4. PII firewall: outbound scrubbing, Layer 1 identifier separation and 5-year age bands.
//   5. Self-hosted OpenAI endpoint classification + browser-direct calls with no server relay.
//   6. RS256 service-account JWT, access-token cache, SSE EOF handling and 429/503 no-fallback.
import assert from 'node:assert/strict';
import {
  createPublicKey,
  createVerify,
  generateKeyPairSync,
} from 'node:crypto';
import { test } from 'node:test';

import {
  ALLOWED_VERTEX_MONTREAL_MODELS,
  VERTEX_DEFAULT_MODEL,
  VERTEX_HOST,
  VERTEX_REGION,
  buildVertexMontrealUrl,
  buildVertexPayload,
  extractSafeVertexErrorMeta,
  extractVertexText,
  invokeVertexMontreal,
  parseVertexSseStream,
} from '../clinical/shared/vertex-montreal-provider.mjs';
import { clearVertexTokenCacheForTests, getVertexAccessToken } from '../clinical/shared/vertex-auth.mjs';
import { computeClinicalReasoningEffort } from '../clinical/shared/ai-provider.mjs';
import {
  LOCAL_IDENTIFIER_FIELDS,
  ageToFiveYearBand,
  rehydrateLocalNote,
  scrubOutboundText,
  stripIdentifiersForInference,
} from '../clinical/shared/privacy-pipeline.mjs';
import {
  SELF_HOSTED_KEY_SESSION_KEY,
  SELF_HOSTED_STORAGE_KEY,
  callSelfHostedOpenAi,
  classifyEndpointUrl,
  clearSelfHostedApiKey,
  normalizeBaseUrl,
  readSelfHostedConfig,
  saveSelfHostedConfig,
  testSelfHostedConnection,
} from '../clinical/shared/self-hosted-openai-provider.mjs';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

// Ephemeral, in-memory RSA key pair: never a real service account, never persisted.
const { privateKey: TEST_PRIVATE_KEY, publicKey: TEST_PUBLIC_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const TEST_PROJECT_ID = 'pharmasoins-mtl';
const TEST_CLIENT_EMAIL = 'vertex-test@pharmasoins-test.iam.gserviceaccount.com';

function vertexEnv(overrides = {}) {
  return {
    VERTEX_PROJECT_ID: TEST_PROJECT_ID,
    GCP_CLIENT_EMAIL: TEST_CLIENT_EMAIL,
    GCP_PRIVATE_KEY: TEST_PRIVATE_KEY,
    VERTEX_MODEL_ID: VERTEX_DEFAULT_MODEL,
    ...overrides,
  };
}

/** Minimal in-memory Web Storage implementation (localStorage / sessionStorage stand-in). */
function makeStore(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
  };
}

function tokenOk() {
  return Response.json({ access_token: 'ya29.test-access-token', expires_in: 3600 });
}

function vertexModelJson(text, usage = {}) {
  return {
    candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 34, ...usage },
  };
}

/**
 * fetch mock that serves the OAuth token endpoint and records each generateContent call.
 * `handler` receives (url, init) for non-token requests.
 */
function vertexFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    if (target === 'https://oauth2.googleapis.com/token') return tokenOk();
    calls.push({ url: target, init, body: init?.body ? JSON.parse(init.body) : null });
    return handler(target, init);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

// ---------------------------------------------------------------------------
// Test 1 — Region pinning
// ---------------------------------------------------------------------------

test('1. buildVertexMontrealUrl pins every model to northamerica-northeast1', () => {
  assert.equal(VERTEX_REGION, 'northamerica-northeast1');
  assert.equal(VERTEX_HOST, 'https://northamerica-northeast1-aiplatform.googleapis.com');

  const url = buildVertexMontrealUrl('pharmasoins-mtl', 'gemini-3.8-flash');
  assert.equal(
    url,
    'https://northamerica-northeast1-aiplatform.googleapis.com/v1/projects/pharmasoins-mtl/locations/northamerica-northeast1/publishers/google/models/gemini-3.8-flash:generateContent',
  );
  assert.ok(url.includes('/publishers/google/models/gemini-3.8-flash:generateContent'), url);
  assert.doesNotMatch(url, /locations\/global/);
  assert.doesNotMatch(url, /us-central1/);
  assert.doesNotMatch(url, /generativelanguage\.googleapis\.com/);

  const streamUrl = buildVertexMontrealUrl('my-proj', 'gemini-3.8-flash', true);
  assert.ok(streamUrl.endsWith(':streamGenerateContent?alt=sse'), streamUrl);
  assert.ok(streamUrl.includes('/locations/northamerica-northeast1/'), streamUrl);
});

test('1. invokeVertexMontreal fails closed on a VERTEX_REGION override without any network call', async () => {
  for (const region of ['us-central1', 'global', 'europe-west4']) {
    let called = 0;
    const fetchImpl = async () => {
      called += 1;
      return Response.json(vertexModelJson('{"ok":true}'));
    };
    const result = await invokeVertexMontreal({
      env: vertexEnv({ VERTEX_REGION: region }),
      messages: [{ role: 'user', content: '{"ping":true}' }],
      fetchImpl,
    });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'VERTEX_REGION_MISMATCH');
    assert.equal(result.region, VERTEX_REGION);
    assert.equal(result.configured, false);
    assert.equal(result.retryable, false);
    assert.equal(called, 0, `no upstream call may happen for region ${region}`);
  }
});

// ---------------------------------------------------------------------------
// Test 2 — Model allowlist
// ---------------------------------------------------------------------------

test('2. buildVertexMontrealUrl accepts only the curated Montréal model allowlist', () => {
  const allowed = ['gemini-3.8-flash', 'gemini-3.5-flash'];
  assert.deepEqual(
    [...ALLOWED_VERTEX_MONTREAL_MODELS].sort(),
    [...allowed].sort(),
    'the allowlist must contain ONLY the verified Montréal models',
  );
  for (const model of allowed) {
    assert.ok(ALLOWED_VERTEX_MONTREAL_MODELS.has(model), `allowlist must contain ${model}`);
    const url = buildVertexMontrealUrl('my-proj', model);
    assert.ok(url.includes(`/models/${model}:generateContent`), url);
    assert.ok(url.includes('/locations/northamerica-northeast1/'), url);
  }
  assert.equal(VERTEX_DEFAULT_MODEL, 'gemini-3.8-flash');

  for (const model of ['gemini-3.8-pro', 'gemini-3-pro-preview', 'gemini-2.5-flash', 'gemini-3-flash', 'deepseek-v4.1-flash', 'gpt-4o', '']) {
    assert.throws(() => buildVertexMontrealUrl('my-proj', model), /not allowed|missing projectId/i, model);
  }
  assert.throws(() => buildVertexMontrealUrl('', 'gemini-3.8-flash'), /missing projectId/i);
});

// ---------------------------------------------------------------------------
// Test 3 — ZDR payload
// ---------------------------------------------------------------------------

test('3. buildVertexPayload emits a ZDR-shaped body with zero tools/grounding/caching/store keys', () => {
  const payload = buildVertexPayload({
    systemInstruction: 'sys',
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'hi' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      ],
    }],
    tools: ['bad'],
    googleSearch: {},
    store: true,
    cachedContent: 'bad',
  });

  assert.ok(Array.isArray(payload.contents) && payload.contents.length === 1, 'contents present');
  assert.equal(payload.contents[0].role, 'user');
  assert.deepEqual(payload.contents[0].parts[0], { text: 'hi' });
  assert.deepEqual(payload.contents[0].parts[1], { inlineData: { mimeType: 'image/png', data: 'AAAA' } });
  assert.ok(payload.generationConfig && typeof payload.generationConfig === 'object', 'generationConfig present');
  assert.equal(payload.systemInstruction.parts[0].text, 'sys');

  const serialized = JSON.stringify(payload);
  for (const forbidden of ['tools', 'googleSearch', 'googleSearchRetrieval', 'googleMaps', 'cachedContent', 'store']) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(payload, forbidden) || serialized.includes(`"${forbidden}"`),
      false,
      `ZDR payload must not carry ${forbidden}`,
    );
  }
  assert.equal(serialized.includes('inlineData'), true);
});

test('3. buildVertexPayload emits thinkingLevel only (MEDIUM default, HIGH/LOW override, MINIMAL rejected)', () => {
  const defaults = buildVertexPayload({ promptText: 'Analyse ce cas.' });
  assert.deepEqual(defaults.generationConfig.thinkingConfig, { thinkingLevel: 'MEDIUM', includeThoughts: false });
  assert.equal('thinkingBudget' in defaults.generationConfig.thinkingConfig, false, 'thinkingBudget must never be sent alongside thinkingLevel');
  assert.equal(defaults.generationConfig.thinkingConfig.thinkingBudget, undefined);

  const high = buildVertexPayload({ promptText: 'Analyse ce cas.', thinkingLevel: 'HIGH' });
  assert.deepEqual(high.generationConfig.thinkingConfig, { thinkingLevel: 'HIGH', includeThoughts: false });
  assert.equal(high.generationConfig.thinkingConfig.thinkingBudget, undefined);

  const low = buildVertexPayload({ promptText: 'Analyse ce cas.', thinkingLevel: 'LOW' });
  assert.deepEqual(low.generationConfig.thinkingConfig, { thinkingLevel: 'LOW', includeThoughts: false });
  assert.equal(low.generationConfig.thinkingConfig.thinkingBudget, undefined);

  // gemini-3.8-flash rejects MINIMAL with HTTP 400: fail closed before any payload is built.
  assert.throws(() => buildVertexPayload({ promptText: 'Analyse ce cas.', thinkingLevel: 'MINIMAL' }), /thinkingLevel/i);
});

test('3. invokeVertexMontreal fails closed on an unsupported thinkingLevel without any network call', async () => {
  clearVertexTokenCacheForTests();
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return Response.json(vertexModelJson('{"ok":true}'));
  };
  const result = await invokeVertexMontreal({
    env: vertexEnv(),
    messages: [{ role: 'user', content: '{"ping":true}' }],
    thinkingLevel: 'MINIMAL',
    fetchImpl,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.equal(result.error, 'VERTEX_THINKING_LEVEL_INVALID');
  assert.equal(result.retryable, false);
  assert.equal(called, 0, 'no OAuth or model call may happen for an invalid thinkingLevel');
  clearVertexTokenCacheForTests();
});

test('3. buildVertexPayload keeps promptText, assistant turns and bounded generation defaults', () => {
  const prompt = buildVertexPayload({ promptText: 'Analyse ce cas.', temperature: 0.4, maxOutputTokens: 512 });
  assert.deepEqual(prompt.contents, [{ role: 'user', parts: [{ text: 'Analyse ce cas.' }] }]);
  assert.equal(prompt.generationConfig.temperature, 0.4);
  assert.equal(prompt.generationConfig.maxOutputTokens, 512);

  const convo = buildVertexPayload({
    messages: [
      { role: 'system', content: 'Règles locales' },
      { role: 'user', content: 'Bonjour' },
      { role: 'assistant', content: 'Bonjour, comment puis-je aider ?' },
      { role: 'user', content: 'Suite' },
    ],
  });
  assert.equal(convo.systemInstruction.parts[0].text, 'Règles locales');
  assert.deepEqual(convo.contents.map((turn) => turn.role), ['user', 'model', 'user']);

  const empty = buildVertexPayload({});
  assert.deepEqual(empty.contents, [{ role: 'user', parts: [{ text: '{}' }] }]);
  assert.equal(empty.generationConfig.temperature, 0.2);
  assert.equal(empty.generationConfig.maxOutputTokens, 2048);
});

// ---------------------------------------------------------------------------
// Test 4 — PII firewall & Layer 1 separation
// ---------------------------------------------------------------------------

const PATIENT_TEXT = [
  'Marie-Ève Tremblay (marie-eve) NAM TREM85541201,',
  'téléphone 514-555-0192, courriel marie.tremblay@exemple.qc.ca,',
  'code postal H2X 1Y4, DDN 1985-04-12,',
  '450 rue Sainte-Catherine Ouest.',
  'HTA 152/94 sous irbesartan 150 mg, DFGe 65.',
].join(' ');

const PATIENT_IDENTIFIERS = [
  'Marie-Ève Tremblay',
  'marie-eve',
  'TREM85541201',
  '514-555-0192',
  'marie.tremblay@exemple.qc.ca',
  'H2X 1Y4',
  '1985-04-12',
  '450 rue Sainte-Catherine Ouest',
];

test('4. scrubOutboundText removes all seven direct identifiers and preserves clinical values', () => {
  const { scrubbedText, redactionCount } = scrubOutboundText(PATIENT_TEXT, PATIENT_IDENTIFIERS);

  for (const identifier of PATIENT_IDENTIFIERS) {
    assert.equal(
      scrubbedText.toLowerCase().includes(identifier.toLowerCase()),
      false,
      `outbound text still contains ${identifier}`,
    );
  }
  assert.ok(redactionCount >= 7, `expected >= 7 redactions, got ${redactionCount}`);
  assert.match(scrubbedText, /\[REDACTED(?:_[A-Z]+)?\]/);

  // Clinical content survives untouched.
  assert.ok(scrubbedText.includes('HTA 152/94'), scrubbedText);
  assert.ok(scrubbedText.includes('irbesartan 150 mg'), scrubbedText);
  assert.ok(scrubbedText.includes('DFGe 65'), scrubbedText);
});

test('4. scrubOutboundText redacts NAM/phone/email/postal/DOB patterns without a known-identifier hint', () => {
  const { scrubbedText, redactionCount } = scrubOutboundText(
    'NAM TREM 8554 1201, 514.555.0192, courriel test@exemple.qc.ca, H2X-1Y4, né le 1985/04/12, HTA 152/94.',
  );
  assert.doesNotMatch(scrubbedText, /TREM\s?8554/i);
  assert.doesNotMatch(scrubbedText, /514\.555\.0192/);
  assert.doesNotMatch(scrubbedText, /test@exemple\.qc\.ca/);
  assert.doesNotMatch(scrubbedText, /H2X-1Y4/);
  assert.doesNotMatch(scrubbedText, /1985\/04\/12/);
  assert.ok(redactionCount >= 5, `expected >= 5 redactions, got ${redactionCount}`);
  assert.match(scrubbedText, /\[REDACTED_NAM\]/);
  assert.match(scrubbedText, /\[REDACTED_EMAIL\]/);
  assert.match(scrubbedText, /\[REDACTED_PHONE\]/);
  assert.match(scrubbedText, /\[REDACTED_POSTAL\]/);
  assert.match(scrubbedText, /\[REDACTED_DATE\]/);
  assert.match(scrubbedText, /HTA 152\/94/);
});

test('4. stripIdentifiersForInference drops every local identifier, keeps them local and adds a 5-year age band', () => {
  const state = {
    identity: {
      firstName: 'Marie-Ève',
      lastName: 'Tremblay',
      fullName: 'Marie-Ève Tremblay',
      nam: 'TREM85541201',
      dob: '1985-04-12',
      phone: '514-555-0192',
      email: 'marie.tremblay@exemple.qc.ca',
      address: '450 rue Sainte-Catherine Ouest',
      postalCode: 'H2X 1Y4',
      prescriberName: 'Dre Hélène Côté',
      clinicName: 'Clinique Sainte-Catherine',
    },
    ageYears: 41,
    motif: 'HTA 152/94 sous irbesartan 150 mg',
    notes: 'Contacter Marie-Ève Tremblay au 514-555-0192.',
    labs: [{ name: 'DFGe', value: 65 }],
  };

  const { sanitizedPayload, localIdentifiers, ageBand } = stripIdentifiersForInference(state);
  const serialized = JSON.stringify(sanitizedPayload);

  for (const field of LOCAL_IDENTIFIER_FIELDS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(sanitizedPayload.identity, field),
      false,
      `identity.${field} must be stripped from the inference payload`,
    );
  }
  for (const leaked of ['Marie-Ève', 'Tremblay', 'TREM85541201', '514-555-0192', 'marie.tremblay@exemple.qc.ca', 'H2X 1Y4', '450 rue Sainte-Catherine Ouest', '1985-04-12', 'Hélène Côté']) {
    assert.equal(serialized.includes(leaked), false, `payload leaked ${leaked}`);
  }

  assert.match(sanitizedPayload.ageBand, /^\d+-\d+\s+ans$|^85\+\s+ans$/);
  assert.equal(sanitizedPayload.dateOfBirth, undefined);
  assert.equal(sanitizedPayload.dob, undefined);
  assert.equal(ageBand, '40-44 ans');
  assert.ok(sanitizedPayload.motif.includes('HTA 152/94'));

  // Identifiers are preserved locally (never sent) so the note can be rehydrated on-device.
  assert.equal(localIdentifiers.fullName, 'Marie-Ève Tremblay');
  assert.equal(localIdentifiers.nam, 'TREM85541201');
  assert.equal(localIdentifiers.phone, '514-555-0192');
  assert.equal(localIdentifiers.postalCode, 'H2X 1Y4');

  const scrubbedBody = sanitizedPayload.motif;
  const rehydrated = rehydrateLocalNote(scrubbedBody, localIdentifiers);
  assert.match(rehydrated, /^Patient: Marie-Ève Tremblay/);
  assert.ok(rehydrated.includes('DDN: 1985-04-12'));
  assert.ok(rehydrated.includes('NAM: TREM85541201'));
  assert.ok(rehydrated.includes('Téléphone: 514-555-0192'));
  assert.ok(rehydrated.endsWith(scrubbedBody), 'rehydration must not mutate the scrubbed body');
  assert.equal(sanitizedPayload.motif, scrubbedBody, 'sanitized payload must stay untouched');
});

test('4. ageToFiveYearBand and computeClinicalReasoningEffort agree on 5-year cohorts', () => {
  assert.equal(ageToFiveYearBand(2), '0-4 ans');
  assert.equal(ageToFiveYearBand(87), '85+ ans');
  assert.equal(ageToFiveYearBand('1985-04-12'), '40-44 ans');
  assert.equal(ageToFiveYearBand(''), '');
  assert.equal(ageToFiveYearBand('1960-00-00'), '');

  assert.equal(computeClinicalReasoningEffort({ scrubbed: { ageBand: '80-84 ans' } }).effort, 'high');
  assert.equal(computeClinicalReasoningEffort({ scrubbed: { ageBand: '0-4 ans' } }).effort, 'high');
  assert.equal(computeClinicalReasoningEffort({ task: 'translate', scrubbed: { ageBand: '80-84 ans' } }).effort, 'low');
  assert.equal(computeClinicalReasoningEffort({ scrubbed: { ageBand: '35-39 ans' }, motif: 'Toux légère' }).effort, 'low');
});

test('4. scrubOutboundText handles 2-letter known names safely while keeping French/clinical 2-letter words intact', () => {
  const twoLetterCase = stripIdentifiersForInference({
    identity: { firstName: 'Li', lastName: 'Ma' },
    motif: 'Li Ma consulte pour toux. Li a de la fièvre le soir et prend 5 mL de sirop.',
  });
  assert.doesNotMatch(twoLetterCase.sanitizedPayload.motif, /\bLi\b|\bMa\b/);
  assert.ok(twoLetterCase.sanitizedPayload.motif.includes('la fièvre le soir'));
  assert.ok(twoLetterCase.sanitizedPayload.motif.includes('5 mL de sirop'));

  const stopWordName = stripIdentifiersForInference({
    identity: { firstName: 'An', lastName: 'Le' },
    notes: 'Patient: An Le. Dr Le recommande un suivi pour 1 an et la toux s’est améliorée.',
  });
  assert.doesNotMatch(stopWordName.sanitizedPayload.notes, /An Le|\bDr Le\b/);
  assert.ok(stopWordName.sanitizedPayload.notes.includes('pour 1 an'));
  assert.ok(stopWordName.sanitizedPayload.notes.includes('la toux'));
});

test('4. scrubOutboundText catches unlisted free-text person names and written DOBs without clinical false positives', () => {
  const unlisted = scrubOutboundText(
    'Vu par Dre Sophie Gagnon et Dr J.-P. Li. Mon fils Léo Tremblay a de la fièvre. Je m’appelle Marc-Antoine Bélanger, rappeler Julie Roy. Alice Li prend du Synthroid 50 mcg, née le 12 avril 1985.',
  );
  for (const leaked of ['Sophie', 'Gagnon', 'J.-P.', 'Léo', 'Tremblay', 'Marc-Antoine', 'Bélanger', 'Julie', 'Roy', 'Alice', '12 avril 1985']) {
    assert.equal(unlisted.scrubbedText.includes(leaked), false, `unlisted free-text leaked: ${leaked} in ${unlisted.scrubbedText}`);
  }
  assert.doesNotMatch(unlisted.scrubbedText, /\bLi\b/);
  assert.match(unlisted.scrubbedText, /\[REDACTED_NAME\]/);
  assert.match(unlisted.scrubbedText, /\[REDACTED_DATE\]/);
  assert.ok(unlisted.scrubbedText.includes('Synthroid 50 mcg'));
  assert.ok(unlisted.scrubbedText.includes('a de la fièvre'));

  const clinicalText = 'Patient : Douleur thoracique, HTA 152/94, MPOC, DFGe 65, M. pneumoniae traité par Azithromycine, Maladie de Crohn, Syndrome de Raynaud, Hôpital Sainte-Justine, Tylenol 500 mg depuis Mardi.';
  const clean = scrubOutboundText(clinicalText);
  assert.equal(clean.scrubbedText, clinicalText);
  assert.equal(clean.redactionCount, 0);
});

// ---------------------------------------------------------------------------
// Test 5 — Endpoint classifier & browser-direct self-hosted provider
// ---------------------------------------------------------------------------

test('5. classifyEndpointUrl separates local / lan / public / blocked endpoints', () => {
  const cases = [
    ['http://localhost:11434/v1', 'local'],
    ['http://127.0.0.1:8080/v1', 'local'],
    ['http://192.168.1.50:11434/v1', 'lan'],
    ['http://10.0.0.25:8000/v1', 'lan'],
    ['http://ai.example.com/v1', 'blocked'],
    ['https://ai.mypharmacy.ca/v1', 'public'],
    ['https://opencode.ai/zen/v1', 'blocked'],
    ['https://api.deepseek.com/v1', 'blocked'],
  ];
  for (const [url, expected] of cases) {
    assert.equal(classifyEndpointUrl(url), expected, url);
  }
  assert.equal(normalizeBaseUrl('http://127.0.0.1:11434/v1/chat/completions'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeBaseUrl('https://ai.mypharmacy.ca/v1/'), 'https://ai.mypharmacy.ca/v1');
});

test('5. callSelfHostedOpenAi fails closed on blocked hosts and unconfirmed public hosts', async () => {
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  };

  const blocked = await callSelfHostedOpenAi({
    config: { baseUrl: 'http://ai.example.com/v1', model: 'llama3.2' },
    promptText: 'Bonjour',
    fetchImpl,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'BLOCKED_HOST');
  assert.equal(blocked.classification, 'blocked');

  const publicUnconfirmed = await callSelfHostedOpenAi({
    config: { baseUrl: 'https://ai.mypharmacy.ca/v1', model: 'llama3.2' },
    promptText: 'Bonjour',
    fetchImpl,
  });
  assert.equal(publicUnconfirmed.ok, false);
  assert.equal(publicUnconfirmed.error, 'PUBLIC_HOST_DPA_REQUIRED');
  assert.equal(publicUnconfirmed.classification, 'public');
  assert.equal(called, 0, 'no prompt may leave the browser for blocked/unconfirmed hosts');

  const blockedOpenCode = await callSelfHostedOpenAi({
    config: { baseUrl: 'https://opencode.ai/zen/v1', model: 'deepseek-v4.1-flash' },
    promptText: 'Bonjour',
    fetchImpl,
  });
  assert.equal(blockedOpenCode.error, 'BLOCKED_HOST');
});

test('5. callSelfHostedOpenAi posts directly to a local server and to a DPA-confirmed public host', async () => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), headers: new Headers(init.headers || {}), body: JSON.parse(init.body) });
    return Response.json({
      model: 'llama3.2',
      choices: [{ message: { content: '{"ok":true}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
  };

  const local = await callSelfHostedOpenAi({
    config: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2' },
    systemInstruction: 'Retourne du JSON.',
    promptText: '{"ping":true}',
    fetchImpl,
  });
  assert.equal(local.ok, true);
  assert.equal(local.classification, 'local');
  assert.equal(local.model, 'llama3.2');
  assert.deepEqual(local.data, { ok: true });
  assert.equal(seen[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(seen[0].body.model, 'llama3.2');
  assert.equal(seen[0].body.response_format.type, 'json_object');
  assert.deepEqual(seen[0].body.messages.map((m) => m.role), ['system', 'user']);

  const publicOk = await callSelfHostedOpenAi({
    config: {
      baseUrl: 'https://ai.mypharmacy.ca/v1',
      model: 'llama3.2',
      publicHostDpaConfirmed: true,
      apiKey: 'sk-local-test-key',
    },
    promptText: '{"ping":true}',
    fetchImpl,
  });
  assert.equal(publicOk.ok, true);
  assert.equal(publicOk.classification, 'public');
  assert.equal(seen[1].headers.get('authorization'), 'Bearer sk-local-test-key');
});

test('5. testSelfHostedConnection reports an Ollama CORS hint on network failure', async () => {
  const networkFailure = await testSelfHostedConnection(
    { baseUrl: 'http://127.0.0.1:11434/v1' },
    { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } },
  );
  assert.equal(networkFailure.ok, false);
  assert.match(networkFailure.corsHint, /OLLAMA_ORIGINS=https:\/\/pharmasoins\.ca/);

  const okProbe = await testSelfHostedConnection(
    { baseUrl: 'http://127.0.0.1:11434/v1' },
    { fetchImpl: async () => Response.json({ data: [{ id: 'llama3.2' }] }) },
  );
  assert.equal(okProbe.ok, true);
  assert.deepEqual(okProbe.models, ['llama3.2']);
  assert.equal(okProbe.corsHint, '');

  const blockedProbe = await testSelfHostedConnection(
    { baseUrl: 'https://opencode.ai/zen/v1' },
    { fetchImpl: async () => { throw new Error('must not run'); } },
  );
  assert.equal(blockedProbe.ok, false);
  assert.equal(blockedProbe.classification, 'blocked');
});

test('5. saveSelfHostedConfig keeps the API key out of localStorage and clearSelfHostedApiKey wipes it', () => {
  const localStore = makeStore();
  const sessionStore = makeStore();

  const saved = saveSelfHostedConfig({
    mode: 'self-hosted-openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
    apiKey: 'sk-browser-only-secret',
  }, localStore, sessionStore);

  assert.equal(saved.apiKey, 'sk-browser-only-secret');
  const persistedRaw = localStore.getItem(SELF_HOSTED_STORAGE_KEY);
  assert.ok(persistedRaw, 'non-secret config is persisted in localStorage');
  const persisted = JSON.parse(persistedRaw);
  assert.deepEqual(persisted, {
    mode: 'self-hosted-openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
    publicHostDpaConfirmed: false,
  });
  assert.equal(persistedRaw.includes('sk-browser-only-secret'), false, 'API key must never reach localStorage');
  assert.equal(localStore.getItem(SELF_HOSTED_KEY_SESSION_KEY), null);
  assert.equal(sessionStore.getItem(SELF_HOSTED_KEY_SESSION_KEY), 'sk-browser-only-secret');

  const readBack = readSelfHostedConfig(localStore, sessionStore);
  assert.equal(readBack.mode, 'self-hosted-openai');
  assert.equal(readBack.model, 'llama3.2');
  assert.equal(readBack.apiKey, 'sk-browser-only-secret');

  clearSelfHostedApiKey(sessionStore);
  assert.equal(sessionStore.getItem(SELF_HOSTED_KEY_SESSION_KEY), null);
  assert.equal(readSelfHostedConfig(localStore, sessionStore).apiKey, '');
  assert.ok(localStore.getItem(SELF_HOSTED_STORAGE_KEY), 'clearing the key keeps the non-secret preferences');

  // An empty key on save must also drop any previously stored key.
  saveSelfHostedConfig({ mode: 'self-hosted-openai', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', apiKey: 'sk-second' }, localStore, sessionStore);
  assert.equal(sessionStore.getItem(SELF_HOSTED_KEY_SESSION_KEY), 'sk-second');
  saveSelfHostedConfig({ mode: 'self-hosted-openai', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', apiKey: '' }, localStore, sessionStore);
  assert.equal(sessionStore.getItem(SELF_HOSTED_KEY_SESSION_KEY), null);

  // Disabled mode persists without keeping a baseUrl/model/key.
  const disabled = saveSelfHostedConfig({ mode: 'disabled' }, localStore, sessionStore);
  assert.equal(disabled.mode, 'disabled');
  assert.equal(readSelfHostedConfig(localStore, sessionStore).mode, 'disabled');
});

// ---------------------------------------------------------------------------
// Test 6 — Vertex auth RS256 JWT, token cache, SSE EOF & 429/503 no-fallback
// ---------------------------------------------------------------------------

function decodeJwtSegment(segment) {
  return JSON.parse(Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
}

test('6. getVertexAccessToken signs a verifiable RS256 JWT and caches the access token', async () => {
  clearVertexTokenCacheForTests();
  const fetchCalls = [];
  const fetchImpl = async (url, init = {}) => {
    fetchCalls.push({ url: String(url), init });
    return tokenOk();
  };

  const token = await getVertexAccessToken(
    { projectId: TEST_PROJECT_ID, clientEmail: TEST_CLIENT_EMAIL, privateKey: TEST_PRIVATE_KEY },
    { fetchImpl },
  );
  assert.equal(token, 'ya29.test-access-token');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'https://oauth2.googleapis.com/token');
  assert.equal(fetchCalls[0].init.method, 'POST');
  assert.match(String(fetchCalls[0].init.headers['content-type']), /application\/x-www-form-urlencoded/);

  const form = new URLSearchParams(String(fetchCalls[0].init.body));
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const assertion = form.get('assertion');
  assert.ok(assertion, 'assertion must be present');

  const [headerSegment, payloadSegment, signatureSegment] = assertion.split('.');
  assert.ok(headerSegment && payloadSegment && signatureSegment, 'JWT must have three segments');
  assert.deepEqual(decodeJwtSegment(headerSegment), { alg: 'RS256', typ: 'JWT' });
  const claims = decodeJwtSegment(payloadSegment);
  assert.equal(claims.iss, TEST_CLIENT_EMAIL);
  assert.equal(claims.aud, 'https://oauth2.googleapis.com/token');
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/cloud-platform');
  assert.ok(claims.exp > claims.iat, 'exp must be after iat');

  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${headerSegment}.${payloadSegment}`);
  verifier.end();
  const signature = Buffer.from(signatureSegment.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.equal(verifier.verify(createPublicKey(TEST_PUBLIC_KEY), signature), true, 'RS256 signature must verify');

  // Second call is served from the cache: no extra token request.
  const cached = await getVertexAccessToken(
    { projectId: TEST_PROJECT_ID, clientEmail: TEST_CLIENT_EMAIL, privateKey: TEST_PRIVATE_KEY },
    { fetchImpl },
  );
  assert.equal(cached, 'ya29.test-access-token');
  assert.equal(fetchCalls.length, 1, 'second call must hit the in-memory cache');

  // The test hook clears the cache so the next call re-signs.
  clearVertexTokenCacheForTests();
  await getVertexAccessToken(
    { projectId: TEST_PROJECT_ID, clientEmail: TEST_CLIENT_EMAIL, privateKey: TEST_PRIVATE_KEY },
    { fetchImpl },
  );
  assert.equal(fetchCalls.length, 2, 'cleared cache must force a new token exchange');
  clearVertexTokenCacheForTests();
});

test('6. parseVertexSseStream parses multi-chunk SSE at EOF without data: [DONE] and drops thought parts', async () => {
  const chunks = [
    ': keepalive\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"Réponse "},{"text":"interne.","thought":true}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"hidden chain of thought","thought":true}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"clinique "}]}}]}\n\ndata: {"candidates":[{"content":{"parts":[{"text":"complète."}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":" Fin."}]}}]}\n',
  ];
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });

  const deltas = [];
  const accumulated = await parseVertexSseStream(stream, (delta) => deltas.push(delta));
  assert.equal(accumulated, 'Réponse clinique complète. Fin.');
  assert.equal(accumulated.includes('interne'), false, 'thought: true parts must never reach the answer');
  assert.equal(accumulated.includes('hidden chain of thought'), false, 'thought-only chunks must never emit text');
  assert.deepEqual(deltas, ['Réponse ', 'clinique ', 'complète.', ' Fin.']);

  // An empty / malformed stream resolves to an empty answer without throwing.
  const emptyStream = new ReadableStream({ start(controller) { controller.close(); } });
  assert.equal(await parseVertexSseStream(emptyStream), '');
  assert.equal(await parseVertexSseStream(null), '');
});

test('6. extractVertexText strips thought parts, including thought-only candidates, and reports usage', () => {
  const mixed = extractVertexText({
    candidates: [{ content: { parts: [{ text: 'réflexion', thought: true }, { text: '{"ok":true}' }] } }],
    usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 22 },
  });
  assert.equal(mixed.text, '{"ok":true}');
  assert.equal(mixed.promptTokenCount, 11);
  assert.equal(mixed.candidatesTokenCount, 22);

  // A candidate that only carries thinking parts must never leak the chain of thought.
  const thoughtOnly = extractVertexText({
    candidates: [{
      content: {
        parts: [
          { text: 'réflexion interne', thought: true },
          { text: 'suite du raisonnement', thought: true },
        ],
      },
    }],
    usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 9 },
  });
  assert.equal(thoughtOnly.text, '');
  assert.equal(thoughtOnly.text.includes('réflexion'), false);
  assert.equal(thoughtOnly.promptTokenCount, 4);
  assert.equal(thoughtOnly.candidatesTokenCount, 9);
});

test('6. invokeVertexMontreal maps upstream 429 to VERTEX_MONTREAL_UNAVAILABLE with zero fallback', async () => {
  clearVertexTokenCacheForTests();
  const fetchImpl = vertexFetch(async () => new Response('{"error":{"code":429}}', { status: 429 }));

  const result = await invokeVertexMontreal({
    env: vertexEnv(),
    messages: [{ role: 'user', content: '{"ping":true}' }],
    fetchImpl,
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 429);
  assert.equal(result.error, 'VERTEX_MONTREAL_UNAVAILABLE');
  assert.equal(result.region, 'northamerica-northeast1');
  assert.equal(result.retryable, true);
  assert.equal(fetchImpl.calls.length, 1, 'exactly one upstream model call: no cross-provider or cross-region fallback');
  assert.ok(fetchImpl.calls[0].url.startsWith(`${VERTEX_HOST}/v1/projects/${TEST_PROJECT_ID}/locations/${VERTEX_REGION}/`));
  clearVertexTokenCacheForTests();
});

test('6. invokeVertexMontreal maps upstream 500/503 to a retryable 503 with no fallback', async () => {
  clearVertexTokenCacheForTests();
  for (const upstreamStatus of [500, 503]) {
    const fetchImpl = vertexFetch(async () => new Response('{"error":{"code":503}}', { status: upstreamStatus }));
    const result = await invokeVertexMontreal({
      env: vertexEnv(),
      messages: [{ role: 'user', content: '{"ping":true}' }],
      fetchImpl,
    });
    assert.equal(result.ok, false, `upstream ${upstreamStatus}`);
    assert.equal(result.status, 503, `upstream ${upstreamStatus}`);
    assert.equal(result.error, 'VERTEX_MONTREAL_UNAVAILABLE');
    assert.equal(result.retryable, true);
    assert.equal(result.region, 'northamerica-northeast1');
    assert.equal(fetchImpl.calls.length, 1, `upstream ${upstreamStatus}: exactly one model call`);
  }
  clearVertexTokenCacheForTests();
});

test('6. invokeVertexMontreal returns the Montréal answer and zero-secret metadata on success', async () => {
  clearVertexTokenCacheForTests();
  const fetchImpl = vertexFetch(async () => Response.json(vertexModelJson('{"ok":true}', { promptTokenCount: 7, candidatesTokenCount: 3 })));

  const result = await invokeVertexMontreal({
    env: vertexEnv(),
    systemInstruction: 'Retourne du JSON strict.',
    messages: [{ role: 'user', content: '{"ping":true}' }],
    fetchImpl,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.text, '{"ok":true}');
  assert.equal(result.region, VERTEX_REGION);
  assert.equal(result.model, 'gemini-3.8-flash');
  assert.equal(result.tokenUsage.promptTokenCount, 7);
  assert.equal(result.meta.provider, 'vertex-montreal');
  assert.equal(result.meta.region, VERTEX_REGION);
  assert.equal(JSON.stringify(result).includes('ya29.test-access-token'), false, 'access token must never be echoed');
  assert.equal(JSON.stringify(result).includes('PRIVATE KEY'), false);
  assert.equal(fetchImpl.calls.length, 1);
  clearVertexTokenCacheForTests();
});

test('6. invokeVertexMontreal fails closed when the region is pinned elsewhere or credentials are missing', async () => {
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return Response.json(vertexModelJson('{"ok":true}'));
  };

  const mismatch = await invokeVertexMontreal({ env: vertexEnv({ VERTEX_REGION: 'us-central1' }), messages: [], fetchImpl });
  assert.equal(mismatch.error, 'VERTEX_REGION_MISMATCH');
  assert.equal(mismatch.retryable, false);

  const unconfigured = await invokeVertexMontreal({ env: {}, messages: [], fetchImpl });
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.ok, false);

  const badModel = await invokeVertexMontreal({
    env: vertexEnv(),
    modelId: 'gpt-4o',
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl,
  });
  assert.equal(badModel.ok, false);
  assert.equal(badModel.status, 400);
  assert.equal(badModel.error, 'VERTEX_MODEL_INVALID');
  assert.equal(badModel.retryable, false);

  assert.equal(called, 0, 'no upstream call for mismatched region, missing credentials or invalid model');
  clearVertexTokenCacheForTests();
});

test('6. extractSafeVertexErrorMeta extracts structured tokens without echoing arbitrary clinical text', () => {
  const unknown = extractSafeVertexErrorMeta(400, JSON.stringify({
    error: {
      code: 400,
      status: 'INVALID_ARGUMENT',
      message: 'Invalid JSON payload received. Unknown name "thinkingLevel" at \'generation_config.thinking_config\': patient TremblayJean SECRET_XYZ.',
      details: [{
        reason: 'INVALID_FIELD',
        fieldViolations: [{ field: 'generationConfig.thinkingConfig.thinkingLevel', description: 'sensitive text' }],
      }],
    },
  }));
  assert.deepEqual(unknown, {
    googleCode: 400,
    googleStatus: 'INVALID_ARGUMENT',
    googleReasons: ['INVALID_FIELD'],
    fieldViolations: ['generationConfig.thinkingConfig.thinkingLevel'],
    schemaHint: 'unknown_field:thinkingLevel',
  });
  assert.equal(JSON.stringify(unknown).includes('TremblayJean'), false);
  assert.equal(JSON.stringify(unknown).includes('SECRET_XYZ'), false);

  const denied = extractSafeVertexErrorMeta(403, JSON.stringify({
    error: {
      code: 403,
      status: 'PERMISSION_DENIED',
      message: "Permission 'aiplatform.endpoints.predict' denied on resource '//aiplatform.googleapis.com/projects/pharmasoins-mtl'.",
      details: [{ reason: 'IAM_PERMISSION_DENIED' }],
    },
  }));
  assert.equal(denied.googleStatus, 'PERMISSION_DENIED');
  assert.deepEqual(denied.googleReasons, ['IAM_PERMISSION_DENIED']);
  assert.equal(denied.schemaHint, 'denied_permission:aiplatform.endpoints.predict');

  const notFound = extractSafeVertexErrorMeta(404, JSON.stringify({
    error: {
      code: 404,
      status: 'NOT_FOUND',
      message: 'Publisher Model `projects/pharmasoins-mtl/locations/northamerica-northeast1/publishers/google/models/gemini-3.8-flash` was not found or your project does not have access to it.',
    },
  }));
  assert.equal(notFound.googleStatus, 'NOT_FOUND');
  assert.equal(notFound.schemaHint, 'model_or_resource_not_found');
});
