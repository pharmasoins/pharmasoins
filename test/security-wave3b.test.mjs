import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync } from 'node:crypto';
import { generateIdentity, openResponse, sealRequest } from '../clinical/shared/envelope.mjs';
import { createRelayTransport } from '../connector/relay-client.mjs';
import { IntakeStore } from '../connector/intake-store.mjs';
import { validateConnectorConfig } from '../connector/config.mjs';
import { protectTestDirectory } from '../connector/win-security.mjs';
import { createConnectorServer } from '../connector/server.mjs';
import { ConsultationStore } from '../clinical/consultation/store.mjs';
import { createConsultationService } from '../clinical/consultation/service.mjs';
import { mountConsultation } from '../clinical/consultation/http.mjs';
import { createStaffAuth } from '../clinical/consultation/staff-auth.mjs';
import { startVaultServer } from '../scripts/pharmacy-vault-server.mjs';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import { createMemoryRemoteVaultStore, handleRemoteVaultRequest } from '../cloudflare/worker/remote-vault-core.mjs';
import {
  clientIpFromRequest,
  describeRateLimitBackend,
  releaseDurableRateLimit,
  takeDurableRateLimit,
} from '../cloudflare/worker/pages-guard.mjs';
import { onRequest as statusOnRequest } from '../functions/status.js';
import express from 'express';

function makeStaffHash(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

function makeConnectorWorkspace(t) {
  const root = protectTestDirectory(fs.mkdtempSync(path.join(os.tmpdir(), 'sec-w3b-conn-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  const sessionKeyFile = path.join(root, 'session.key');
  const backupKeyFile = path.join(root, 'backup.key');
  const staffAccountsFile = path.join(root, 'staff.json');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(sessionKeyFile, randomBytes(32).toString('base64'), { mode: 0o600 });
  fs.writeFileSync(backupKeyFile, randomBytes(32).toString('base64'), { mode: 0o600 });
  fs.writeFileSync(staffAccountsFile, JSON.stringify({
    format: 'aipharmagent-staff-accounts',
    version: 1,
    accounts: [{
      username: 'pharmacist',
      role: 'pharmacist',
      pharmacyId: 'pharmacie-locale',
      pharmacyName: 'Pharmacie locale',
      hash: makeStaffHash('Local-Test-Pass-2026!'),
    }],
  }), { mode: 0o600 });
  return { root, dataDir, backupDir, sessionKeyFile, backupKeyFile, staffAccountsFile };
}

function rawHttpRequest({ port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('M12 + M13: forged envelopes cannot pre-claim requestId, TTL is clamped, and sealed replies survive restart in SQLite', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-w3b-relay-'));
  const dbPath = path.join(dir, 'intake.sqlite');
  const claims = new IntakeStore(dbPath);
  t.after(() => {
    try { claims.close(); } catch { /* already closed */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Clamp check: extreme 9999 expiry is clamped to <= 15 min from at.
  const atIso = new Date().toISOString();
  const claimedClamp = claims.claimRequestId({
    requestId: 'req_clamp_0000000001',
    expiresAt: '9999-12-31T23:59:59.000Z',
    at: atIso,
  });
  assert.equal(claimedClamp, true);
  const clampedRow = claims.db.prepare('SELECT expires_at FROM intake_replays WHERE request_id = ?')
    .get('req_clamp_0000000001');
  assert.ok(Date.parse(clampedRow.expires_at) <= Date.parse(atIso) + 15 * 60_000 + 1000);

  const identity = await generateIdentity();
  const credentials = {
    connectorId: '11111111-1111-4111-8111-111111111111',
    secret: 's'.repeat(43),
    pharmacyId: 'pharmacie-locale',
  };
  const sealed = await sealRequest({
    pharmacyId: credentials.pharmacyId,
    keyId: identity.keyId,
    recipientPublicJwk: identity.publicJwk,
    operation: 'intake.verifyKey',
    payload: { publicKey: identity.publicJwk },
    requestId: 'req_m12_m13_00000001',
    ttlMs: 60_000,
  });

  // Step 1 (M12): attacker sends tampered envelope carrying the victim's future requestId.
  const forged = {
    requestId: sealed.header.requestId,
    header: { ...sealed.header, expiresAt: '9999-12-31T23:59:59.000Z' },
    envelope: { ...sealed.envelope, ct: 'AAAA' },
  };
  let handlerCalls = 0;
  let sendFail = true;
  const sealedReplies = [];

  const createTransport = () => createRelayTransport({
    relayOrigin: 'https://relay.test',
    credentials,
    identity: { current: identity, previous: [] },
    claims,
    fetchImpl: async (url, init) => {
      if (String(url).includes('/connector/inbox')) {
        return new Response(JSON.stringify({ ok: true, requests: nextBatch }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (sendFail) throw new Error('network-down');
      sealedReplies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    handler: async () => {
      handlerCalls += 1;
      return { ok: true, token: 'handled-once' };
    },
  });

  let nextBatch = [forged];
  const transportBeforeRestart = createTransport();
  await transportBeforeRestart.runOnce({ wait: 0 });
  assert.equal(transportBeforeRestart.status().refused, 1);
  assert.equal(handlerCalls, 0);
  const leakedRow = claims.db.prepare('SELECT request_id FROM intake_replays WHERE request_id = ?')
    .get(sealed.header.requestId);
  assert.equal(leakedRow, undefined, 'forged envelope must not pre-claim requestId');

  // Step 2 (M12 + M13): legitimate request executes once, response send fails (cached to SQLite).
  nextBatch = [{ requestId: sealed.header.requestId, header: sealed.header, envelope: sealed.envelope }];
  await transportBeforeRestart.runOnce({ wait: 0 });
  assert.equal(handlerCalls, 1);
  assert.equal(transportBeforeRestart.status().delivered, 0);

  // Step 3 (M13): new transport instance simulates connector restart (empty pendingResponses Map).
  sendFail = false;
  const transportAfterRestart = createTransport();
  await transportAfterRestart.runOnce({ wait: 0 });
  assert.equal(handlerCalls, 1, 'handler must not rerun after restart when SQLite holds sealed reply');
  assert.equal(transportAfterRestart.status().delivered, 1);
  assert.equal(sealedReplies.length, 1);
  const opened = await openResponse({
    session: sealed.session,
    header: sealedReplies[0].header,
    envelope: sealedReplies[0].envelope,
  });
  assert.equal(opened.payload.token, 'handled-once');

  // Step 4: after acknowledgement, cached response is cleared while requestId remains claimed.
  await transportAfterRestart.runOnce({ wait: 0 });
  assert.equal(handlerCalls, 1);
  assert.equal(transportAfterRestart.status().replayed, 1);
});

test('M14: consultation router and connector enforce strict POST Origin/Sec-Fetch-Site and Host allowlist (421)', async (t) => {
  const store = new ConsultationStore(':memory:');
  t.after(() => store.close());
  const pharmacy = { id: 'pharmacie-locale', name: 'Pharmacie locale', origin: 'https://pharmacie.example' };
  const staffAccounts = {
    pharmacist: {
      pharmacyId: pharmacy.id,
      hash: makeStaffHash('Staff-Test-Pass-2026!'),
      role: 'pharmacist',
    },
  };
  const staffAuth = createStaffAuth({ store, accounts: staffAccounts });
  const service = createConsultationService({ store, pharmacy });
  const app = express();
  mountConsultation(app, {
    store,
    service,
    staffAccounts,
    staffAuth,
    sessionKey: randomBytes(32),
    origin: 'https://pharmacie.example',
    secureCookies: false,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();

  // Host header rebinding refused with 421.
  const badHost = await rawHttpRequest({
    port,
    method: 'GET',
    path: '/consultation/definition',
    headers: { host: 'evil.rebind.example' },
  });
  assert.equal(badHost.status, 421);
  assert.equal(JSON.parse(badHost.body).code, 'host-refused');

  // Missing Origin AND missing Sec-Fetch-Site on POST refused with 403.
  const noOriginPost = await rawHttpRequest({
    port,
    method: 'POST',
    path: '/consultation/api/accounts/register',
    headers: {
      host: `127.0.0.1:${port}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email: 'm14@example.invalid', password: 'Password-Strong-2026!' }),
  });
  assert.equal(noOriginPost.status, 403);
  assert.equal(JSON.parse(noOriginPost.body).code, 'origin-refused');

  // Missing Origin WITH Sec-Fetch-Site: same-origin is accepted.
  const sameOriginFetchSite = await rawHttpRequest({
    port,
    method: 'POST',
    path: '/consultation/api/accounts/register',
    headers: {
      host: `127.0.0.1:${port}`,
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email: 'm14-ok@example.invalid', password: 'Password-Strong-2026!', locale: 'fr' }),
  });
  assert.equal(sameOriginFetchSite.status, 200);

  // Connector server also rejects untrusted Host with 421.
  const connDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-w3b-conn-host-'));
  const staffAccountsFile = path.join(connDir, 'staff.json');
  const saltBuf = randomBytes(16);
  const hashBuf = scryptSync('Local-Test-Pass-2026!', saltBuf, 32);
  fs.writeFileSync(staffAccountsFile, JSON.stringify({
    format: 'aipharmagent-staff-accounts',
    version: 1,
    accounts: [{
      username: 'pharmacist',
      role: 'pharmacist',
      pharmacyId: 'pharmacie-locale',
      pharmacyName: 'Pharmacie locale',
      salt: saltBuf.toString('hex'),
      hash: hashBuf.toString('hex'),
    }],
  }), { mode: 0o600 });
  const conn = createConnectorServer({
    pharmacyId: 'pharmacie-locale',
    pharmacyName: 'Pharmacie locale',
    dataDir: path.join(connDir, 'data'),
    databaseFile: ':memory:',
    backupDir: path.join(connDir, 'backups'),
    stagingDir: path.join(connDir, 'staging'),
    sessionKey: randomBytes(32),
    backupKey: randomBytes(32),
    staffAccountsFile,
    publicOrigin: 'http://127.0.0.1:8790',
    host: '127.0.0.1',
    port: 0,
    environment: 'demonstration',
    mfaRequired: false,
    transports: { localHttp: 'configured', cloudApi: 'not-configured' },
  });
  const connServer = http.createServer(conn.app);
  t.after(async () => {
    await new Promise((resolve) => connServer.close(resolve));
    try { conn.store.close(); } catch { /* already closed */ }
    fs.rmSync(connDir, { recursive: true, force: true });
  });
  await new Promise((resolve) => connServer.listen(0, '127.0.0.1', resolve));
  const connRebind = await rawHttpRequest({
    port: connServer.address().port,
    method: 'GET',
    path: '/connector/status',
    headers: { host: 'evil.rebind.example' },
  });
  assert.equal(connRebind.status, 421);
  assert.equal(JSON.parse(connRebind.body).code, 'host-refused');
});

test('M15: connector refuses non-loopback LAN bind with plaintext http publicOrigin even when allowLocalOrigin=true', (t) => {
  const w = makeConnectorWorkspace(t);
  const base = {
    protectedRoot: w.root,
    pharmacyId: 'pharmacie-locale',
    pharmacyName: 'Pharmacie locale',
    dataDir: w.dataDir,
    backupDir: w.backupDir,
    sessionKeyFile: w.sessionKeyFile,
    backupKeyFile: w.backupKeyFile,
    staffAccountsFile: w.staffAccountsFile,
  };
  let loopOk;
  try {
    loopOk = validateConnectorConfig({
      ...base,
      host: '127.0.0.1',
      publicOrigin: 'http://127.0.0.1:8790',
    }, { allowLocalOrigin: true });
  } catch (err) {
    if (process.platform === 'win32' && err?.message === 'protected-root-parent-acl-too-open') {
      t.skip('Windows TEMP parent ACL blocks validateConnectorConfig outside protected service root');
      return;
    }
    throw err;
  }
  assert.equal(loopOk.host, '127.0.0.1');

  assert.throws(() => validateConnectorConfig({
    ...base,
    host: '192.168.1.50',
    publicOrigin: 'http://127.0.0.1:8790',
  }, { allowLocalOrigin: true }), /public-origin-https-required/);

  const lanTlsOk = validateConnectorConfig({
    ...base,
    host: '192.168.1.50',
    publicOrigin: 'https://pharmacie.example',
  }, { allowLocalOrigin: true });
  assert.equal(lanTlsOk.host, '192.168.1.50');
});

test('M16: LAN Vault enforces single-use pairing codes, proxy-header rejection, auth on pair-code API, and strict file modes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-w3b-vault-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const distDir = path.join(dir, 'dist');
  const vaultDir = path.join(dir, 'vault');
  const srv = await startVaultServer({ dir: vaultDir, distDir, port: 0, host: '127.0.0.1' });
  t.after(() => srv.close());

  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(vaultDir, '.workstation-token')).mode & 0o077, 0);
    assert.equal(fs.statSync(path.join(vaultDir, 'events')).mode & 0o077, 0);
  }

  // Loopback /tableau no longer auto-sets workstation cookie.
  const plainPage = await fetch(`${srv.origin}/tableau`);
  assert.equal(plainPage.status, 200);
  assert.equal(plainPage.headers.get('set-cookie'), null);
  assert.equal((await fetch(`${srv.origin}/api/vault/meta`)).status, 401);

  // Raw workstationToken is refused in ?ws_pair=.
  const rawTokenPair = await fetch(`${srv.origin}/tableau?ws_pair=${srv.workstationToken}`, { redirect: 'manual' });
  assert.equal(rawTokenPair.headers.get('set-cookie'), null);

  // /api/vault/pair-code requires workstation auth AND valid Origin.
  const unauthMint = await fetch(`${srv.origin}/api/vault/pair-code`, {
    method: 'POST',
    headers: { origin: srv.origin },
  });
  assert.equal(unauthMint.status, 401);

  const noOriginMint = await fetch(`${srv.origin}/api/vault/pair-code`, {
    method: 'POST',
    headers: { 'x-ps-vault-workstation': srv.workstationToken },
  });
  assert.equal(noOriginMint.status, 403);

  const mintedRes = await fetch(`${srv.origin}/api/vault/pair-code`, {
    method: 'POST',
    headers: {
      origin: srv.origin,
      'x-ps-vault-workstation': srv.workstationToken,
    },
  });
  assert.equal(mintedRes.status, 200);
  const { pairCode } = await mintedRes.json();
  assert.ok(pairCode && pairCode !== srv.workstationToken);

  // Proxy headers prevent ?ws_pair redemption without consuming the legitimate local code.
  const proxiedPair = await fetch(`${srv.origin}/tableau?ws_pair=${encodeURIComponent(pairCode)}`, {
    headers: { 'x-forwarded-for': '203.0.113.5' },
    redirect: 'manual',
  });
  assert.equal(proxiedPair.headers.get('set-cookie'), null);

  // Single-use ?ws_pair mints cookie once, then fails closed on replay.
  const firstUse = await fetch(`${srv.origin}/tableau?ws_pair=${encodeURIComponent(pairCode)}`, { redirect: 'manual' });
  assert.equal(firstUse.status, 302);
  const setCookie = firstUse.headers.get('set-cookie');
  assert.match(setCookie, /ps_vault_ws=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);

  const secondUse = await fetch(`${srv.origin}/tableau?ws_pair=${encodeURIComponent(pairCode)}`, { redirect: 'manual' });
  assert.equal(secondUse.headers.get('set-cookie'), null);

  if (process.platform !== 'win32') {
    const looseDir = path.join(dir, 'vault-loose');
    fs.mkdirSync(looseDir, { recursive: true, mode: 0o700 });
    const tokFile = path.join(looseDir, '.workstation-token');
    fs.writeFileSync(tokFile, `${'a'.repeat(64)}\n`, { mode: 0o644 });
    fs.chmodSync(tokFile, 0o644);
    await assert.rejects(
      () => startVaultServer({ dir: looseDir, distDir, port: 0, host: '127.0.0.1' }),
      /workstation-token-insecure-permissions/,
    );
  }
});

test('L10: vault-crypto and remote-vault enforce MIN_KDF_ITERATIONS >= 310_000', async () => {
  assert.equal(vaultCrypto.MIN_KDF_ITERATIONS, 310_000);
  await assert.rejects(
    () => vaultCrypto.createVaultMeta({
      pharmacy: { name: 'Pharmacie KDF' },
      passphrase: 'Strong-Test-Passphrase-2026!',
      iterations: 100_000,
    }),
    /vault-kdf-invalid/,
  );

  const valid = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie KDF' },
    passphrase: 'Strong-Test-Passphrase-2026!',
    iterations: 310_000,
  });
  const weakMeta = structuredClone(valid.meta);
  weakMeta.passphraseWrap.kdf.iterations = 100_000;

  const store = createMemoryRemoteVaultStore();
  const env = {
    PUBLIC_ORIGIN: 'https://pharmasoins.ca',
    REMOTE_VAULT_PEPPER: 'test-pepper',
    REMOTE_VAULT_ALLOW_DEV_CODE: 'true',
  };
  // Loopback keeps the isolated dev code available for this KDF-only assertion.
  const startRes = await handleRemoteVaultRequest(new Request('http://127.0.0.1:8796/api/remote-vault/enroll/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:8796' },
    body: JSON.stringify({ email: 'owner@kdf.example', vaultId: valid.meta.vaultId, pharmacyName: 'Pharmacie KDF' }),
  }), env, { store });
  const { devCode } = await startRes.json();

  const completeRes = await handleRemoteVaultRequest(new Request('http://127.0.0.1:8796/api/remote-vault/enroll/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:8796' },
    body: JSON.stringify({
      email: 'owner@kdf.example',
      code: devCode,
      vaultId: valid.meta.vaultId,
      authSalt: vaultCrypto.generateRemoteAuthSalt(),
      clientAuthKey: vaultCrypto.generateRemoteAuthSalt(),
      meta: weakMeta,
    }),
  }), env, { store });
  assert.equal(completeRes.status, 400);
  assert.equal((await completeRes.json()).code, 'meta-invalid');
});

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

test('durable rate limits prefer D1 over env.RL, honour custom windows and release counters', async () => {
  const { db } = makeRateLimitDb();
  const env = { RATE_LIMIT_DB: db, RL: { limit: async () => ({ success: false }) } };
  assert.equal(describeRateLimitBackend({}), 'memory');
  assert.equal(describeRateLimitBackend({ RL: { limit: () => ({ success: true }) } }), 'cf-ratelimit');
  assert.equal(describeRateLimitBackend(env), 'd1');

  const now = Date.now();
  const first = await takeDurableRateLimit(env, 'sec-w3b-bucket', 'key-a', { limit: 2, windowMs: 60_000, now });
  assert.deepEqual(first, { allowed: true, retryAfterSec: 0, backend: 'd1' }, 'D1 wins over a denying env.RL');
  const second = await takeDurableRateLimit(env, 'sec-w3b-bucket', 'key-a', { limit: 2, windowMs: 60_000, now });
  assert.equal(second.allowed, true);
  const third = await takeDurableRateLimit(env, 'sec-w3b-bucket', 'key-a', { limit: 2, windowMs: 60_000, now });
  assert.equal(third.allowed, false);
  assert.equal(third.backend, 'd1');
  assert.ok(third.retryAfterSec >= 1);

  await releaseDurableRateLimit(env, 'sec-w3b-bucket', 'key-a', { windowMs: 60_000, now });
  await releaseDurableRateLimit(env, 'sec-w3b-bucket', 'key-a', { windowMs: 60_000, now });
  const afterRelease = await takeDurableRateLimit(env, 'sec-w3b-bucket', 'key-a', { limit: 2, windowMs: 60_000, now });
  assert.equal(afterRelease.allowed, true, 'releaseDurableRateLimit frees reserved quota');

  const afterWindow = await takeDurableRateLimit(env, 'sec-w3b-bucket', 'key-a', {
    limit: 2,
    windowMs: 60_000,
    now: now + 60_001,
  });
  assert.equal(afterWindow.allowed, true, 'custom window expiry resets the counter');

  const cfOnly = { RL: { limit: async () => ({ success: true }) } };
  assert.deepEqual(
    await takeDurableRateLimit(cfOnly, 'sec-w3b-cf', 'key', { limit: 1, windowMs: 1000, now }),
    { allowed: true, retryAfterSec: 0, backend: 'cf-ratelimit' },
  );
});

test('clientIpFromRequest trusts proxy headers only on loopback and /status exposes its backend', async () => {
  const xff = (url) => new Request(url, { headers: { 'x-forwarded-for': '203.0.113.9' } });
  assert.equal(clientIpFromRequest(xff('https://pharmasoins.ca/api/ai/analyze')), 'unknown');
  assert.equal(clientIpFromRequest(xff('http://127.0.0.1:8788/api/ai/analyze')), '203.0.113.9');
  assert.equal(
    clientIpFromRequest(new Request('https://pharmasoins.ca/api/ai/analyze', {
      headers: { 'cf-connecting-ip': '198.51.100.5', 'x-forwarded-for': '203.0.113.9' },
    })),
    '198.51.100.5',
    'Cloudflare connecting IP is authoritative',
  );

  const { db } = makeRateLimitDb();
  for (const [env, backend] of [
    [{}, 'memory'],
    [{ RL: { limit: () => ({ success: true }) } }, 'cf-ratelimit'],
    [{ RATE_LIMIT_DB: db }, 'd1'],
  ]) {
    const response = await statusOnRequest({ env });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.rateLimitBackend, backend);
    assert.equal(response.headers.get('x-ps-rate-limit-backend'), backend);
  }
});

test('H4 + L14 + L15 + L16 + M20: deploy units, Hermes shim, nginx CSP, connector CLI lifecycle, and CI lockfile hardening', () => {
  const root = path.resolve(import.meta.dirname, '..');

  for (const name of ['mcp', 'ingest', 'curator', 'topics', 'check']) {
    const unit = fs.readFileSync(path.join(root, 'deploy', `aipharmagent-${name}.service`), 'utf8');
    assert.match(unit, /^User=aipharmagent-cg$/m, `${name}: non-root User`);
    assert.match(unit, /^Group=aipharmagent-cg$/m, `${name}: non-root Group`);
    assert.match(unit, /WorkingDirectory=\/opt\/aipharmagent-cg/, `${name}: /opt path`);
    assert.doesNotMatch(unit, /\/root\/aipharmagent-cg/, `${name}: no /root path`);
    assert.doesNotMatch(unit, /^User=root$/m, `${name}: never root`);
    for (const directive of [
      'NoNewPrivileges=true',
      'ProtectSystem=strict',
      'ProtectHome=true',
      'PrivateTmp=true',
      'PrivateDevices=true',
      'ProtectKernelTunables=true',
      'ProtectKernelModules=true',
      'ProtectControlGroups=true',
      'RestrictSUIDSGID=true',
      'RestrictRealtime=true',
      'LockPersonality=true',
      'CapabilityBoundingSet=',
      'SystemCallFilter=@system-service',
    ]) {
      assert.ok(unit.includes(directive), `${name}: missing ${directive}`);
    }
  }

  const shim = fs.readFileSync(path.join(root, 'deploy/hermes/aipharmagent_cycle.sh'), 'utf8');
  if (process.platform !== 'win32') {
    assert.equal(shim.includes('\r'), false, 'shell script uses LF line endings');
  }
  assert.match(shim, /\/opt\/aipharmagent-cg/);
  assert.doesNotMatch(shim, /\/root\/aipharmagent-cg/);
  const execLines = shim.replace(/\r\n/g, '\n').split('\n').filter((line) => line.trim() && !line.trim().startsWith('#')).join('\n');
  assert.equal(/(?:^|\n|\s)(?:\.|source)\s+/.test(execLines), false, 'never sources .env');

  const nginx = fs.readFileSync(path.join(root, 'deploy/nginx-collecte.conf'), 'utf8');
  assert.equal((nginx.match(/add_header Content-Security-Policy "default-src 'none'[^"]*" always;/g) || []).length, 3);
  assert.equal((nginx.match(/add_header Permissions-Policy "[^"]*" always;/g) || []).length, 3);
  assert.equal((nginx.match(/proxy_hide_header Content-Security-Policy;/g) || []).length, 3);

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  for (const dep of ['playwright', 'jsqr', 'pngjs']) {
    const ver = pkg.devDependencies[dep];
    assert.match(ver, /^\d+\.\d+\.\d+$/, `${dep} must stay pinned to an exact semver`);
    assert.equal(lock.packages[`node_modules/${dep}`]?.version, ver);
  }
  const ci = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.doesNotMatch(ci, /npm install\s+--no-save/);
  assert.match(ci, /npx --no-install playwright install --with-deps chromium/);

  const connServer = fs.readFileSync(path.join(root, 'connector/server.mjs'), 'utf8');
  const mkdirIdx = connServer.indexOf('fs.mkdirSync(config.backupDir');
  const snapIdx = connServer.indexOf('snapshotDatabase({');
  assert.ok(mkdirIdx > 0 && snapIdx > mkdirIdx, 'backupDir is created before startup snapshot');
});
