// Privacy firewall, 5-year age band, local identifier separation, and browser-direct
// self-hosted OpenAI endpoint invariants (formerly paired with the retired Vertex AI suite).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { computeClinicalReasoningEffort } from '../clinical/shared/ai-provider.mjs';
import {
  LOCAL_IDENTIFIER_FIELDS,
  ageToFiveYearBand,
  rehydrateLocalNote,
  scrubOutboundText,
  stripIdentifiersForInference,
} from '../clinical/shared/privacy-pipeline.mjs';
import {
  PROVIDER_MODES,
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

function makeStore(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
  };
}

const PATIENT_TEXT =
  'Marie-Ève Tremblay (NAM TREM85541201, née le 1985-04-12), tél 514-555-0192, '
  + 'courriel marie.tremblay@exemple.qc.ca, 450 rue Sainte-Catherine Ouest H2X 1Y4 : '
  + 'HTA 152/94 sous irbesartan 150 mg DIE, DFGe 65.';

const PATIENT_IDENTIFIERS = [
  'Marie-Ève',
  'Tremblay',
  'TREM85541201',
  '514-555-0192',
  'marie.tremblay@exemple.qc.ca',
  'H2X 1Y4',
  '1985-04-12',
  '450 rue Sainte-Catherine Ouest',
];

test('1. scrubOutboundText removes all seven direct identifiers and preserves clinical values', () => {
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

test('2. scrubOutboundText redacts NAM/phone/email/postal/DOB patterns without a known-identifier hint', () => {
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

test('3. stripIdentifiersForInference drops every local identifier, keeps them local and adds a 5-year age band', () => {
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

test('5. scrubOutboundText handles 2-letter known names safely while keeping French/clinical 2-letter words intact', () => {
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

test('6. scrubOutboundText catches unlisted free-text person names and written DOBs without clinical false positives', () => {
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

test('7. classifyEndpointUrl separates local / lan / public / blocked endpoints', () => {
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

test('8. callSelfHostedOpenAi fails closed on blocked hosts and unconfirmed public hosts', async () => {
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

test('9. callSelfHostedOpenAi posts directly to a local server and to a DPA-confirmed public host', async () => {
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

test('10. testSelfHostedConnection reports an Ollama CORS hint on network failure', async () => {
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

test('11. saveSelfHostedConfig defaults to cql, migrates legacy vertex-montreal/bedrock-canada, and isolates API key', () => {
  assert.deepEqual(PROVIDER_MODES, ['cql', 'self-hosted-openai', 'disabled']);
  const legacyVertex = makeStore({
    [SELF_HOSTED_STORAGE_KEY]: JSON.stringify({ mode: 'vertex-montreal', baseUrl: '', model: '' }),
  });
  assert.equal(readSelfHostedConfig(legacyVertex, makeStore()).mode, 'cql');
  const legacyBedrock = makeStore({
    [SELF_HOSTED_STORAGE_KEY]: JSON.stringify({ mode: 'bedrock-canada', baseUrl: '', model: '' }),
  });
  assert.equal(readSelfHostedConfig(legacyBedrock, makeStore()).mode, 'cql');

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

  saveSelfHostedConfig({ mode: 'self-hosted-openai', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', apiKey: 'sk-second' }, localStore, sessionStore);
  assert.equal(sessionStore.getItem(SELF_HOSTED_KEY_SESSION_KEY), 'sk-second');
  saveSelfHostedConfig({ mode: 'self-hosted-openai', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', apiKey: '' }, localStore, sessionStore);
  assert.equal(sessionStore.getItem(SELF_HOSTED_KEY_SESSION_KEY), null);

  const disabled = saveSelfHostedConfig({ mode: 'disabled' }, localStore, sessionStore);
  assert.equal(disabled.mode, 'disabled');
  assert.equal(readSelfHostedConfig(localStore, sessionStore).mode, 'disabled');
});
