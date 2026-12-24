// Sovereignty, direct.api.cql.ca guard, tool allowlist, <think>/fence parser, CAD cost,
// prefix-cache stability, strict JSON retry, optional fallback, and zero-leak tests for CQL.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CQL_DEFAULT_BASE_URL,
  CQL_DEFAULT_COMPLEX_MODEL,
  CQL_DEFAULT_LIGHT_MODEL,
  CQL_REGION,
  CQL_REQUIRED_HOST,
  assertNoForbiddenTools,
  assertValidCqlConfig,
  computeEstimatedCostCad,
  extractCqlResponse,
  invokeCqlChatCompletion,
  stripThinkingAndFences,
  validateCqlStartupConfig,
} from '../clinical/shared/cql-provider.mjs';
import {
  AI_DEFAULT_PROVIDER,
  AI_FALLBACK_PROVIDER,
  getPublicAiStatus,
  invokeClinicalAi,
  parseJsonObject,
  testAiConnection,
} from '../clinical/shared/ai-provider.mjs';
import { analyzeConsultation, getPublicAiStatus as getClinicalPublicAiStatus } from '../clinical/shared/ai-clinical.mjs';

const TEST_CQL_KEY = 'cql-test-synthetic-key-0000';

function cqlEnv(overrides = {}) {
  return {
    AI_PROVIDER: 'cql',
    CQL_BASE_URL: CQL_DEFAULT_BASE_URL,
    CQL_API_KEY: TEST_CQL_KEY,
    CQL_COMPLEX_MODEL: CQL_DEFAULT_COMPLEX_MODEL,
    CQL_LIGHT_MODEL: CQL_DEFAULT_LIGHT_MODEL,
    CQL_COMPLEX_REASONING_EFFORT: 'low',
    CQL_LIGHT_REASONING_EFFORT: 'off',
    ...overrides,
  };
}

function cqlJson(content, { usage = { prompt_tokens: 150, prompt_tokens_details: { cached_tokens: 100 }, completion_tokens: 40 }, finishReason = 'stop', reasoningContent = 'PRIVATE_COT_MUST_NOT_LEAK', model = CQL_DEFAULT_COMPLEX_MODEL } = {}) {
  return new Response(JSON.stringify({
    model,
    choices: [{
      message: {
        role: 'assistant',
        content: typeof content === 'string' ? content : JSON.stringify(content),
        reasoning_content: reasoningContent,
      },
      finish_reason: finishReason,
    }],
    usage,
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('1. startup guard rejects api.cql.ca (Cloudflare-proxied) and accepts direct.api.cql.ca', () => {
  assert.equal(validateCqlStartupConfig(cqlEnv()).ok, true);
  assert.equal(validateCqlStartupConfig(cqlEnv({ CQL_BASE_URL: 'https://api.cql.ca/v1' })).ok, false);
  assert.throws(() => assertValidCqlConfig(cqlEnv({ CQL_BASE_URL: 'https://api.cql.ca/v1' })), /direct\.api\.cql\.ca/);
  assert.equal(validateCqlStartupConfig(cqlEnv({ CQL_BASE_URL: 'http://direct.api.cql.ca/v1' })).ok, false);
  assert.equal(validateCqlStartupConfig(cqlEnv({ CQL_COMPLEX_REASONING_EFFORT: 'ultra' })).ok, false);
  assert.throws(() => assertValidCqlConfig({ CQL_BASE_URL: CQL_DEFAULT_BASE_URL }, { requireApiKey: true }), /CQL_API_KEY/);
  // Explicit dev override permits localhost mock server for testing.
  assert.equal(validateCqlStartupConfig(cqlEnv({ CQL_BASE_URL: 'http://127.0.0.1:9999/v1', ALLOW_NON_DIRECT_CQL: 'true' })).ok, true);
});

test('2. tool allowlist guard rejects web_search, web_fetch, and web_research with zero network calls', async () => {
  for (const bad of ['web_search', 'web_fetch', 'web_research']) {
    assert.throws(() => assertNoForbiddenTools([{ type: 'function', function: { name: bad } }]), /Forbidden external tool/);
    let called = false;
    const res = await invokeCqlChatCompletion({
      env: cqlEnv(),
      tools: [{ name: bad }],
      messages: [{ role: 'user', content: '{}' }],
      fetchImpl: async () => { called = true; return cqlJson('{"ok":true}'); },
    });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'CQL_FORBIDDEN_TOOL');
    assert.equal(called, false);
  }
});

test('3. parser strips <think> tags and code fences and discards reasoning_content', () => {
  assert.equal(stripThinkingAndFences('<think>internal reasoning</think>\n```json\n{"ok":true}\n```'), '{"ok":true}');
  assert.deepEqual(parseJsonObject('<think>plan</think>```json\n{"score":38}\n```'), { score: 38 });
  const extracted = extractCqlResponse({
    model: CQL_DEFAULT_COMPLEX_MODEL,
    choices: [{
      message: { content: '<think>secret</think>{"ok":true}', reasoning_content: 'CHAIN_OF_THOUGHT_LEAK' },
      finish_reason: 'stop',
    }],
    usage: { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 800 }, completion_tokens: 200 },
  });
  assert.equal(extracted.text.includes('CHAIN_OF_THOUGHT_LEAK'), false);
  assert.equal(extracted.tokenUsage.cachedTokens, 800);
  assert.equal(extracted.tokenUsage.uncachedTokens, 200);
  assert.equal(extracted.tokenUsage.completionTokens, 200);
});

test('4. computeEstimatedCostCad matches exact CQL per-1M pricing for DeepSeek, Digby-Dart-1, and Muse-Glimmer-1.5-30B', () => {
  const ds = computeEstimatedCostCad({
    model: 'DeepSeek-V4.1-Flash-1214',
    promptTokens: 3000,
    cachedTokens: 2000,
    completionTokens: 500,
  });
  // (1000 * 0.40 + 2000 * 0.008 + 500 * 1.60) / 1e6 = (400 + 16 + 800) / 1e6 = 0.001216
  assert.equal(ds, 0.001216);

  const dart = computeEstimatedCostCad({
    model: 'Digby-Dart-1',
    promptTokens: 1000,
    cachedTokens: 500,
    completionTokens: 200,
  });
  // (500 * 0.14 + 500 * 0.007 + 200 * 0.70) / 1e6 = (70 + 3.5 + 140) / 1e6 = 0.0002135
  assert.equal(dart, 0.0002135);

  const muse = computeEstimatedCostCad({
    model: 'Muse-Glimmer-1.5-30B',
    promptTokens: 2000,
    cachedTokens: 1000,
    completionTokens: 500,
  });
  // (1000 * 0.20 + 1000 * 0.010 + 500 * 0.80) / 1e6 = (200 + 10 + 400) / 1e6 = 0.00061
  assert.equal(muse, 0.00061);
});

test('5. invokeClinicalAi routes complex/light tasks, scrubs headers, retries truncated JSON once, and supports optional fallback', async () => {
  assert.equal(AI_DEFAULT_PROVIDER, 'cql');
  assert.equal(AI_FALLBACK_PROVIDER, 'none');

  const seen = [];
  const complex = await invokeClinicalAi({
    env: cqlEnv(),
    task: 'analyze',
    reasoningEffort: 'high',
    messages: [{ role: 'system', content: 'Static system.' }, { role: 'user', content: '{"case":1}' }],
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
      return cqlJson('{"ok":true}');
    },
  });
  assert.equal(complex.source, 'cql');
  assert.equal(complex.region, CQL_REGION);
  assert.equal(seen[0].url, `${CQL_DEFAULT_BASE_URL}/chat/completions`);
  assert.equal(seen[0].body.model, 'Digby-Dart-1');
  assert.equal(seen[0].body.reasoning_effort, 'low');
  assert.equal(seen[0].body.max_tokens, 8192);
  assert.deepEqual(seen[0].body.response_format, { type: 'json_object' });
  assert.equal(seen[0].headers['User-Agent'], 'Pharmasoins-Proxy/1.0');
  assert.equal(seen[0].headers['X-Forwarded-For'], undefined);
  assert.equal(seen[0].headers.Cookie, undefined);

  // Routine complex task (effort='low') runs on Digby-Dart-1 with reasoning_effort='off' (fast 2.6-4.5s).
  const routineCalls = [];
  await invokeClinicalAi({
    env: cqlEnv(),
    task: 'intervention',
    reasoningEffort: 'low',
    messages: [{ role: 'system', content: 'Static.' }, { role: 'user', content: '{}' }],
    fetchImpl: async (_url, init) => {
      routineCalls.push(JSON.parse(init.body));
      return cqlJson('{"ok":true}');
    },
  });
  assert.equal(routineCalls[0].model, 'Digby-Dart-1');
  assert.equal(routineCalls[0].reasoning_effort, 'off');
  assert.equal(routineCalls[0].max_tokens, 4096);

  // Explicit pharmacist Approfondi (userPreference='high' + effort='high') escalates to DeepSeek-V4.1-Flash-1214 with 8192 tokens.
  const deepCalls = [];
  await invokeClinicalAi({
    env: cqlEnv(),
    task: 'analyze',
    reasoningEffort: 'high',
    userPreference: 'high',
    messages: [{ role: 'system', content: 'Static.' }, { role: 'user', content: '{}' }],
    fetchImpl: async (_url, init) => {
      deepCalls.push(JSON.parse(init.body));
      return cqlJson('{"ok":true}', { model: 'DeepSeek-V4.1-Flash-1214' });
    },
  });
  assert.equal(deepCalls[0].model, 'DeepSeek-V4.1-Flash-1214');
  assert.equal(deepCalls[0].reasoning_effort, 'low');
  assert.equal(deepCalls[0].max_tokens, 8192);

  const lightCalls = [];
  await invokeClinicalAi({
    env: cqlEnv({ CQL_LIGHT_MODEL: 'Digby-Dart-1' }),
    task: 'questions',
    messages: [{ role: 'system', content: 'Static.' }, { role: 'user', content: '{}' }],
    fetchImpl: async (_url, init) => {
      lightCalls.push(JSON.parse(init.body));
      return cqlJson('{"questions":[]}');
    },
  });
  assert.equal(lightCalls[0].model, 'Digby-Dart-1');
  assert.equal(lightCalls[0].reasoning_effort, 'off');
  assert.equal(lightCalls[0].max_tokens, 1024);

  // Truncated/invalid JSON triggers exactly 1 retry before returning valid object.
  let retryCount = 0;
  const retried = await invokeClinicalAi({
    env: cqlEnv(),
    task: 'analyze',
    messages: [{ role: 'system', content: 'Static.' }, { role: 'user', content: '{}' }],
    fetchImpl: async () => {
      retryCount += 1;
      if (retryCount === 1) return cqlJson('{"partial":', { finishReason: 'length' });
      return cqlJson('{"recovered":true}');
    },
  });
  assert.equal(retryCount, 2);
  assert.deepEqual(retried.data, { recovered: true });

  // Third-party cloud failover is permanently removed: FALLBACK_* env vars are ignored.
  const fbUrls = [];
  const fbRes = await invokeClinicalAi({
    env: cqlEnv({
      FALLBACK_BASE_URL: 'https://fallback.example.ca/v1',
      FALLBACK_API_KEY: 'fb-test-key',
      FALLBACK_MODEL: 'augure-ca-zdr',
    }),
    task: 'analyze',
    messages: [{ role: 'system', content: 'Static.' }, { role: 'user', content: '{}' }],
    fetchImpl: async (url) => {
      fbUrls.push(String(url));
      return new Response('sensitive error detail must not leak', { status: 503 });
    },
  });
  assert.equal(fbUrls.length, 1);
  assert.equal(fbUrls[0], `${CQL_DEFAULT_BASE_URL}/chat/completions`);
  assert.equal(fbRes.data, null);
  assert.equal(fbRes.aiUnavailable?.error, 'AI_CANADA_UNAVAILABLE');
  assert.equal(fbRes.aiUnavailable?.status, 503);
  assert.equal(JSON.stringify(fbRes).includes('sensitive error detail'), false);
  assert.equal(JSON.stringify(fbRes).includes('fallback.example.ca'), false);

  // Without fallback configured, 429/503 returns AI_CANADA_UNAVAILABLE cleanly.
  const outage = await invokeClinicalAi({
    env: cqlEnv(),
    task: 'analyze',
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async () => new Response('secret patient text', { status: 429 }),
  });
  assert.equal(outage.data, null);
  assert.equal(outage.aiUnavailable?.error, 'AI_CANADA_UNAVAILABLE');
  assert.equal(outage.aiUnavailable?.status, 429);
  assert.equal(JSON.stringify(outage).includes('secret patient text'), false);
});

test('6. analyzeConsultation sends byte-identical static system prompt across distinct vignettes (prefix caching)', async () => {
  const sysPrompts = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    sysPrompts.push(body.messages.find((m) => m.role === 'system')?.content || '');
    return cqlJson({
      patientSummary: 'Résumé',
      decisionRapide: { headline: 'Titre', rationale: 'Raison', attentionPoints: [] },
      soapDraft: 'S — Subjectif :\nTest\n\nO — Objectif :\nTest\n\nA — Analyse :\nTest\n\nP — Plan d’intervention :\nTest',
    });
  };
  await analyzeConsultation(
    { locale: 'fr', category: 'consultation', motif: 'Mal de gorge depuis 2 jours' },
    { env: cqlEnv(), fetchImpl },
  );
  await analyzeConsultation(
    { locale: 'fr', category: 'nouveau-dossier', motif: 'Ouverture de nouveau dossier pharmaceutique', pharmacistClarification: 'Allergie pénicilline' },
    { env: cqlEnv(), fetchImpl },
  );
  assert.equal(sysPrompts.length, 2);
  assert.equal(sysPrompts[0], sysPrompts[1], 'system prompt must remain 100% static and byte-identical for KV prefix caching');
});

test('7. getPublicAiStatus and testAiConnection never leak CQL_API_KEY', async () => {
  const s = getPublicAiStatus(cqlEnv());
  assert.equal(s.defaultProvider, 'cql');
  assert.equal(s.upstream, CQL_REQUIRED_HOST);
  assert.equal(s.defaultConfigured, true);
  assert.equal(JSON.stringify(s).includes(TEST_CQL_KEY), false);

  const cs = getClinicalPublicAiStatus(cqlEnv());
  assert.match(cs.privacySummaryFr, /direct\.api\.cql\.ca/);
  assert.equal(JSON.stringify(cs).includes(TEST_CQL_KEY), false);

  const probe = await testAiConnection({ env: cqlEnv(), fetchImpl: async () => cqlJson('{"ok":true}') });
  assert.equal(probe.ok, true);
  assert.equal(probe.provider, 'cql');
});
