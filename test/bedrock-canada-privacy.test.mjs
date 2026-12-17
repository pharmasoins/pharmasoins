// Privacy, SigV4, Nova/Claude payload, and primary->fallback invariants for
// AWS Bedrock Canada (ca-central-1) + Vertex AI Montréal fallback.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';

import {
  ALLOWED_BEDROCK_CANADA_MODELS,
  ALLOWED_BEDROCK_MONTREAL_MODELS,
  BEDROCK_DEFAULT_MODEL,
  BEDROCK_MONTREAL_DEFAULT_MODEL,
  BEDROCK_HOST,
  BEDROCK_NOVA_LITE_MAX_TOKENS,
  BEDROCK_REGION,
  buildBedrockConversePayload,
  buildBedrockConverseUrl,
  extractBedrockText,
  extractSafeBedrockErrorMeta,
  invokeBedrockCanada,
  isBedrockStrictMontreal,
  signAwsRequest,
} from '../clinical/shared/bedrock-canada-provider.mjs';
import {
  AI_DEFAULT_PROVIDER,
  AI_FALLBACK_PROVIDER,
  VERTEX_REGION,
  getPublicAiStatus,
  invokeClinicalAi,
  testAiConnection,
} from '../clinical/shared/ai-provider.mjs';
import { analyzeConsultation, getPublicAiStatus as getClinicalPublicAiStatus } from '../clinical/shared/ai-clinical.mjs';
import { clearVertexTokenCacheForTests } from '../clinical/shared/vertex-auth.mjs';

const TEST_AWS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
const TEST_AWS_SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';

const { privateKey: TEST_VERTEX_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

function bedrockEnv(overrides = {}) {
  return {
    AWS_ACCESS_KEY_ID: TEST_AWS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: TEST_AWS_SECRET,
    BEDROCK_REGION: 'ca-central-1',
    BEDROCK_MODEL_ID: 'ca.amazon.nova-lite-v1:0',
    ...overrides,
  };
}

function vertexEnv(overrides = {}) {
  return {
    VERTEX_PROJECT_ID: 'pharmasoins-test',
    GCP_CLIENT_EMAIL: 'vertex-test@pharmasoins-test.iam.gserviceaccount.com',
    GCP_PRIVATE_KEY: TEST_VERTEX_KEY,
    VERTEX_MODEL_ID: 'gemini-3.8-flash',
    ...overrides,
  };
}

function bedrockJson(text, usage = { inputTokens: 150, outputTokens: 80 }) {
  return new Response(JSON.stringify({
    output: {
      message: {
        role: 'assistant',
        content: [{ text: typeof text === 'string' ? text : JSON.stringify(text) }],
      },
    },
    usage,
    stopReason: 'end_turn',
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

function vertexJson(text) {
  return new Response(JSON.stringify({
    candidates: [{
      content: { role: 'model', parts: [{ text: typeof text === 'string' ? text : JSON.stringify(text) }] },
      finishReason: 'STOP',
    }],
    usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 90 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('1. buildBedrockConverseUrl allows only ca.* allowlisted models in ca-central-1', () => {
  assert.deepEqual(
    [...ALLOWED_BEDROCK_CANADA_MODELS].sort(),
    ['ca.amazon.nova-lite-v1:0', 'ca.anthropic.claude-haiku-5-5', 'ca.anthropic.claude-sonnet-5-5'],
  );

  const novaUrl = buildBedrockConverseUrl('ca.amazon.nova-lite-v1:0');
  assert.equal(novaUrl, `${BEDROCK_HOST}/model/ca.amazon.nova-lite-v1%3A0/converse`);

  const claudeUrl = buildBedrockConverseUrl('ca.anthropic.claude-haiku-5-5');
  assert.equal(claudeUrl, `${BEDROCK_HOST}/model/ca.anthropic.claude-haiku-5-5/converse`);

  for (const bad of [
    '',
    'us.anthropic.claude-haiku-5-5',
    'eu.amazon.nova-lite-v1:0',
    'apac.amazon.nova-lite-v1:0',
    'au.anthropic.claude-sonnet-5-5',
    'jp.anthropic.claude-haiku-5-5',
    'global.amazon.nova-lite-v1:0',
    'amazon.nova-lite-v1:0',
    'gpt-4o',
    'claude-3-5-sonnet-20241022',
  ]) {
    assert.throws(() => buildBedrockConverseUrl(bad), /not allowed/i, `must reject ${bad}`);
  }
});

test('2. signAwsRequest computes deterministic SigV4 with double-encoded canonical URI colons', async () => {
  const url = buildBedrockConverseUrl('ca.amazon.nova-lite-v1:0');
  const body = JSON.stringify({ messages: [{ role: 'user', content: [{ text: '{"ping":true}' }] }] });
  const date = new Date('2026-12-12T17:15:30.000Z');

  const signed1 = await signAwsRequest({
    method: 'POST',
    url,
    region: 'ca-central-1',
    service: 'bedrock',
    accessKeyId: TEST_AWS_KEY_ID,
    secretAccessKey: TEST_AWS_SECRET,
    body,
    date,
  });
  const signed2 = await signAwsRequest({
    method: 'POST',
    url,
    region: 'ca-central-1',
    service: 'bedrock',
    accessKeyId: TEST_AWS_KEY_ID,
    secretAccessKey: TEST_AWS_SECRET,
    body,
    date,
  });

  assert.equal(signed1.canonicalUri, '/model/ca.amazon.nova-lite-v1%253A0/converse');
  assert.equal(signed1.amzDate, '20261212T171530Z');
  assert.equal(signed1.credentialScope, '20261212/ca-central-1/bedrock/aws4_request');
  assert.equal(signed1.signedHeaders, 'host;x-amz-content-sha256;x-amz-date');
  assert.equal(signed1.headers.authorization, signed2.headers.authorization);

  // Independently verify the SigV4 digest with node:crypto.
  const payloadHash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  assert.equal(signed1.payloadHash, payloadHash);
  const canonicalRequest = [
    'POST',
    '/model/ca.amazon.nova-lite-v1%253A0/converse',
    '',
    `host:bedrock-runtime.ca-central-1.amazonaws.com\nx-amz-content-sha256:${payloadHash}\nx-amz-date:20261212T171530Z\n`,
    'host;x-amz-content-sha256;x-amz-date',
    payloadHash,
  ].join('\n');
  const canonicalHash = crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex');
  const stringToSign = `AWS4-HMAC-SHA256\n20261212T171530Z\n20261212/ca-central-1/bedrock/aws4_request\n${canonicalHash}`;
  const hmac = (k, d) => crypto.createHmac('sha256', k).update(d, 'utf8').digest();
  const kDate = hmac(`AWS4${TEST_AWS_SECRET}`, '20261212');
  const kRegion = hmac(kDate, 'ca-central-1');
  const kService = hmac(kRegion, 'bedrock');
  const kSigning = hmac(kService, 'aws4_request');
  const expectedSig = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  assert.equal(
    signed1.headers.authorization,
    `AWS4-HMAC-SHA256 Credential=${TEST_AWS_KEY_ID}/20261212/ca-central-1/bedrock/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${expectedSig}`,
  );

  await assert.rejects(
    signAwsRequest({ url, region: 'us-east-1', accessKeyId: TEST_AWS_KEY_ID, secretAccessKey: TEST_AWS_SECRET, body }),
    /not allowed/i,
  );
});

test('3. invokeBedrockCanada fails closed with zero network calls on bad region, bad model, bad thinkingLevel, or missing creds', async () => {
  let networkCalls = 0;
  const fetchImpl = async () => {
    networkCalls += 1;
    return bedrockJson('{"ok":true}');
  };

  for (const badRegion of ['us-east-1', 'eu-west-1', 'ca-west-1']) {
    const res = await invokeBedrockCanada({ env: bedrockEnv({ BEDROCK_REGION: badRegion }), messages: [], fetchImpl });
    assert.equal(res.configured, false);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'BEDROCK_REGION_MISMATCH');
    assert.equal(res.retryable, false);
  }

  for (const badModel of ['us.anthropic.claude-haiku-5-5', 'eu.amazon.nova-lite-v1:0', 'global.amazon.nova-lite-v1:0', 'gpt-4o']) {
    const res = await invokeBedrockCanada({ env: bedrockEnv({ BEDROCK_MODEL_ID: badModel }), messages: [], fetchImpl });
    assert.equal(res.ok, false);
    assert.equal(res.status, 400);
    assert.equal(res.error, 'BEDROCK_MODEL_INVALID');
    assert.equal(res.retryable, false);
  }

  const badThinking = await invokeBedrockCanada({ env: bedrockEnv(), thinkingLevel: 'MINIMAL', messages: [], fetchImpl });
  assert.equal(badThinking.ok, false);
  assert.equal(badThinking.status, 400);
  assert.equal(badThinking.error, 'BEDROCK_THINKING_LEVEL_INVALID');
  assert.equal(badThinking.retryable, false);

  const missingCreds = await invokeBedrockCanada({ env: {}, messages: [], fetchImpl });
  assert.equal(missingCreds.configured, false);
  assert.equal(missingCreds.ok, false);

  assert.equal(networkCalls, 0, 'all fail-closed checks must make zero network calls');
});

test('4. buildBedrockConversePayload handles Nova clamp, Claude effort, multimodal images, alternation, and zero forbidden fields', () => {
  const novaPayload = buildBedrockConversePayload({
    modelId: 'ca.amazon.nova-lite-v1:0',
    messages: [
      { role: 'system', content: 'Tu es pharmacien clinicien.' },
      { role: 'assistant', content: 'Bonjour' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Analyse ceci :' },
          { type: 'image_url', image_url: { url: 'data:image/jpg;base64,QUJD' } },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,WFla' } },
        ],
      },
      { role: 'user', content: 'Deuxième tour utilisateur.' },
    ],
    temperature: 0.2,
    maxOutputTokens: 8192,
    thinkingLevel: 'HIGH',
  });

  assert.deepEqual(novaPayload.system, [{ text: 'Tu es pharmacien clinicien.' }]);
  assert.equal(novaPayload.inferenceConfig.maxTokens, BEDROCK_NOVA_LITE_MAX_TOKENS);
  assert.equal(novaPayload.additionalModelRequestFields, undefined, 'Nova must not receive Anthropic output_config');
  assert.equal('additionalModelRequestFields' in novaPayload, false);
  assert.equal('cachePoint' in novaPayload, false);
  assert.equal('guardrailConfig' in novaPayload, false);
  assert.equal('toolConfig' in novaPayload, false);
  assert.equal(novaPayload.messages[0].role, 'user', 'Converse conversations must start with user');
  // The leading placeholder user -> assistant -> merged user turns (3 messages total).
  assert.equal(novaPayload.messages.length, 3);
  assert.deepEqual(novaPayload.messages[2].content, [
    { text: 'Analyse ceci :' },
    { image: { format: 'jpeg', source: { bytes: 'QUJD' } } },
    { image: { format: 'png', source: { bytes: 'WFla' } } },
    { text: 'Deuxième tour utilisateur.' },
  ]);

  const claudePayload = buildBedrockConversePayload({
    modelId: 'ca.anthropic.claude-haiku-5-5',
    messages: [{ role: 'user', content: '{}' }],
    maxOutputTokens: 8192,
    thinkingLevel: 'HIGH',
  });
  assert.equal(claudePayload.inferenceConfig.maxTokens, 8192);
  assert.deepEqual(claudePayload.additionalModelRequestFields, {
    output_config: { effort: 'high' },
  });
});

test('5. extractBedrockText ignores reasoningContent blocks and error meta never echoes secrets or clinical text', () => {
  const extracted = extractBedrockText({
    output: {
      message: {
        role: 'assistant',
        content: [
          { reasoningContent: { reasoningText: { text: 'CHAIN_OF_THOUGHT_INTERNAL_SECRET' } } },
          { text: '{"ok":' },
          { reasoningContent: { redactedContent: 'AAAA' }, text: 'LEAK_SHOULD_NOT_APPEAR' },
          { text: 'true}' },
        ],
      },
    },
    usage: { inputTokens: 120, outputTokens: 45 },
  });
  assert.equal(extracted.text, '{"ok":true}');
  assert.doesNotMatch(extracted.text, /CHAIN_OF_THOUGHT|LEAK/);
  assert.equal(extracted.promptTokenCount, 120);
  assert.equal(extracted.candidatesTokenCount, 45);

  const meta = extractSafeBedrockErrorMeta(
    400,
    JSON.stringify({
      __type: 'ValidationException',
      message: `Secret ${TEST_AWS_SECRET} for patient Jean Tremblay malformed field`,
    }),
    'ValidationException:http://internal.amazon.com/foo',
  );
  assert.equal(meta.awsErrorType, 'ValidationException');
  assert.equal(meta.schemaHint, 'validation_error');
  assert.equal(meta.status, 400);
  assert.equal(JSON.stringify(meta).includes(TEST_AWS_SECRET), false);
  assert.equal(JSON.stringify(meta).includes('Jean Tremblay'), false);
});

test('6. invokeClinicalAi uses Bedrock Canada as primary and Vertex AI Montréal as automatic fallback', async () => {
  assert.equal(AI_DEFAULT_PROVIDER, 'bedrock-canada');
  assert.equal(AI_FALLBACK_PROVIDER, 'vertex-montreal');

  // 6a. Primary succeeds -> zero Vertex calls, Nova Lite maxTokens clamped on HIGH task.
  clearVertexTokenCacheForTests();
  const callsPrimary = [];
  const resPrimary = await invokeClinicalAi({
    env: { ...bedrockEnv(), ...vertexEnv() },
    task: 'analyze',
    reasoningEffort: 'high',
    messages: [{ role: 'system', content: 'JSON strict.' }, { role: 'user', content: '{"case":1}' }],
    fetchImpl: async (url, init) => {
      callsPrimary.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
      return bedrockJson('{"ok":true}');
    },
  });
  assert.equal(resPrimary.source, 'bedrock-canada');
  assert.equal(resPrimary.model, BEDROCK_DEFAULT_MODEL);
  assert.equal(resPrimary.region, BEDROCK_REGION);
  assert.equal(resPrimary.aiMeta.providerUsed, 'bedrock-canada');
  assert.equal(resPrimary.aiMeta.modelUsed, BEDROCK_DEFAULT_MODEL);
  assert.equal(resPrimary.aiMeta.regionUsed, BEDROCK_REGION);
  assert.equal(resPrimary.aiMeta.fallbackUsed, false);
  assert.equal(resPrimary.aiMeta.fallbackReason, null);
  assert.equal(callsPrimary.length, 1);
  assert.ok(callsPrimary[0].url.startsWith(BEDROCK_HOST));
  assert.equal(callsPrimary[0].body.inferenceConfig.maxTokens, BEDROCK_NOVA_LITE_MAX_TOKENS);
  assert.equal(callsPrimary[0].body.additionalModelRequestFields, undefined);

  // 6b. Fallback on 403, 429, 500, 502, 503, 504, timeout, network error, and missing AWS creds.
  for (const scenario of [
    { name: '403', mode: 'http', status: 403, expectedReason: 'bedrock-403' },
    { name: '429', mode: 'http', status: 429, expectedReason: 'bedrock-429' },
    { name: '500', mode: 'http', status: 500, expectedReason: 'bedrock-500' },
    { name: '502', mode: 'http', status: 502, expectedReason: 'bedrock-network-error' },
    { name: '503', mode: 'http', status: 503, expectedReason: 'bedrock-503' },
    { name: '504', mode: 'http', status: 504, expectedReason: 'bedrock-timeout' },
    { name: 'timeout', mode: 'timeout', expectedReason: 'bedrock-timeout' },
    { name: 'network', mode: 'network', expectedReason: 'bedrock-network-error' },
    { name: 'missing-aws-creds', mode: 'missing-creds', expectedReason: 'missing-aws-credentials' },
  ]) {
    clearVertexTokenCacheForTests();
    const seenUrls = [];
    const env = scenario.mode === 'missing-creds'
      ? vertexEnv()
      : { ...bedrockEnv(), ...vertexEnv() };
    const res = await invokeClinicalAi({
      env,
      task: 'analyze',
      messages: [{ role: 'user', content: '{"case":2}' }],
      fetchImpl: async (url) => {
        const u = String(url);
        seenUrls.push(u);
        if (u.startsWith(BEDROCK_HOST)) {
          if (scenario.mode === 'timeout') throw new DOMException('Timeout', 'TimeoutError');
          if (scenario.mode === 'network') throw new TypeError('socket hang up');
          return new Response('{"__type":"ServiceUnavailableException"}', { status: scenario.status });
        }
        if (u === 'https://oauth2.googleapis.com/token') {
          return Response.json({ access_token: 'ya29.fallback-test', expires_in: 3600 });
        }
        return vertexJson('{"fallbackOk":true}');
      },
    });
    assert.equal(res.data?.fallbackOk, true, scenario.name);
    assert.equal(res.source, 'vertex-montreal', scenario.name);
    assert.equal(res.region, VERTEX_REGION, scenario.name);
    assert.equal(res.aiMeta?.providerUsed, 'vertex-montreal', scenario.name);
    assert.equal(res.aiMeta?.regionUsed, VERTEX_REGION, scenario.name);
    assert.equal(res.aiMeta?.fallbackUsed, true, scenario.name);
    assert.equal(res.aiMeta?.fallbackReason, scenario.expectedReason, scenario.name);
    if (scenario.mode === 'missing-creds') {
      assert.equal(seenUrls.some((u) => u.startsWith(BEDROCK_HOST)), false, scenario.name);
    }
  }

  // 6c. No fallback on HTTP 400 validation, bad model, or region mismatch.
  for (const noFallbackEnv of [
    bedrockEnv({ BEDROCK_REGION: 'us-east-1' }),
    bedrockEnv({ BEDROCK_MODEL_ID: 'us.anthropic.claude-haiku-5-5' }),
  ]) {
    clearVertexTokenCacheForTests();
    let vertexCalled = false;
    const res = await invokeClinicalAi({
      env: { ...vertexEnv(), ...noFallbackEnv },
      messages: [{ role: 'user', content: '{}' }],
      fetchImpl: async () => {
        vertexCalled = true;
        return vertexJson('{"shouldNotRun":true}');
      },
    });
    assert.equal(res.data, null);
    assert.equal(res.source, 'protocol-local');
    assert.equal(vertexCalled, false);
  }

  let vertexCalledOn400 = false;
  const res400 = await invokeClinicalAi({
    env: { ...bedrockEnv(), ...vertexEnv() },
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async (url) => {
      if (String(url).startsWith(BEDROCK_HOST)) {
        return new Response('{"__type":"ValidationException","message":"bad input"}', { status: 400 });
      }
      vertexCalledOn400 = true;
      return vertexJson('{"shouldNotRun":true}');
    },
  });
  assert.equal(res400.data, null);
  assert.equal(res400.aiMeta?.lastFailureCode, 'validation-error');
  assert.equal(res400.aiMeta?.aiUnavailable, false);
  assert.equal(vertexCalledOn400, false);

  // 6d. AI_FALLBACK_PROVIDER=none disables Vertex fallback and surfaces AI_CANADA_UNAVAILABLE.
  let vertexCalledDisabled = false;
  const resDisabled = await invokeClinicalAi({
    env: { ...bedrockEnv(), ...vertexEnv(), AI_FALLBACK_PROVIDER: 'none' },
    messages: [{ role: 'user', content: '{}' }],
    fetchImpl: async (url) => {
      if (String(url).startsWith(BEDROCK_HOST)) {
        return new Response('{"__type":"ThrottlingException"}', { status: 429 });
      }
      vertexCalledDisabled = true;
      return vertexJson('{"shouldNotRun":true}');
    },
  });
  assert.equal(resDisabled.data, null);
  assert.equal(resDisabled.aiUnavailable?.error, 'AI_CANADA_UNAVAILABLE');
  assert.equal(resDisabled.aiUnavailable?.status, 429);
  assert.equal(resDisabled.aiUnavailable?.fallbackAttempted, false);
  assert.equal(resDisabled.vertexUnavailable, undefined);
  assert.equal(vertexCalledDisabled, false);
});

test('7. PII firewall scrubs patient identifiers before Bedrock and Vertex receive prompts', async () => {
  clearVertexTokenCacheForTests();
  const capturedBodies = [];
  const res = await analyzeConsultation(
    {
      locale: 'fr',
      form: {
        identity: {
          name: 'Jean-Francois Tremblay',
          ramq: 'TREJ 8001 1512',
          dob: '1980-01-15',
          phone: '514-555-0144',
          email: 'jf.tremblay@example.test',
          address: '123 rue Sainte-Catherine, Montréal H2X 1Y4',
        },
        answers: {
          category: 'consultation',
          motif: 'Mal de gorge pour Jean-Francois Tremblay RAMQ TREJ80011512 tel 514-555-0144.',
          allergies: 'Aucune allergie connue',
        },
      },
    },
    {
      env: { ...bedrockEnv(), ...vertexEnv() },
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (init?.body) capturedBodies.push({ url: u, raw: String(init.body) });
        if (u.startsWith(BEDROCK_HOST)) {
          return new Response('{"__type":"ServiceUnavailableException"}', { status: 503 });
        }
        if (u === 'https://oauth2.googleapis.com/token') {
          return Response.json({ access_token: 'ya29.pii-test', expires_in: 3600 });
        }
        return vertexJson(JSON.stringify({
          decisionRapide: { triage: 'pharmacy-treatable', headline: 'Évaluation requise', rationale: 'Symptômes bénins.', attentionPoints: [] },
          planRapide: [{ label: 'Test rapide' }],
          soapDraft: 'S: Mal de gorge.\nO: Afébrile.\nA: Pharyngite.\nP: Évaluation.',
          patientSummary: 'Consultez votre pharmacien.',
          claimability: { status: 'review-required', rule: '41', title: 'Consultation', rationale: 'À vérifier.', conditionsToVerify: [] },
          explainer: { factsUsed: [], reasoningSteps: [], missingInfo: [] },
          references: [],
        }));
      },
    },
  );

  assert.equal(res.source, 'vertex-montreal');
  assert.equal(res.aiMeta?.fallbackUsed, true);
  assert.ok(capturedBodies.length >= 2);
  for (const wire of capturedBodies) {
    assert.doesNotMatch(wire.raw, /Tremblay|TREJ|514-555-0144|jf\.tremblay|Sainte-Catherine|1980-01-15/i);
  }

  const statusBoth = getPublicAiStatus({ ...bedrockEnv(), ...vertexEnv() });
  assert.equal(statusBoth.primaryProvider, 'bedrock-canada');
  assert.equal(statusBoth.primaryConfigured, true);
  assert.equal(statusBoth.fallbackProvider, 'vertex-montreal');
  assert.equal(statusBoth.fallbackConfigured, true);
  assert.equal(JSON.stringify(statusBoth).includes(TEST_AWS_SECRET), false);
  assert.equal(JSON.stringify(statusBoth).includes(TEST_VERTEX_KEY.slice(25, 65)), false);

  const testBoth = await testAiConnection({
    env: { ...bedrockEnv(), ...vertexEnv() },
    fetchImpl: async (url) => (String(url).startsWith(BEDROCK_HOST)
      ? bedrockJson('{"ok":true}')
      : vertexJson('{"ok":true}')),
  });
  assert.equal(testBoth.ok, true);
  assert.equal(testBoth.provider, 'bedrock-canada');
  assert.equal(testBoth.aiMeta.fallbackUsed, false);
});

test('10. BEDROCK_STRICT_MONTREAL enforces single-region ca-central-1 models and blocks ca.* Calgary routing', async () => {
  assert.equal(BEDROCK_MONTREAL_DEFAULT_MODEL, 'amazon.nova-lite-v1:0');
  assert.ok(ALLOWED_BEDROCK_MONTREAL_MODELS.has('amazon.nova-lite-v1:0'));
  assert.ok(ALLOWED_BEDROCK_MONTREAL_MODELS.has('anthropic.claude-haiku-5-5'));
  assert.ok(ALLOWED_BEDROCK_MONTREAL_MODELS.has('anthropic.claude-sonnet-5-5'));
  assert.equal(isBedrockStrictMontreal({ BEDROCK_STRICT_MONTREAL: 'true' }), true);
  assert.equal(isBedrockStrictMontreal({}), false);

  const mtlUrl = buildBedrockConverseUrl('anthropic.claude-haiku-5-5', { strictMontreal: true });
  assert.equal(mtlUrl, `${BEDROCK_HOST}/model/anthropic.claude-haiku-5-5/converse`);

  for (const blocked of [
    'ca.anthropic.claude-haiku-5-5',
    'ca.amazon.nova-lite-v1:0',
    'us.anthropic.claude-haiku-5-5',
    'global.amazon.nova-lite-v1:0',
  ]) {
    assert.throws(() => buildBedrockConverseUrl(blocked, { strictMontreal: true }), /strict Montreal/i);
  }

  let calls = 0;
  const rejected = await invokeBedrockCanada({
    env: bedrockEnv({ BEDROCK_STRICT_MONTREAL: 'true', BEDROCK_MODEL_ID: 'ca.anthropic.claude-haiku-5-5' }),
    messages: [{ role: 'user', content: '{"ping":true}' }],
    fetchImpl: async () => {
      calls += 1;
      return bedrockJson('{"ok":true}');
    },
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'BEDROCK_MODEL_INVALID');
  assert.equal(calls, 0, 'strict Montreal mode must fail closed before network when ca.* profile is given');

  const okDefault = await invokeBedrockCanada({
    env: { AWS_ACCESS_KEY_ID: TEST_AWS_KEY_ID, AWS_SECRET_ACCESS_KEY: TEST_AWS_SECRET, BEDROCK_STRICT_MONTREAL: 'true' },
    messages: [{ role: 'user', content: '{"ping":true}' }],
    fetchImpl: async (url) => {
      assert.equal(String(url), `${BEDROCK_HOST}/model/amazon.nova-lite-v1%3A0/converse`);
      return bedrockJson('{"ok":true}');
    },
  });
  assert.equal(okDefault.ok, true);
  assert.equal(okDefault.model, 'amazon.nova-lite-v1:0');

  const ok = await invokeBedrockCanada({
    env: bedrockEnv({ BEDROCK_STRICT_MONTREAL: 'true', BEDROCK_MODEL_ID: 'anthropic.claude-sonnet-5-5' }),
    messages: [{ role: 'user', content: '{"ping":true}' }],
    fetchImpl: async (url) => {
      assert.equal(String(url), `${BEDROCK_HOST}/model/anthropic.claude-sonnet-5-5/converse`);
      return bedrockJson('{"ok":true}');
    },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.model, 'anthropic.claude-sonnet-5-5');

  const clinicalPrimary = await invokeClinicalAi({
    env: bedrockEnv({ BEDROCK_STRICT_MONTREAL: 'true', BEDROCK_MODEL_ID: 'amazon.nova-lite-v1:0', AI_FALLBACK_PROVIDER: 'none' }),
    messages: [{ role: 'user', content: '{"ping":true}' }],
    fetchImpl: async () => bedrockJson('{"ok":true}'),
  });
  assert.equal(clinicalPrimary.source, 'bedrock-canada');
  assert.equal(clinicalPrimary.aiMeta.strictMontreal, true);
  assert.match(clinicalPrimary.aiMeta.providerLabel, /Montréal uniquement/);

  const statusDefault = getPublicAiStatus(bedrockEnv());
  assert.equal(statusDefault.strictMontreal, false);
  assert.equal(statusDefault.residency, 'canada-montreal-calgary');

  const strictEnv = {
    AWS_ACCESS_KEY_ID: TEST_AWS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: TEST_AWS_SECRET,
    BEDROCK_REGION: 'ca-central-1',
    BEDROCK_STRICT_MONTREAL: 'true',
    AI_FALLBACK_PROVIDER: 'none',
  };
  const statusStrict = getPublicAiStatus(strictEnv);
  assert.equal(statusStrict.strictMontreal, true);
  assert.equal(statusStrict.defaultModel, 'amazon.nova-lite-v1:0');
  assert.equal(statusStrict.residency, 'quebec-montreal');
  assert.equal(statusStrict.fallbackEnabled, false);
  assert.equal(statusStrict.fallbackProvider, 'none');
  assert.match(statusStrict.privacySummaryFr, /Montréal, QC uniquement/);

  const clinicalStatus = getClinicalPublicAiStatus(strictEnv);
  assert.equal(clinicalStatus.strictMontreal, true);
  assert.equal(clinicalStatus.residency, 'quebec-montreal');
  assert.equal(clinicalStatus.fallbackEnabled, false);
  assert.match(clinicalStatus.privacySummaryFr, /Traitement au Québec seulement[\s\S]*ca-central-1 uniquement/);
  assert.doesNotMatch(clinicalStatus.privacySummaryFr, /Calgary|Vertex/i);
});
