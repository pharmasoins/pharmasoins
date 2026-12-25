import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { onRequest as onFaxWebhook, resetFaxReplayCache } from '../functions/api/telnyx/fax-webhook.js';

const b64 = (bytes) => Buffer.from(bytes).toString('base64');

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

async function signTelnyx(privateKey, timestamp, rawBody) {
  const payload = new TextEncoder().encode(`${timestamp}|${rawBody}`);
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, payload));
  return b64(sig);
}

test('fax webhook deduplicates replays through D1 across isolates and never treats env.RL as a limit:1 backend', async () => {
  const kp = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const rawPubB64 = b64(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)));
  const nowSec = 1_765_000_000;
  const rawJson = JSON.stringify({
    data: {
      id: 'evt-dedup-1',
      event_type: 'fax.delivered',
      occurred_at: '2026-12-05T14:50:00Z',
      payload: {
        fax_id: 'fax-dedup-1',
        connection_id: '1943999888777666555',
        direction: 'outbound',
        status: 'delivered',
      },
    },
  });
  const sig = await signTelnyx(kp.privateKey, String(nowSec), rawJson);
  const makeRequest = () => new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'telnyx-timestamp': String(nowSec),
      'telnyx-signature-ed25519': sig,
    },
    body: rawJson,
  });

  const { db } = makeRateLimitDb();
  // Without SELF_HOSTED_MODE=true, the hosted public instance fails closed with 503.
  const closedRes = await onFaxWebhook({
    request: makeRequest(),
    env: { TELNYX_PUBLIC_KEY: rawPubB64, RATE_LIMIT_DB: db },
    nowSec,
  });
  assert.equal(closedRes.status, 503);
  assert.equal((await closedRes.json()).code, 'webhook-not-configured');

  const d1Env = {
    SELF_HOSTED_MODE: 'true',
    TELNYX_PUBLIC_KEY: rawPubB64,
    TELNYX_FAX_APP_ID: '1943999888777666555',
    RATE_LIMIT_DB: db,
    // A permissive env.RL must never replace the D1 limit:1 dedup guarantee.
    RL: { limit: async () => ({ success: true }) },
  };

  resetFaxReplayCache();
  const first = await onFaxWebhook({ request: makeRequest(), env: d1Env, nowSec });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).duplicate, undefined);

  // Simulate a different isolate: the in-memory replay cache is empty, but D1 still remembers.
  resetFaxReplayCache();
  const replay = await onFaxWebhook({ request: makeRequest(), env: d1Env, nowSec: nowSec + 5 });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).duplicate, true);

  // With no D1, env.RL is not trusted or consumed as a limit:1 dedup store: a fresh isolate accepts the event again.
  let rlCalls = 0;
  const cfOnlyEnv = {
    SELF_HOSTED_MODE: 'true',
    TELNYX_PUBLIC_KEY: rawPubB64,
    RL: {
      limit: async () => {
        rlCalls += 1;
        return { success: true };
      },
    },
  };
  resetFaxReplayCache();
  const cfFirst = await onFaxWebhook({ request: makeRequest(), env: cfOnlyEnv, nowSec });
  assert.equal(cfFirst.status, 200);
  assert.equal((await cfFirst.json()).duplicate, undefined);
  resetFaxReplayCache();
  const cfReplay = await onFaxWebhook({ request: makeRequest(), env: cfOnlyEnv, nowSec: nowSec + 5 });
  assert.equal(cfReplay.status, 200);
  assert.equal((await cfReplay.json()).duplicate, undefined, 'env.RL must not deduplicate fax replays');
  assert.equal(rlCalls, 0, 'env.RL.limit must not be called for per-event replay dedup');
});

test('WO-5: fax webhook rejects oversized chunked streams without content-length and cancels early', async () => {
  const kp = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const rawPubB64 = b64(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)));
  let pulled = 0;
  let canceled = false;
  const chunk = new Uint8Array(32 * 1024).fill(65);
  const body = new ReadableStream({
    pull(controller) {
      pulled += 1;
      if (pulled > 10) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
    },
    cancel() {
      canceled = true;
    },
  });
  const req = new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    duplex: 'half',
  });
  assert.equal(req.headers.get('content-length'), null);
  const res = await onFaxWebhook({ request: req, env: { SELF_HOSTED_MODE: 'true', TELNYX_PUBLIC_KEY: rawPubB64 } });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { ok: false, code: 'payload-too-large' });
  assert.equal(canceled, true, 'oversized stream should cancel early');
  assert.ok(pulled <= 4, `expected early abort after >64KB, pulled ${pulled} chunks`);
});
