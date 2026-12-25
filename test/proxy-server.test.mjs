// Unit & integration tests for proxy/server.mjs (Oracle VPS ca-montreal-1 sovereign proxy).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  HashedIpRateLimiter,
  SpendBudgetTracker,
  createProxyServer,
} from '../proxy/server.mjs';

const TEST_KEY = 'cql-proxy-test-key-0000';

function baseEnv(overrides = {}) {
  return {
    NODE_ENV: 'production',
    AI_PROVIDER: 'cql',
    CQL_BASE_URL: 'https://direct.api.cql.ca/v1',
    CQL_API_KEY: TEST_KEY,
    ALLOWED_ORIGINS: 'https://pharmasoins.ca,https://www.pharmasoins.ca',
    AI_DAILY_BUDGET_CAD: '5.00',
    AI_MONTHLY_BUDGET_CAD: '65.00',
    ...overrides,
  };
}

function mockCqlOk(content = '{"topicLabel":"Test","questions":[]}') {
  return new Response(JSON.stringify({
    model: 'DeepSeek-V4.1-Flash-1214',
    choices: [{ message: { role: 'assistant', content, reasoning_content: 'COT_NEVER_LOG' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 500, prompt_tokens_details: { cached_tokens: 400 }, completion_tokens: 100 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('proxy/server.mjs enforces health, CORS, 256 KB 413, hashed-IP 429, budget 503, and zero-payload logging', async () => {
  const logs = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-proxy-test-'));
  const countersPath = path.join(tmpDir, 'spend-counters.json');
  const budget = new SpendBudgetTracker({ countersPath, dailyBudgetCad: 5.0, monthlyBudgetCad: 65.0, persist: true });
  const limiter = new HashedIpRateLimiter({ perMin: 3, perHour: 10 });

  let lastUpstreamHeaders = null;
  const fetchImpl = async (_url, init) => {
    lastUpstreamHeaders = init?.headers;
    return mockCqlOk();
  };

  const server = createProxyServer(baseEnv({ SPEND_COUNTERS_PATH: countersPath }), {
    fetchImpl,
    logFn: (entry) => logs.push(entry),
    rateLimiter: limiter,
    budgetTracker: budget,
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1. GET /health
    const health = await fetch(`${origin}/health`);
    assert.equal(health.status, 200);
    const hJson = await health.json();
    assert.equal(hJson.ok, true);
    assert.equal(hJson.region, 'ca-montreal-1');
    assert.equal(hJson.provider, 'cql');
    assert.equal(hJson.upstream, 'direct.api.cql.ca');
    assert.equal(JSON.stringify(hJson).includes(TEST_KEY), false);

    // 2. Disallowed Origin rejected with 403; missing Origin on POST /api/ai/* rejected with 403 (P2-1)
    const badCors = await fetch(`${origin}/api/ai/status`, { headers: { origin: 'https://evil.example' } });
    assert.equal(badCors.status, 403);
    const noOriginPost = await fetch(`${origin}/api/ai/questions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locale: 'fr', category: 'consultation', motif: 'Toux' }),
    });
    assert.equal(noOriginPost.status, 403);
    assert.equal((await noOriginPost.json()).code, 'origin-required');

    // 3. Allowed Origin preflight succeeds
    const preflight = await fetch(`${origin}/api/ai/questions`, {
      method: 'OPTIONS',
      headers: { origin: 'https://pharmasoins.ca' },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://pharmasoins.ca');

    // 4. Synthetic sentinel payload processed with scrubbed upstream headers & zero log/disk leaks
    const sentinel = 'PHARMASOINS_ZDR_SENTINEL_84729';
    const qRes = await fetch(`${origin}/api/ai/questions`, {
      method: 'POST',
      headers: {
        origin: 'https://pharmasoins.ca',
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.55',
        cookie: 'secret=cookie',
        'user-agent': 'Browser-UA-Test',
      },
      body: JSON.stringify({ locale: 'fr', category: 'consultation', motif: sentinel }),
    });
    assert.equal(qRes.status, 200);
    assert.equal(lastUpstreamHeaders['User-Agent'], 'Pharmasoins-Proxy/1.0');
    assert.equal(lastUpstreamHeaders['X-Forwarded-For'], undefined);
    assert.equal(lastUpstreamHeaders.Cookie, undefined);

    const logBlob = JSON.stringify(logs);
    assert.equal(logBlob.includes(sentinel), false, 'logs must never contain request text');
    assert.equal(logBlob.includes('203.0.113.55'), false, 'logs must never contain raw client IP');
    assert.equal(logBlob.includes(TEST_KEY), false, 'logs must never contain CQL_API_KEY');
    assert.equal(logBlob.includes('COT_NEVER_LOG'), false, 'logs must never contain reasoning_content');
    assert.equal(fs.existsSync(countersPath), true);
    const countersRaw = fs.readFileSync(countersPath, 'utf8');
    assert.equal(countersRaw.includes(sentinel), false, 'spend-counters.json must never contain clinical text');
    assert.equal(countersRaw.includes('203.0.113.55'), false, 'spend-counters.json must never contain IPs');

    // 5. > 256 KB request body rejected with 413
    const bigRes = await fetch(`${origin}/api/ai/questions`, {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'a'.repeat(270_000) }),
    });
    assert.equal(bigRes.status, 413);

    // 6. Rate limiter triggers 429 on 4th POST within 1 min from same hashed IP (perMin = 3)
    await fetch(`${origin}/api/ai/questions`, {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.55' },
      body: JSON.stringify({ locale: 'fr', motif: 'toux' }),
    });
    await fetch(`${origin}/api/ai/questions`, {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.55' },
      body: JSON.stringify({ locale: 'fr', motif: 'fievre' }),
    });
    const rl429 = await fetch(`${origin}/api/ai/questions`, {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.55' },
      body: JSON.stringify({ locale: 'fr', motif: 'mal de gorge' }),
    });
    assert.equal(rl429.status, 429);
    assert.ok(rl429.headers.get('retry-after'));

    // 7. Budget circuit breaker returns 503 when daily cap exceeded
    budget.record({ promptTokens: 1000, cachedTokens: 0, completionTokens: 1000, estimatedCostCad: 6.0 });
    const overBudget = await fetch(`${origin}/api/ai/questions`, {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.99' },
      body: JSON.stringify({ locale: 'fr', motif: 'sinusite' }),
    });
    assert.equal(overBudget.status, 503);
    assert.equal((await overBudget.json()).code, 'ai-budget-exceeded');
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createProxyServer fails fast on Cloudflare-proxied api.cql.ca or missing CQL_API_KEY', () => {
  assert.throws(() => createProxyServer(baseEnv({ CQL_BASE_URL: 'https://api.cql.ca/v1' })), /direct\.api\.cql\.ca/);
  assert.throws(() => createProxyServer(baseEnv({ CQL_API_KEY: '' })), /CQL_API_KEY/);
});
