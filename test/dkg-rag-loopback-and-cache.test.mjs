// Unit tests for Oracle VPS audit optimizations:
// - Strict loopback HTTP support for local MCP RAG (PHARMASOINS_MCP_ORIGIN=http://127.0.0.1:<port>)
// - Zero-PHI deterministic prompt_cache_key derived strictly from system prompt + task + model
// - Pre-fetch domain gating & concurrent execution in searchClinicalKnowledge + warmPharmasoinsGraphCache
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  clearDkgRagCache,
  fetchClinicalKnowledgeContext,
  isAllowedMcpEndpoint,
  isSafePublicHttpsUrl,
} from '../clinical/shared/dkg-rag.mjs';
import {
  CQL_DEFAULT_BASE_URL,
  CQL_DEFAULT_COMPLEX_MODEL,
  CQL_DEFAULT_LIGHT_MODEL,
  invokeClinicalAi,
} from '../clinical/shared/ai-provider.mjs';
import {
  clearPharmasoinsGraphCache,
  fetchEntitySubgraphTriples,
  searchClinicalKnowledge,
  warmPharmasoinsGraphCache,
} from '../pharmasoins-graph.mjs';

test('isAllowedMcpEndpoint permits https and strict loopback http:<port>, blocks SSRF/non-loopback http', () => {
  assert.equal(isAllowedMcpEndpoint('https://mcp.pharmasoins.ca'), true);
  assert.equal(isAllowedMcpEndpoint('https://pharmasoins.ca/mcp'), true);
  assert.equal(isAllowedMcpEndpoint('http://127.0.0.1:27133'), true);
  assert.equal(isAllowedMcpEndpoint('http://127.0.0.1:27133/mcp'), true);
  assert.equal(isAllowedMcpEndpoint('http://localhost:27133'), true);
  assert.equal(isAllowedMcpEndpoint('http://[::1]:27133'), true);

  // Reject non-loopback HTTP, cloud metadata SSRF, credentials, invalid ports, missing ports
  assert.equal(isAllowedMcpEndpoint('http://example.com'), false);
  assert.equal(isAllowedMcpEndpoint('http://example.com:27133'), false);
  assert.equal(isAllowedMcpEndpoint('http://168.138.65.44:27133'), false);
  assert.equal(isAllowedMcpEndpoint('http://169.254.169.254:80'), false);
  assert.equal(isAllowedMcpEndpoint('http://10.0.0.1:27133'), false);
  assert.equal(isAllowedMcpEndpoint('http://127.0.0.1@evil.example:27133'), false);
  assert.equal(isAllowedMcpEndpoint('http://user:pass@127.0.0.1:27133'), false);
  assert.equal(isAllowedMcpEndpoint('http://127.0.0.1:0'), false);
  assert.equal(isAllowedMcpEndpoint('http://127.0.0.1:70000'), false);
  assert.equal(isAllowedMcpEndpoint('http://127.0.0.1'), false);
  assert.equal(isAllowedMcpEndpoint('http://127.0.0.1:27133\nX-Inject: 1'), false);

  // Citation validator must remain strictly public HTTPS
  assert.equal(isSafePublicHttpsUrl('http://127.0.0.1:27133'), false);
  assert.equal(isSafePublicHttpsUrl('https://localhost/doc'), false);
  assert.equal(isSafePublicHttpsUrl('https://www.inesss.qc.ca/publications.html'), true);
});

test('fetchClinicalKnowledgeContext queries loopback MCP origin and blocks non-loopback http', async () => {
  clearDkgRagCache();
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, method: init?.method, auth: init?.headers?.authorization });
    return new Response(JSON.stringify({
      contextGraphId: '0xE1c9E8C85fBA8FE36cb448dD94662e338D4E7155/pharmasoins',
      matchedProtocols: [
        {
          id: 'minor-pharyngite',
          title: 'Pharyngite streptococcique',
          framework: 'Loi 67',
          verificationStatus: 'community-proposed',
          citations: [{ authority: 'INESSS', title: 'Pharyngite', url: 'https://www.inesss.qc.ca/' }],
        },
      ],
      catalogReferences: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const result = await fetchClinicalKnowledgeContext({
    env: {
      PHARMASOINS_MCP_ORIGIN: 'http://127.0.0.1:27133',
      AIPHARM_READER_TOKEN: 'reader-test-token',
    },
    scrubbed: {
      language: 'fr',
      category: 'minor',
      motif: 'Mal de gorge et pharyngite',
      medications: [],
      allergies: [],
    },
    task: 'analyze',
    fetchImpl: mockFetch,
    timeoutMs: 2000,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:27133/api/clinical-search');
  assert.equal(calls[0].auth, 'Bearer reader-test-token');
  assert.equal(result?.knowledgeMeta?.transport, 'mcp-api');
  assert.equal(result?.promptBlock?.matchedProtocols?.[0]?.title, 'Pharyngite streptococcique');

  // Non-loopback http:// must fail closed with zero outbound fetches
  calls.length = 0;
  const blocked = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'http://evil.example:27133' },
    scrubbed: {
      language: 'fr',
      category: 'minor',
      motif: 'Mal de gorge et pharyngite',
      medications: [],
      allergies: [],
    },
    task: 'analyze',
    fetchImpl: mockFetch,
    timeoutMs: 2000,
  });
  assert.equal(blocked, null);
  assert.equal(calls.length, 0);
});

test('invokeClinicalAi attaches a zero-PHI deterministic prompt_cache_key based only on system prompt + task + model', async () => {
  const capturedBodies = [];
  const mockFetch = async (_url, init) => {
    capturedBodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      model: CQL_DEFAULT_COMPLEX_MODEL,
      choices: [{
        index: 0,
        message: { role: 'assistant', content: JSON.stringify({ ok: true }) },
        finish_reason: 'stop',
      }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-cql-serving-region': 'CA-BC',
        'x-cql-capacity-class': 'cql-hardware',
      },
    });
  };

  const env = {
    CQL_API_KEY: 'cql-test-key-secret-do-not-leak',
    CQL_BASE_URL: CQL_DEFAULT_BASE_URL,
    CQL_COMPLEX_MODEL: CQL_DEFAULT_COMPLEX_MODEL,
    CQL_LIGHT_MODEL: CQL_DEFAULT_LIGHT_MODEL,
  };
  const sharedSystem = 'You are a Quebec pharmacy clinical assistant. Output strict JSON.';

  await invokeClinicalAi({
    env,
    task: 'analyze',
    messages: [
      { role: 'system', content: sharedSystem },
      { role: 'user', content: 'Case A: adult with pharyngitis, fever 38.5C' },
    ],
    fetchImpl: mockFetch,
  });

  await invokeClinicalAi({
    env,
    task: 'analyze',
    messages: [
      { role: 'system', content: sharedSystem },
      { role: 'user', content: 'Case B: completely different clinical payload with dysuria and nitrofurantoin' },
    ],
    fetchImpl: mockFetch,
  });

  await invokeClinicalAi({
    env,
    task: 'evaluation',
    messages: [
      { role: 'system', content: sharedSystem },
      { role: 'user', content: 'Case A: adult with pharyngitis, fever 38.5C' },
    ],
    fetchImpl: mockFetch,
  });

  assert.equal(capturedBodies.length, 3);
  const keyA = capturedBodies[0].prompt_cache_key;
  const keyB = capturedBodies[1].prompt_cache_key;
  const keyEval = capturedBodies[2].prompt_cache_key;

  assert.match(keyA, /^[0-9a-f]{32}$/u);
  assert.equal(keyA, keyB, 'user message content must NEVER affect prompt_cache_key (zero-PHI invariant)');
  assert.notEqual(keyA, keyEval, 'distinct task must produce a distinct prompt_cache_key');
});

test('searchClinicalKnowledge pre-fetch gating skips unused Wave 3A/3B SPARQL queries and warmPharmasoinsGraphCache succeeds', async () => {
  clearPharmasoinsGraphCache();
  const seenSparql = [];
  const fakeRequest = async (_method, _path, body = {}) => {
    if (body?.sparql) seenSparql.push(body.sparql);
    return { result: { bindings: [] } };
  };

  // Routine sore throat query has NO lactation/pediatric/renal/counter-matrix gate words
  await searchClinicalKnowledge({
    query: 'pharyngite mal de gorge',
    language: 'fr',
    request: fakeRequest,
  });

  assert.equal(seenSparql.some((q) => q.includes('LactationPregnancyProfile')), false);
  assert.equal(seenSparql.some((q) => q.includes('PediatricDosingRule')), false);
  assert.equal(seenSparql.some((q) => q.includes('RenalHepaticDosingRule')), false);
  assert.equal(seenSparql.some((q) => q.includes('DosageFormSafetyRule')), false);

  // Query containing a lactation gate word must trigger ONLY the lactation query among the 4 gated domains
  seenSparql.length = 0;
  await searchClinicalKnowledge({
    query: 'allaitement amoxicilline',
    language: 'fr',
    request: fakeRequest,
  });
  assert.equal(seenSparql.some((q) => q.includes('LactationPregnancyProfile')), true);
  assert.equal(seenSparql.some((q) => q.includes('PediatricDosingRule')), false);
  assert.equal(seenSparql.some((q) => q.includes('RenalHepaticDosingRule')), false);
  assert.equal(seenSparql.some((q) => q.includes('DosageFormSafetyRule')), false);

  // Query containing a counter-matrix gate word must trigger ONLY the counter-matrix query among the 4 gated domains
  seenSparql.length = 0;
  await searchClinicalKnowledge({
    query: 'ecraser concerta',
    language: 'fr',
    request: fakeRequest,
  });
  assert.equal(seenSparql.some((q) => q.includes('LactationPregnancyProfile')), false);
  assert.equal(seenSparql.some((q) => q.includes('PediatricDosingRule')), false);
  assert.equal(seenSparql.some((q) => q.includes('RenalHepaticDosingRule')), false);
  assert.equal(seenSparql.some((q) => q.includes('DosageFormSafetyRule')), true);

  // Warm cache helper runs cleanly across all waves
  const warmResult = await warmPharmasoinsGraphCache({ language: 'fr', request: fakeRequest });
  assert.equal(warmResult.ok, true);
  assert.equal(warmResult.failed.length, 0);
  assert.ok(warmResult.warmed.includes('protocols'));
  assert.ok(warmResult.warmed.includes('counterMatrices'));
});

test('fetchEntitySubgraphTriples uses indexed VALUES + hop SPARQL queries and deduplicates rows', async () => {
  const seen = [];
  const baseUri = 'https://pharmasoins.ca/ka/protocol/chronic-diabete-type-2';
  const mockRequest = async (_method, _path, body = {}) => {
    seen.push(body.sparql);
    if (body.sparql.includes('VALUES ?s')) {
      return {
        result: {
          bindings: [
            { s: baseUri, p: 'http://purl.org/dc/terms/identifier', o: '"chronic-diabete-type-2"' },
            { s: baseUri, p: 'http://purl.org/dc/terms/title', o: { value: 'Diabète', 'xml:lang': 'fr' } },
          ],
        },
      };
    }
    return {
      result: {
        bindings: [
          { s: `${baseUri}#elig`, p: 'https://pharmasoins.ca/ontology#framework', o: '"Loi 67"' },
        ],
      },
    };
  };

  const rows = await fetchEntitySubgraphTriples(baseUri, {
    childPrefix: `${baseUri}#`,
    hops: 2,
    forceIndexed: true,
    request: mockRequest,
  });

  assert.equal(seen.length, 3);
  assert.equal(seen.some((q) => q.includes('VALUES ?s')), true);
  assert.equal(seen.some((q) => q.includes('FILTER(STR(?s) =')), false);
  // Hop 1 and Hop 2 returned the same #elig triple; deduplication keeps 3 unique rows total
  assert.equal(rows.length, 3);
});
