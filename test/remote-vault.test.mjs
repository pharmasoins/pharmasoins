import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import * as clinicalMetrics from '../clinical/shared/clinical-metrics.mjs';
import * as vaccDomain from '../clinical/shared/vaccination-domain.mjs';
import { standaloneDefinition } from '../clinical/consultation/handoff-definition.mjs';
import {
  createSharedMemoryStore,
  MemoryVaultAdapter,
  RemoteCloudAdapter,
  HybridMirrorAdapter,
  detectCloudSyncedFolderName,
  readIdlePrefs,
  writeIdlePrefs,
  setActiveVaultSession,
  peekActiveVaultSession,
  VAULT_ACTIVE_SESSION_KEY,
} from '../site/vault-adapters.js';
import { PharmacyVault } from '../site/pharmacy-vault.js';
import { ART77_MANDATE_SHA256, ART77_MANDATE_VERSION } from '../clinical/shared/privacy-governance.mjs';

function signedComplianceAttestation(vaultId, overrides = {}) {
  return {
    vaultId,
    version: ART77_MANDATE_VERSION,
    sha256: ART77_MANDATE_SHA256,
    termsVersion: '2026-12-04-v1',
    accepted: true,
    declaredAuthority: true,
    pharmacyName: 'Pharmacie Test Conformité',
    rprpName: 'Dre Jeanne RPRP',
    rprpTitle: 'Pharmacienne propriétaire / RPRP',
    rprpEmail: 'rprp@pharmacie.example',
    neq: '1234567890',
    scopes: { hostedAi: true, smsLink: true, zeroKnowledgeRelay: true },
    acceptedAt: new Date().toISOString(),
    ...overrides,
  };
}
import {
  createMemoryRemoteVaultStore,
  createFsRemoteVaultStore,
  createD1RemoteVaultStore,
  handleRemoteVaultRequest,
  isDevOtpCodeAllowed,
} from '../cloudflare/worker/remote-vault-core.mjs';
import { resetPagesRateLimits, takeDurableRateLimits } from '../cloudflare/worker/pages-guard.mjs';
import { hmacSha256 } from '../cloudflare/worker/util.mjs';
import { onRequest as onPlacesDetail } from '../functions/api/places/detail.js';
import { onRequest as onPlacesSearch } from '../functions/api/places/search.js';

const MODULES = {
  crypto: vaultCrypto,
  metrics: clinicalMetrics,
  definitions: { fr: standaloneDefinition('fr') },
  vaccDomain,
};

const SAMPLE_FORM = {
  version: 1,
  locale: 'fr',
  intent: 'symptoms',
  identity: {
    firstName: 'Camille',
    lastName: 'Distante',
    phone: '5145550177',
    ramq: 'DISC89051200',
    sex: 'female',
    dateOfBirth: '1989-05-12',
  },
  answers: {
    reason: 'Renouvellement ordonnance',
    forSelf: 'yes',
  },
};

function memorySessionStorageMock() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeCookieJarFetch(handler) {
  const cookies = new Map();
  return async (url, init = {}) => {
    const u = new URL(url, 'https://pharmasoins.ca');
    const hdrs = new Headers(init.headers || {});
    if (init.method && init.method !== 'GET' && init.method !== 'HEAD') {
      hdrs.set('origin', u.origin);
    }
    if (cookies.size) {
      hdrs.set('cookie', [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; '));
    }
    const req = new Request(u.href, {
      method: init.method || 'GET',
      headers: hdrs,
      body: init.body,
    });
    const res = await handler(req);
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const [pair] = sc.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) {
        const name = pair.slice(0, eq).trim();
        const val = pair.slice(eq + 1).trim();
        if (!val || /Max-Age=0\b/i.test(sc)) cookies.delete(name);
        else cookies.set(name, val);
      }
    }
    return res;
  };
}

test('split-key derivation, sync token sealing, recovery rotation, and direct-mode remote guard', async () => {
  assert.throws(() => vaultCrypto.normalizeRemoteEmail('invalid-email'), /remote-email-invalid/);
  assert.equal(vaultCrypto.normalizeRemoteEmail('  Pharma@Example.CA  '), 'pharma@example.ca');

  const saltA = vaultCrypto.generateRemoteAuthSalt();
  const saltB = vaultCrypto.generateRemoteAuthSalt();
  assert.notEqual(saltA, saltB);

  const authA1 = await vaultCrypto.deriveRemoteAuthKey({
    email: 'Pharma@Example.CA',
    passphrase: 'StrongPharmacyPassword2026!',
    authSalt: saltA,
    iterations: 310_000,
  });
  const authA2 = await vaultCrypto.deriveRemoteAuthKey({
    email: 'pharma@example.ca',
    passphrase: 'StrongPharmacyPassword2026!',
    authSalt: saltA,
    iterations: 310_000,
  });
  const authWrong = await vaultCrypto.deriveRemoteAuthKey({
    email: 'other@example.ca',
    passphrase: 'StrongPharmacyPassword2026!',
    authSalt: saltA,
    iterations: 310_000,
  });
  assert.equal(authA1, authA2);
  assert.notEqual(authA1, authWrong);

  const adapter = new MemoryVaultAdapter(createSharedMemoryStore());
  const { vault } = await PharmacyVault.create({
    adapter,
    pharmacy: { name: 'Pharmacie Test' },
    accessMode: 'direct',
    acknowledgeDirectOpenRisk: true,
    modules: MODULES,
  });
  assert.equal(vault.idleTimeoutMs, 0, 'inactivity timeout is off by default');

  const pwRes = await vault.setPasswordProtection({
    enabled: true,
    currentSecret: '',
    newPassphrase: 'RemotePassword2026!',
    iterations: 310_000,
    rotateRecovery: true,
  });
  assert.equal(pwRes.accessMode, 'passphrase');
  assert.match(pwRes.recoveryKey, /^PS-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ-]+$/);

  const rawToken = 'a'.repeat(64);
  await vault.configureRemoteSync({ enabled: true, email: 'pharma@example.ca', syncToken: rawToken });
  assert.equal(await vault.getRemoteSyncToken(), rawToken);
  await assert.rejects(
    () => vault.setPasswordProtection({ enabled: false, currentSecret: 'RemotePassword2026!' }),
    /vault-remote-requires-password/,
  );

  await vault.configureRemoteSync({ enabled: false });
  assert.equal(await vault.getRemoteSyncToken(), '');
  await vault.setPasswordProtection({ enabled: false, currentSecret: 'RemotePassword2026!' });
  assert.equal(vault.meta.accessMode, 'direct');
  vault.lock('test-done');
});

test('every auto-lock choice offered in Settings is saved and read back unchanged', async () => {
  const html = await fs.readFile(new URL('../site/tableau.html', import.meta.url), 'utf8');
  const select = html.match(/<select id="vault-idle-timeout">([\s\S]*?)<\/select>/)?.[1] ?? '';
  const choices = [...select.matchAll(/<option value="(\d+)"/g)].map((match) => Number(match[1]));
  assert.ok(choices.includes(15 * 60_000), 'the recommended 15-minute choice is offered');

  const prevLocal = globalThis.localStorage;
  globalThis.localStorage = memorySessionStorageMock();
  try {
    const vaultId = 'b'.repeat(32);
    for (const idleTimeoutMs of choices) {
      assert.deepEqual(writeIdlePrefs(vaultId, { idleTimeoutMs }), { idleTimeoutMs });
      assert.deepEqual(readIdlePrefs(vaultId), { idleTimeoutMs });
    }
  } finally {
    globalThis.localStorage = prevLocal;
  }
});

test('idle timeout defaults to 0 across sessionStorage and locks cleanly when configured', async () => {
  const prevSession = globalThis.sessionStorage;
  const prevLocal = globalThis.localStorage;
  globalThis.sessionStorage = memorySessionStorageMock();
  globalThis.localStorage = memorySessionStorageMock();
  try {
    assert.deepEqual(readIdlePrefs('a'.repeat(32)), { idleTimeoutMs: 0 });
    writeIdlePrefs('a'.repeat(32), { idleTimeoutMs: 3_600_000 });
    assert.deepEqual(readIdlePrefs('a'.repeat(32)), { idleTimeoutMs: 3_600_000 });
    assert.equal(detectCloudSyncedFolderName('OneDrive - Pharmacie'), true);
    assert.equal(detectCloudSyncedFolderName('Pharmasoins-Partage'), false);

    setActiveVaultSession({ mode: 'folder', secret: 'SecretPass1234!', direct: false, idleTimeoutMs: 0 });
    const rawZero = JSON.parse(globalThis.sessionStorage.getItem(VAULT_ACTIVE_SESSION_KEY));
    rawZero.updatedAt = Date.now() - (5 * 60 * 60_000);
    globalThis.sessionStorage.setItem(VAULT_ACTIVE_SESSION_KEY, JSON.stringify(rawZero));
    assert.ok(peekActiveVaultSession(), '0ms idle timeout survives 5 hours within the tab');

    setActiveVaultSession({ mode: 'folder', secret: 'SecretPass1234!', direct: false, idleTimeoutMs: 1_800_000 });
    const rawTimed = JSON.parse(globalThis.sessionStorage.getItem(VAULT_ACTIVE_SESSION_KEY));
    rawTimed.updatedAt = Date.now() - (2 * 60 * 60_000);
    globalThis.sessionStorage.setItem(VAULT_ACTIVE_SESSION_KEY, JSON.stringify(rawTimed));
    assert.equal(peekActiveVaultSession(), null, 'explicit idle timeout expires stale session');

    const adapter = new MemoryVaultAdapter(createSharedMemoryStore());
    let lockReason = '';
    const { vault } = await PharmacyVault.create({
      adapter,
      pharmacy: { name: 'Pharmacie Idle' },
      passphrase: 'IdlePassword2026!',
      iterations: 310_000,
      modules: MODULES,
      onLock: (reason) => { lockReason = reason; },
    });
    vault.setIdleTimeoutMs(40);
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(vault.locked, true);
    assert.equal(lockReason, 'idle-timeout');
  } finally {
    globalThis.sessionStorage = prevSession;
    globalThis.localStorage = prevLocal;
  }
});

test('remote-vault-core enforces zero-knowledge, security guards, lockout, and FS + D1+R2 stores', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-vault-fs-'));
  try {
    const stores = [
      { name: 'memory', store: createMemoryRemoteVaultStore() },
      { name: 'fs', store: createFsRemoteVaultStore(dir) },
    ];
    for (const { name, store } of stores) {
      resetPagesRateLimits();
      // Non-loopback enrollment sends the code through Resend; capture it from the mocked mail.
      const sentMail = [];
      const mailFetch = async (_url, init) => {
        sentMail.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ id: 'remote-code-mail' }), { status: 200 });
      };
      const env = {
        PUBLIC_ORIGIN: 'https://pharmasoins.ca',
        REMOTE_VAULT_PEPPER: 'test-pepper-0123456789abcdef0123456789',
        RESEND_API_KEY: 're_remote_vault_test_key',
        REMOTE_VAULT_ALLOW_DEV_CODE: 'true',
      };
      const noStoreRes = await handleRemoteVaultRequest(new Request('https://pharmasoins.ca/api/remote-vault/status'), env, { store: null });
      assert.equal(noStoreRes.status, 200);
      assert.equal((await noStoreRes.json()).configured, false);

      const csrfRes = await handleRemoteVaultRequest(new Request('https://pharmasoins.ca/api/remote-vault/auth-params', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
        body: JSON.stringify({ email: 'a@b.ca' }),
      }), env, { store });
      assert.equal(csrfRes.status, 403, `${name}: cross-origin refused`);

      const localAdapter = new MemoryVaultAdapter(createSharedMemoryStore());
      const pass = 'VaultRemoteTest2026!';
      const { vault } = await PharmacyVault.create({
        adapter: localAdapter,
        pharmacy: { name: `Pharmacie ${name}` },
        passphrase: pass,
        iterations: 310_000,
        modules: MODULES,
      });
      const created1 = await vault.dispatch('pharmacy-case-create', {
        firstName: 'Camille',
        lastName: 'Distante',
        phone: '5145550177',
        sex: 'female',
        dateOfBirth: '1989-05-12',
        ramq: 'DISC89051200',
        reason: 'Renouvellement ordonnance',
      });
      assert.equal(created1.ok, true);

      const fetcher = makeCookieJarFetch((req) => handleRemoteVaultRequest(req, env, { store, fetchImpl: mailFetch }));
      const startRes = await fetcher('https://pharmasoins.ca/api/remote-vault/enroll/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'Owner@Pharmacie.CA', vaultId: vault.meta.vaultId, pharmacyName: 'Pharmacie Test' }),
      });
      const startJson = await startRes.json();
      assert.equal(startJson.ok, true);
      assert.equal(startJson.devCode, undefined, 'non-loopback enrollment never returns a dev code');
      const mailedCode = (String(sentMail.at(-1)?.text ?? '').match(/\b\d{6}\b/) ?? [])[0];
      assert.match(mailedCode, /^\d{6}$/);

      const directMeta = { ...vault.meta, accessMode: 'direct', directKey: 'bad' };
      const rejectDirect = await fetcher('https://pharmasoins.ca/api/remote-vault/enroll/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'owner@pharmacie.ca',
          code: mailedCode,
          vaultId: vault.meta.vaultId,
          authSalt: vaultCrypto.generateRemoteAuthSalt(),
          clientAuthKey: vaultCrypto.generateRemoteAuthSalt(),
          meta: directMeta,
        }),
      });
      assert.equal(rejectDirect.status, 400);

      const authSalt = vaultCrypto.generateRemoteAuthSalt();
      const clientAuthKey = await vaultCrypto.deriveRemoteAuthKey({
        email: 'owner@pharmacie.ca',
        passphrase: pass,
        authSalt,
        iterations: 310_000,
      });
      const completeRes = await fetcher('https://pharmasoins.ca/api/remote-vault/enroll/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'owner@pharmacie.ca',
          code: mailedCode,
          vaultId: vault.meta.vaultId,
          authSalt,
          clientAuthKey,
          meta: vault.meta,
          complianceAttestation: signedComplianceAttestation(vault.meta.vaultId),
        }),
      });
      const completeJson = await completeRes.json();
      assert.equal(completeJson.ok, true);
      assert.match(completeJson.syncToken, /^[a-f0-9]{64}$/);

      // Reject plaintext upload
      const plainPut = await fetcher('https://pharmasoins.ca/api/remote-vault/events/2026-12/bad.enc', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-ps-remote-sync': completeJson.syncToken },
        body: JSON.stringify({ form: { firstName: 'Leak' }, iv: 'x', ct: 'y' }),
      });
      assert.equal(plainPut.status, 400);

      // Logout clears session cookie; fresh login authenticates off-site and returns authSalt (fake salt for unknown email)
      await fetcher('https://pharmasoins.ca/api/remote-vault/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const unknownSalt1 = await (await fetcher('https://pharmasoins.ca/api/remote-vault/auth-params', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'nobody@pharmacie.ca' }),
      })).json();
      const unknownSalt2 = await (await fetcher('https://pharmasoins.ca/api/remote-vault/auth-params', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'nobody@pharmacie.ca' }),
      })).json();
      assert.equal(unknownSalt1.authSalt, unknownSalt2.authSalt);

      const realSalt = await (await fetcher('https://pharmasoins.ca/api/remote-vault/auth-params', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@pharmacie.ca' }),
      })).json();
      assert.equal(realSalt.authSalt, authSalt);

      // 5 wrong logins trigger 429 lockout
      for (let i = 0; i < 5; i += 1) {
        const failRes = await fetcher('https://pharmasoins.ca/api/remote-vault/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'owner@pharmacie.ca', clientAuthKey: 'wrong'.repeat(6) }),
        });
        assert.equal(failRes.status, i < 4 ? 401 : 429);
      }

      // Reset lockout directly in test store and clear the per-IP failure gate to verify 2FA login + trusted device flow.
      await store.updateAccount(vault.meta.vaultId, { failedAttempts: 0, lockedUntil: 0 });
      resetPagesRateLimits();
      const sentCountBeforeLogin = sentMail.length;
      const loginRes = await fetcher('https://pharmasoins.ca/api/remote-vault/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@pharmacie.ca', clientAuthKey }),
      });
      const loginJson = await loginRes.json();
      assert.equal(loginJson.ok, true);
      assert.equal(loginJson.mfaRequired, true, `${name}: new browser requires 2FA OTP`);
      assert.match(loginJson.challengeId, /^[a-f0-9]{32}$/);
      assert.equal(sentMail.length, sentCountBeforeLogin + 1, `${name}: login sends 6-digit OTP email`);
      const loginCode = (String(sentMail.at(-1)?.text ?? '').match(/\b\d{6}\b/) ?? [])[0];
      assert.match(loginCode, /^\d{6}$/);

      // Unverified login has no session yet.
      const preVerifyMeta = await fetcher('https://pharmasoins.ca/api/remote-vault/meta');
      assert.equal(preVerifyMeta.status, 401);

      // Wrong 2FA code fails cleanly, then valid code with trustDevice=true opens session + trusted-device cookies.
      const badVerify = await fetcher('https://pharmasoins.ca/api/remote-vault/login/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@pharmacie.ca', challengeId: loginJson.challengeId, code: '000000' }),
      });
      assert.equal(badVerify.status, 400);
      assert.equal((await badVerify.json()).code, 'code-invalid');

      const verifyRes = await fetcher('https://pharmasoins.ca/api/remote-vault/login/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'owner@pharmacie.ca',
          challengeId: loginJson.challengeId,
          code: loginCode,
          trustDevice: true,
        }),
      });
      const verifyJson = await verifyRes.json();
      assert.equal(verifyJson.ok, true);
      assert.equal(verifyJson.trustedDevice, true);

      // Offline-first HybridMirrorAdapter tests
      await vault.configureRemoteSync({ enabled: true, email: 'owner@pharmacie.ca', syncToken: completeJson.syncToken });
      let networkDown = true;
      const flakyFetch = async (url, init = {}) => {
        if (networkDown) throw new Error('network-down');
        return fetcher(url, init);
      };
      const remoteAdapter = new RemoteCloudAdapter({ baseUrl: 'https://pharmasoins.ca', syncToken: completeJson.syncToken, fetchImpl: flakyFetch });
      const hybrid = new HybridMirrorAdapter({ localAdapter, remoteAdapter });
      vault.adapter = hybrid;
      const created2 = await vault.dispatch('pharmacy-case-create', {
        firstName: 'Jean',
        lastName: 'HorsLigne',
        phone: '5145550188',
        sex: 'male',
        dateOfBirth: '1985-03-04',
        ramq: 'HORJ85030400',
        reason: 'Hors ligne au labo',
      });
      assert.equal(created2.ok, true);
      assert.equal(hybrid.remoteState, 'offline', 'local write succeeds even when remote is down');
      assert.equal(vault.cases.size, 2);

      networkDown = false;
      const syncStats = await hybrid.syncMirror();
      assert.equal(syncStats.ok, true);
      assert.ok(syncStats.pushedEvents >= 2);
      assert.equal(hybrid.remoteState, 'synced');

      // Remote browser unlocks using cookie session only (zero syncToken needed!) and creates a new case
      const remoteBrowserAdapter = new RemoteCloudAdapter({ baseUrl: 'https://pharmasoins.ca', fetchImpl: fetcher });
      const remoteVault = await PharmacyVault.unlock({ adapter: remoteBrowserAdapter, secret: pass, modules: MODULES });
      assert.equal(remoteVault.cases.size, 2);
      const createdRemote = await remoteVault.dispatch('pharmacy-case-create', {
        firstName: 'Paul',
        lastName: 'Distant',
        phone: '5145550199',
        sex: 'male',
        dateOfBirth: '1990-01-15',
        ramq: 'DISP90011500',
        reason: 'Créé à distance',
      });
      assert.equal(createdRemote.ok, true);

      await vault.syncNow();
      assert.equal(vault.cases.size, 3, 'lab hybrid adapter pulls remote-created consultation');

      // Trusted browser skips OTP after logout, GET /sessions reports counts, and revoke-all forces fresh 2FA.
      await fetcher('https://pharmasoins.ca/api/remote-vault/logout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const trustedLogin = await fetcher('https://pharmasoins.ca/api/remote-vault/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@pharmacie.ca', clientAuthKey }),
      });
      const trustedJson = await trustedLogin.json();
      assert.equal(trustedJson.ok, true);
      assert.equal(trustedJson.mfaRequired, false, `${name}: trusted browser skips OTP`);
      assert.equal(trustedJson.trustedDevice, true);

      const sessCountRes = await handleRemoteVaultRequest(new Request('https://pharmasoins.ca/api/remote-vault/sessions', {
        method: 'GET',
        headers: { 'x-ps-remote-sync': completeJson.syncToken },
      }), env, { store });
      assert.equal(sessCountRes.status, 200);
      const sessCounts = await sessCountRes.json();
      assert.equal(sessCounts.activeSessions, 1);
      assert.equal(sessCounts.trustedDevices, 1);

      const revokeRes = await handleRemoteVaultRequest(new Request('https://pharmasoins.ca/api/remote-vault/sessions/revoke-all', {
        method: 'POST',
        headers: {
          origin: 'https://pharmasoins.ca',
          'content-type': 'application/json',
          'x-ps-remote-sync': completeJson.syncToken,
        },
        body: JSON.stringify({ notifyEmail: 'owner@pharmacie.ca' }),
      }), env, { store, fetchImpl: mailFetch });
      assert.equal(revokeRes.status, 200);
      const revokedJson = await revokeRes.json();
      assert.equal(revokedJson.activeSessions, 0);
      assert.equal(revokedJson.trustedDevices, 0);
      assert.equal((await fetcher('https://pharmasoins.ca/api/remote-vault/meta')).status, 401);

      // Next login from same cookie jar requires 2FA again because trusted device was revoked.
      const afterRevokeLogin = await fetcher('https://pharmasoins.ca/api/remote-vault/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@pharmacie.ca', clientAuthKey }),
      });
      assert.equal((await afterRevokeLogin.json()).mfaRequired, true);

      // Delete remote account + verify login fails afterward
      const delRes = await fetcher('https://pharmasoins.ca/api/remote-vault/account', {
        method: 'DELETE',
        headers: { 'x-ps-remote-sync': completeJson.syncToken },
      });
      assert.equal(delRes.status, 200);
      const afterDelLogin = await fetcher('https://pharmasoins.ca/api/remote-vault/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@pharmacie.ca', clientAuthKey }),
      });
      assert.equal(afterDelLogin.status, 401);

      vault.lock('done');
      remoteVault.lock('done');
    }

    // Smoke-check D1+R2 store wrapper SQL binding contract with mock DB + R2
    const ops = [];
    const r2 = new Map();
    const mockDb = {
      prepare(sql) {
        return {
          bind(...args) {
            ops.push({ sql, args });
            return {
              first: async () => null,
              all: async () => ({ results: [] }),
              run: async () => ({ success: true }),
            };
          },
        };
      },
    };
    const mockR2 = {
      put: async (k, v) => r2.set(k, v),
      get: async (k) => (r2.has(k) ? { text: async () => r2.get(k) } : null),
      delete: async (k) => r2.delete(k),
    };
    const d1Store = createD1RemoteVaultStore(mockDb, mockR2);
    await d1Store.putBlob({ vaultId: 'b'.repeat(32), blobKey: 'snapshot', kind: 'snapshot', payloadText: '{"v":1}', updatedAt: 100 });
    assert.equal(r2.get(`vaults/${'b'.repeat(32)}/snapshot.json`), '{"v":1}');
    assert.ok(ops.some((o) => o.sql.includes('INSERT INTO remote_vault_blobs')));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('remote-vault never leaks dev codes off-loopback, does not enumerate emails, requires re-enroll auth, and isolates login lockouts per IP', async () => {
  resetPagesRateLimits();
  const loopback = 'http://127.0.0.1:8796';
  const publicOrigin = 'https://pharmasoins.ca';
  const pass = 'RemoteVaultGuard2026!';
  const created = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Remote Guard' },
    passphrase: pass,
    iterations: 310_000,
  });
  const vaultId = created.meta.vaultId;
  const email = 'guard@pharmacie.example';
  const authSalt = vaultCrypto.generateRemoteAuthSalt();
  const clientAuthKey = await vaultCrypto.deriveRemoteAuthKey({ email, passphrase: pass, authSalt, iterations: 310_000 });

  const env = {
    PUBLIC_ORIGIN: publicOrigin,
    REMOTE_VAULT_PEPPER: 'guard-pepper-0123456789abcdef012345678',
    REMOTE_VAULT_ALLOW_DEV_CODE: 'true',
  };
  const store = createMemoryRemoteVaultStore();
  const call = (url, body) => handleRemoteVaultRequest(new Request(`${url}`, {
    method: 'POST',
    headers: { origin: new URL(url).origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), env, { store });
  const jar = makeCookieJarFetch((req) => handleRemoteVaultRequest(req, env, { store }));

  // Non-loopback live origin must refuse an unconfigured email provider without leaking a dev code.
  const leakRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/enroll/start`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'leak@pharmacie.example', vaultId: 'a'.repeat(32) }),
  }), env, { store });
  assert.equal(leakRes.status, 503);
  const leakBody = await leakRes.json();
  assert.equal(leakBody.code, 'email-unavailable');
  assert.equal('devCode' in leakBody, false);
  assert.doesNotMatch(JSON.stringify(leakBody), /devCode|[a-f0-9]{6}/i);

  // Enroll on loopback so the isolated dev code is available and the session cookie is captured.
  const start = await jar(`${loopback}/api/remote-vault/enroll/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, vaultId }),
  });
  assert.equal(start.status, 200);
  const { devCode } = await start.json();
  assert.match(devCode, /^\d{6}$/);
  const complete = await jar(`${loopback}/api/remote-vault/enroll/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email,
      code: devCode,
      vaultId,
      authSalt,
      clientAuthKey,
      meta: created.meta,
      complianceAttestation: signedComplianceAttestation(vaultId),
    }),
  });
  assert.equal(complete.status, 200);
  assert.equal((await complete.json()).ok, true);

  // An already-registered email with a different vault id returns 200, never 409/email-in-use.
  const nonEnumeration = await call(`${publicOrigin}/api/remote-vault/enroll/start`, {
    email,
    vaultId: 'b'.repeat(32),
  });
  assert.equal(nonEnumeration.status, 200);
  const nonEnumerationBody = await nonEnumeration.json();
  assert.equal(nonEnumerationBody.ok, true);
  assert.equal(nonEnumerationBody.simulated, false);
  assert.match(nonEnumerationBody.challengeId, /^[a-f0-9]{32}$/);

  // Existing vault re-enrollment requires a session cookie or a sync token.
  const startNoAuth = await call(`${publicOrigin}/api/remote-vault/enroll/start`, { email, vaultId });
  assert.equal(startNoAuth.status, 401);
  assert.equal((await startNoAuth.json()).code, 'reenroll-auth-required');
  const completeNoAuth = await call(`${publicOrigin}/api/remote-vault/enroll/complete`, {
    email,
    code: '123456',
    vaultId,
    authSalt: vaultCrypto.generateRemoteAuthSalt(),
    clientAuthKey: vaultCrypto.generateRemoteAuthSalt(),
    meta: created.meta,
  });
  assert.equal(completeNoAuth.status, 401);
  assert.equal((await completeNoAuth.json()).code, 'reenroll-auth-required');

  // The session issued at enrollment authenticates a later re-enroll flow.
  const authedStart = await jar(`${loopback}/api/remote-vault/enroll/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, vaultId }),
  });
  assert.equal(authedStart.status, 200);
  const { devCode: reenrollCode } = await authedStart.json();
  assert.match(reenrollCode, /^\d{6}$/);
  const nextAuthSalt = vaultCrypto.generateRemoteAuthSalt();
  const nextClientAuthKey = await vaultCrypto.deriveRemoteAuthKey({ email, passphrase: pass, authSalt: nextAuthSalt, iterations: 310_000 });
  const authedComplete = await jar(`${loopback}/api/remote-vault/enroll/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email,
      code: reenrollCode,
      vaultId,
      authSalt: nextAuthSalt,
      clientAuthKey: nextClientAuthKey,
      meta: created.meta,
    }),
  });
  assert.equal(authedComplete.status, 200);
  assert.equal((await authedComplete.json()).ok, true);

  // Per-IP failure lockout must never lock out a different IP.
  resetPagesRateLimits();
  for (let i = 0; i < 5; i += 1) {
    const failRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.10' },
      body: JSON.stringify({ email, clientAuthKey: 'wrong'.repeat(8) }),
    }), env, { store });
    assert.equal(failRes.status, i < 4 ? 401 : 429, `attempt ${i + 1}`);
    if (i === 4) assert.equal((await failRes.json()).code, 'signin-locked');
  }

  const loginSentMail = [];
  const loginMailFetch = async (_url, init) => {
    loginSentMail.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: 'login-otp' }), { status: 200 });
  };
  const envWithMail = { ...env, RESEND_API_KEY: 're_test_key_123456' };
  const otherIpLogin = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.20' },
    body: JSON.stringify({ email, clientAuthKey: nextClientAuthKey }),
  }), envWithMail, { store, fetchImpl: loginMailFetch });
  assert.equal(otherIpLogin.status, 200);
  const otherIpBody = await otherIpLogin.json();
  assert.equal(otherIpBody.ok, true);
  assert.equal(otherIpBody.mfaRequired, true);
  assert.equal(otherIpLogin.headers.get('set-cookie'), null, 'no session cookie before 2FA verification');

  const verifyCode = (String(loginSentMail.at(-1)?.text ?? '').match(/\b\d{6}\b/) ?? [])[0];
  assert.match(verifyCode, /^\d{6}$/);
  const otherIpVerify = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/login/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.20' },
    body: JSON.stringify({ email, challengeId: otherIpBody.challengeId, code: verifyCode }),
  }), envWithMail, { store });
  assert.equal(otherIpVerify.status, 200);
  assert.equal((await otherIpVerify.json()).ok, true);
  const maxAgeMatch = /Max-Age=(\d+)/i.exec(otherIpVerify.headers.get('set-cookie') ?? '');
  assert.ok(maxAgeMatch && Number(maxAgeMatch[1]) > 0 && Number(maxAgeMatch[1]) <= 12 * 3600,
    `remote vault session TTL must be <= 12h (got ${maxAgeMatch?.[1]})`);

  const unknownLogin = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.30' },
    body: JSON.stringify({ email: 'unknown@pharmacie.example', clientAuthKey: 'not-a-real-key-value' }),
  }), env, { store });
  assert.equal(unknownLogin.status, 401);
  assert.equal((await unknownLogin.json()).code, 'credentials-invalid');
});

test('public-inbox enforces zero-knowledge PoP auth, origin/rate guards, validation, 24h TTL, pending cap, and FS persistence', async () => {
  resetPagesRateLimits();
  const publicOrigin = 'https://pharmasoins.ca';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'public-inbox-fs-'));
  try {
    const fsStore = createFsRemoteVaultStore(dir);
    const rateRows = new Map();
    const mockRateDb = {
      prepare(sql) {
        return {
          bind(bucketKey, now, expiresAt) {
            return {
              async first() {
                if (sql.includes('INSERT INTO api_rate_limits')) {
                  const prev = rateRows.get(bucketKey);
                  const count = !prev || prev.expiresAt <= now ? 1 : prev.count + 1;
                  const next = {
                    windowStart: !prev || prev.expiresAt <= now ? now : prev.windowStart,
                    count,
                    expiresAt: !prev || prev.expiresAt <= now ? expiresAt : prev.expiresAt,
                  };
                  rateRows.set(bucketKey, next);
                  return { count: next.count, expiresAt: next.expiresAt };
                }
                return null;
              },
              async run() {
                rateRows.delete(bucketKey);
                return { success: true };
              },
            };
          },
        };
      },
    };
    const envWithDb = { PUBLIC_ORIGIN: publicOrigin, REMOTE_VAULT_DB: mockRateDb };
    const envNoDb = { PUBLIC_ORIGIN: publicOrigin };

    const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
    const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const pk = vaultCrypto.encodePublicKeyCompact(pubJwk);
    const vaultId = 'a'.repeat(32);

    const otherPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const otherPriv = await crypto.subtle.exportKey('jwk', otherPair.privateKey);

    const envelope = await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, {
      submissionId: '1'.repeat(32),
      form: SAMPLE_FORM,
      approach: 'web',
    });

    // 1. Off-loopback refuses missing durable rate-limit backend with 503.
    const noDbRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({ vaultId, pk, envelope }),
    }), envNoDb, { store: fsStore });
    assert.equal(noDbRes.status, 503);
    assert.equal((await noDbRes.json()).code, 'rate-limit-backend-required');

    // 2. Missing or foreign Origin is refused with 403 off-loopback.
    const missingOriginRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({ vaultId, pk, envelope }),
    }), envWithDb, { store: fsStore });
    assert.equal(missingOriginRes.status, 403);
    const foreignOriginRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({ vaultId, pk, envelope }),
    }), envWithDb, { store: fsStore });
    assert.equal(foreignOriginRes.status, 403);

    // 3. Reject plaintext keys, extra body fields, invalid P-256 pk, and mismatched keyId.
    const extraKeyRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({ vaultId, pk, envelope, extra: 'nope' }),
    }), envWithDb, { store: fsStore });
    assert.equal(extraKeyRes.status, 400);

    const plaintextRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({ vaultId, pk, envelope: { ...envelope, ramq: 'LEAK99010100' } }),
    }), envWithDb, { store: fsStore });
    assert.equal(plaintextRes.status, 400);

    const badPkRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({ vaultId, pk: `${'A'.repeat(43)}.${'A'.repeat(43)}`, envelope }),
    }), envWithDb, { store: fsStore });
    assert.equal(badPkRes.status, 400);

    const mismatchKeyRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({ vaultId, pk, envelope: { ...envelope, keyId: 'f'.repeat(32) } }),
    }), envWithDb, { store: fsStore });
    assert.equal(mismatchKeyRes.status, 400);

    // 3b. Unregistered / invented mailbox is rejected with 404 mailbox-unregistered (P0-3).
    const unregRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.11' },
      body: JSON.stringify({ vaultId, pk, envelope }),
    }), envWithDb, { store: fsStore });
    assert.equal(unregRes.status, 404);
    assert.equal((await unregRes.json()).code, 'mailbox-unregistered');

    // Pharmacy authenticates mailbox via ECDH PoP before accepting public submissions.
    const regChal = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
      body: JSON.stringify({ vaultId, pk }),
    }), envWithDb, { store: fsStore })).json();
    const regProof = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, regChal.challengeId, regChal.serverEpk);
    const regSessRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
      body: JSON.stringify({
        vaultId,
        pk,
        challengeId: regChal.challengeId,
        proof: regProof,
        complianceAttestation: signedComplianceAttestation(vaultId),
      }),
    }), envWithDb, { store: fsStore });
    assert.equal(regSessRes.status, 200);

    // 4. Happy-path patient submit (persisted to FS store as ciphertext).
    const submitRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.11' },
      body: JSON.stringify({ vaultId, pk, envelope }),
    }), envWithDb, { store: fsStore });
    assert.equal(submitRes.status, 201);
    const submitJson = await submitRes.json();
    assert.equal(submitJson.ok, true);
    assert.equal(submitJson.submissionId, '1'.repeat(32));

    // 5. Challenge + wrong ECDH PoP rejection + single-use replay rejection.
    const chal1 = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
      body: JSON.stringify({ vaultId, pk }),
    }), envWithDb, { store: fsStore })).json();
    assert.equal(chal1.ok, true);

    const wrongProof = await vaultCrypto.computePublicInboxProof(otherPriv, vaultId, pk, chal1.challengeId, chal1.serverEpk);
    const wrongSessRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
      body: JSON.stringify({ vaultId, pk, challengeId: chal1.challengeId, proof: wrongProof }),
    }), envWithDb, { store: fsStore });
    assert.equal(wrongSessRes.status, 401);

    // Replay the burned challenge even with the REAL private key -> 401!
    const validProofOnBurned = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, chal1.challengeId, chal1.serverEpk);
    const replaySessRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
      body: JSON.stringify({ vaultId, pk, challengeId: chal1.challengeId, proof: validProofOnBurned }),
    }), envWithDb, { store: fsStore });
    assert.equal(replaySessRes.status, 401);

    // 6. Valid challenge + PoP session -> list, fetch, decrypt, cross-domain check, delete.
    const chal2 = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
      body: JSON.stringify({ vaultId, pk }),
    }), envWithDb, { store: fsStore })).json();
    const validProof = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, chal2.challengeId, chal2.serverEpk);
    const sessRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
      body: JSON.stringify({ vaultId, pk, challengeId: chal2.challengeId, proof: validProof }),
    }), envWithDb, { store: fsStore });
    assert.equal(sessRes.status, 200);
    const { token } = await sessRes.json();
    assert.match(token, /^[a-f0-9]{64}$/);

    // Public-inbox session must NOT grant access to remote vault /meta or /inbox.
    const crossMetaRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/meta`, {
      method: 'GET',
      headers: { 'x-ps-inbox-token': token, cookie: `ps_remote_vault=${token}` },
    }), envWithDb, { store: fsStore });
    assert.equal(crossMetaRes.status, 401);

    const listRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/messages`, {
      method: 'GET',
      headers: { 'x-ps-inbox-token': token, 'cf-connecting-ip': '203.0.113.12' },
    }), envWithDb, { store: fsStore });
    assert.equal(listRes.status, 200);
    const { files } = await listRes.json();
    assert.equal(files.length, 1);

    const msgRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/messages/${files[0]}`, {
      method: 'GET',
      headers: { 'x-ps-inbox-token': token, 'cf-connecting-ip': '203.0.113.12' },
    }), envWithDb, { store: fsStore });
    assert.equal(msgRes.status, 200);
    const msgJson = await msgRes.json();
    const opened = await vaultCrypto.openInboxSubmission(privJwk, vaultId, msgJson.envelope);
    assert.equal(opened.form.identity.firstName, 'Camille');

    const delMsgRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/messages/${files[0]}`, {
      method: 'DELETE',
      headers: { origin: publicOrigin, 'x-ps-inbox-token': token, 'cf-connecting-ip': '203.0.113.12' },
    }), envWithDb, { store: fsStore });
    assert.equal(delMsgRes.status, 200);

    const listAfterDel = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/messages`, {
      method: 'GET',
      headers: { 'x-ps-inbox-token': token, 'cf-connecting-ip': '203.0.113.12' },
    }), envWithDb, { store: fsStore })).json();
    assert.equal(listAfterDel.files.length, 0);

    // 7. 24-hour TTL auto-purge & 100 pending cap -> 429 inbox-full.
    const mailboxId = await vaultCrypto.computePublicInboxMailboxId(vaultId, pk);
    const staleTs = Date.now() - (25 * 60 * 60_000);
    await fsStore.putBlob({
      vaultId: mailboxId,
      blobKey: `pubinbox:${String(staleTs).padStart(15, '0')}_${'2'.repeat(32)}.inbox.enc`,
      kind: 'public_inbox',
      payloadText: JSON.stringify(envelope),
      updatedAt: staleTs,
    });
    const listAfterTtl = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/messages`, {
      method: 'GET',
      headers: { 'x-ps-inbox-token': token, 'cf-connecting-ip': '203.0.113.12' },
    }), envWithDb, { store: fsStore })).json();
    assert.equal(listAfterTtl.files.length, 0);

    const capEnv = await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, {
      submissionId: '3'.repeat(32),
      form: SAMPLE_FORM,
    });
    for (let i = 0; i < 100; i += 1) {
      await fsStore.putBlob({
        vaultId: mailboxId,
        blobKey: `pubinbox:${String(Date.now()).padStart(15, '0')}_${String(i).padStart(32, '0')}.inbox.enc`,
        kind: 'public_inbox',
        payloadText: JSON.stringify(capEnv),
        updatedAt: Date.now(),
      });
    }
    const fullRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.13' },
      body: JSON.stringify({ vaultId, pk, envelope: capEnv }),
    }), envWithDb, { store: fsStore });
    assert.equal(fullRes.status, 429);
    assert.equal((await fullRes.json()).code, 'inbox-full');

    // 8. Durable D1 IP rate-limit enforcement on /public-inbox/submit (20/10min per IP -> 21st gets 429).
    for (let i = 0; i < 20; i += 1) {
      await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
        method: 'POST',
        headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.99' },
        body: JSON.stringify({ vaultId, pk, envelope: capEnv }),
      }), envWithDb, { store: fsStore });
    }
    const limitedRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.99' },
      body: JSON.stringify({ vaultId, pk, envelope: capEnv }),
    }), envWithDb, { store: fsStore });
    assert.equal(limitedRes.status, 429);
    assert.equal((await limitedRes.json()).code, 'rate-limited');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('public-inbox status channel stores an opaque patient status and authorizes reads by capability hash', async () => {
  resetPagesRateLimits();
  const publicOrigin = 'https://pharmasoins.ca';
  const store = createMemoryRemoteVaultStore();
  const rateRows = new Map();
  const mockRateDb = {
    prepare(sql) {
      return {
        bind(bucketKey, now, expiresAt) {
          return {
            async first() {
              if (sql.includes('INSERT INTO api_rate_limits')) {
                const prev = rateRows.get(bucketKey);
                const count = !prev || prev.expiresAt <= now ? 1 : prev.count + 1;
                const next = {
                  windowStart: !prev || prev.expiresAt <= now ? now : prev.windowStart,
                  count,
                  expiresAt: !prev || prev.expiresAt <= now ? expiresAt : prev.expiresAt,
                };
                rateRows.set(bucketKey, next);
                return { count: next.count, expiresAt: next.expiresAt };
              }
              return null;
            },
            async run() {
              rateRows.delete(bucketKey);
              return { success: true };
            },
          };
        },
      };
    },
  };
  const env = { PUBLIC_ORIGIN: publicOrigin, REMOTE_VAULT_DB: mockRateDb };

  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const pk = vaultCrypto.encodePublicKeyCompact(pubJwk);
  const vaultId = 'b'.repeat(32);
  const submissionId = '2'.repeat(32);
  const statusKey = vaultCrypto.createPublicStatusKey();
  const statusAuth = await vaultCrypto.publicStatusAuth(statusKey);
  const envelope = await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, {
    submissionId,
    statusKey,
    statusAuth,
    form: SAMPLE_FORM,
    approach: 'web',
  });

  // Register pharmacy mailbox via ECDH PoP before submitting.
  const regChal = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.19' },
    body: JSON.stringify({ vaultId, pk }),
  }), env, { store })).json();
  const regProof = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, regChal.challengeId, regChal.serverEpk);
  const regSess = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.19' },
    body: JSON.stringify({
      vaultId,
      pk,
      challengeId: regChal.challengeId,
      proof: regProof,
      complianceAttestation: signedComplianceAttestation(vaultId),
    }),
  }), env, { store });
  assert.equal(regSess.status, 200);

  const submitRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.20' },
    body: JSON.stringify({ vaultId, pk, statusAuth, envelope }),
  }), env, { store });
  assert.equal(submitRes.status, 201);
  const submitJson = await submitRes.json();
  assert.equal(submitJson.statusEnabled, true);
  assert.match(submitJson.mailboxId, /^pub-[a-f0-9]{32}$/);
  const mailboxId = submitJson.mailboxId;

  const readUrl = `${publicOrigin}/api/remote-vault/public-inbox/status/${mailboxId}/${submissionId}?auth=${statusAuth}`;
  const pendingRes = await handleRemoteVaultRequest(new Request(readUrl, {
    method: 'GET',
    headers: { 'cf-connecting-ip': '203.0.113.21' },
  }), env, { store });
  assert.equal(pendingRes.status, 200);
  assert.equal((await pendingRes.json()).pending, true);

  const wrongAuthRes = await handleRemoteVaultRequest(new Request(
    `${publicOrigin}/api/remote-vault/public-inbox/status/${mailboxId}/${submissionId}?auth=${'f'.repeat(64)}`,
    { method: 'GET', headers: { 'cf-connecting-ip': '203.0.113.21' } },
  ), env, { store });
  assert.equal(wrongAuthRes.status, 404);

  // A pharmacy session is required to publish; the patient capability hash alone cannot write.
  const sealed = await vaultCrypto.sealPublicStatus(statusKey, submissionId, {
    state: 'done',
    workflowSteps: { patient_form: true, tech_confirmed: true, pharmacist_eval: true, intervention: true, follow_up: true, completed: true },
    caseCode: 'ABC123',
  });
  const noSessionRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/status`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.22' },
    body: JSON.stringify({ submissionId, envelope: sealed }),
  }), env, { store });
  assert.equal(noSessionRes.status, 401);

  const chal = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.22' },
    body: JSON.stringify({ vaultId, pk }),
  }), env, { store })).json();
  const proof = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, chal.challengeId, chal.serverEpk);
  const sessRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.22' },
    body: JSON.stringify({
      vaultId,
      pk,
      challengeId: chal.challengeId,
      proof,
      complianceAttestation: signedComplianceAttestation(vaultId),
    }),
  }), env, { store });
  assert.equal(sessRes.status, 200);
  const { token } = await sessRes.json();

  const writeRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/status`, {
    method: 'POST',
    headers: {
      origin: publicOrigin,
      'content-type': 'application/json',
      'x-ps-inbox-token': token,
      'cf-connecting-ip': '203.0.113.22',
    },
    body: JSON.stringify({ submissionId, envelope: sealed }),
  }), env, { store });
  assert.equal(writeRes.status, 200);

  const readRes = await handleRemoteVaultRequest(new Request(readUrl, {
    method: 'GET',
    headers: { 'cf-connecting-ip': '203.0.113.23' },
  }), env, { store });
  assert.equal(readRes.status, 200);
  const readJson = await readRes.json();
  const opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, readJson.envelope);
  assert.equal(opened.state, 'done');
  assert.equal(opened.workflowSteps.completed, true);
  assert.equal(opened.caseCode, 'ABC123');

  // The stored payload is ciphertext only: no status or PII is readable from the relay.
  const rawRows = await store.listBlobs({ vaultId: mailboxId, kind: 'public_status', includePayload: true });
  assert.equal(rawRows.length, 1);
  assert.doesNotMatch(String(rawRows[0].payload), /done|ABC123|patient_form/);
});

test('public-inbox accepts a photo-sized envelope above the old 64 KB body cap', async () => {
  resetPagesRateLimits();
  const publicOrigin = 'https://pharmasoins.ca';
  const store = createMemoryRemoteVaultStore();
  const rateRows = new Map();
  const mockRateDb = {
    prepare(sql) {
      return {
        bind(bucketKey, now, expiresAt) {
          return {
            async first() {
              if (sql.includes('INSERT INTO api_rate_limits')) {
                const prev = rateRows.get(bucketKey);
                const count = !prev || prev.expiresAt <= now ? 1 : prev.count + 1;
                const next = {
                  windowStart: !prev || prev.expiresAt <= now ? now : prev.windowStart,
                  count,
                  expiresAt: !prev || prev.expiresAt <= now ? expiresAt : prev.expiresAt,
                };
                rateRows.set(bucketKey, next);
                return { count: next.count, expiresAt: next.expiresAt };
              }
              return null;
            },
            async run() {
              rateRows.delete(bucketKey);
              return { success: true };
            },
          };
        },
      };
    },
  };
  const env = { PUBLIC_ORIGIN: publicOrigin, REMOTE_VAULT_DB: mockRateDb };
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const pk = vaultCrypto.encodePublicKeyCompact(pubJwk);
  const vaultId = 'c'.repeat(32);
  const regChal = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.29' },
    body: JSON.stringify({ vaultId, pk }),
  }), env, { store })).json();
  const regProof = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, regChal.challengeId, regChal.serverEpk);
  assert.equal((await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.29' },
    body: JSON.stringify({
      vaultId,
      pk,
      challengeId: regChal.challengeId,
      proof: regProof,
      complianceAttestation: signedComplianceAttestation(vaultId),
    }),
  }), env, { store })).status, 200);
  const photoDataUrl = `data:image/jpeg;base64,${'A'.repeat(180_000)}`;
  const envelope = await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, {
    submissionId: '3'.repeat(32),
    form: { version: 1, locale: 'fr', identity: {}, answers: { photoAttachment: { dataUrl: photoDataUrl } } },
    approach: 'web',
  });
  const envelopeBytes = JSON.stringify(envelope).length;
  assert.ok(envelopeBytes > 64 * 1024, `expected >64KB envelope, got ${envelopeBytes}`);
  assert.ok(envelopeBytes < 512 * 1024, `expected <512KB envelope, got ${envelopeBytes}`);
  const res = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.30' },
    body: JSON.stringify({ vaultId, pk, envelope }),
  }), env, { store });
  assert.equal(res.status, 201);
  const json = await res.json();
  assert.equal(json.ok, true);
});

test('GET /public-inbox/messages?include=envelopes returns files and messages in 1 call across stores while auto-purging expired blobs', async () => {
  resetPagesRateLimits();
  const publicOrigin = 'https://pharmasoins.ca';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'public-inbox-env-'));
  try {
    const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
    const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const pk = vaultCrypto.encodePublicKeyCompact(pubJwk);
    const vaultId = 'c'.repeat(32);
    const mailboxId = await vaultCrypto.computePublicInboxMailboxId(vaultId, pk);

    const freshEnvelope = await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, {
      submissionId: '4'.repeat(32),
      form: SAMPLE_FORM,
      approach: 'web',
    });
    const staleEnvelope = await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, {
      submissionId: '5'.repeat(32),
      form: SAMPLE_FORM,
      approach: 'web',
    });

    const d1Blobs = new Map();
    const d1Queries = [];
    const mockD1 = {
      prepare(sql) {
        return {
          bind(...args) {
            d1Queries.push({ sql, args });
            return {
              first: async () => null,
              all: async () => {
                if (sql.includes('FROM remote_vault_blobs')) {
                  const [vid, kind] = args;
                  const results = [];
                  for (const row of d1Blobs.values()) {
                    if (row.vault_id === vid && (!kind || row.kind === kind)) {
                      results.push({ ...row });
                    }
                  }
                  results.sort((a, b) => a.blob_key.localeCompare(b.blob_key));
                  return { results };
                }
                return { results: [] };
              },
              run: async () => {
                if (sql.includes('INSERT INTO remote_vault_blobs')) {
                  const [vid, blobKey, kind, payload, r2Key, updatedAt] = args;
                  d1Blobs.set(`${vid}|${blobKey}`, {
                    vault_id: vid,
                    blob_key: blobKey,
                    kind,
                    payload,
                    r2_key: r2Key,
                    updated_at: updatedAt,
                  });
                } else if (sql.includes('DELETE FROM remote_vault_blobs WHERE vault_id = ? AND blob_key = ?')) {
                  d1Blobs.delete(`${args[0]}|${args[1]}`);
                }
                return { success: true };
              },
            };
          },
        };
      },
    };

    const stores = [
      { name: 'memory', store: createMemoryRemoteVaultStore() },
      { name: 'fs', store: createFsRemoteVaultStore(dir) },
      { name: 'd1', store: createD1RemoteVaultStore(mockD1) },
    ];
    const env = { PUBLIC_ORIGIN: publicOrigin, CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' };

    for (const { name, store } of stores) {
      d1Queries.length = 0;
      const now = Date.now();
      const freshFile = `${String(now).padStart(15, '0')}_${'4'.repeat(32)}.inbox.enc`;
      const staleTs = now - (25 * 60 * 60_000);
      const staleFile = `${String(staleTs).padStart(15, '0')}_${'5'.repeat(32)}.inbox.enc`;
      const sessionToken = 'd'.repeat(64);
      const sessionHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`pubinbox-sess|${sessionToken}`));
      const sessionHashHex = [...new Uint8Array(sessionHash)].map((b) => b.toString(16).padStart(2, '0')).join('');

      if (name === 'd1') {
        // Seed session directly in mock store wrapper for D1 test
        const baseStore = store;
        const wrappedStore = {
          ...baseStore,
          async getSession(hash) {
            return hash === sessionHashHex ? { sessionHash, vaultId: mailboxId, expiresAt: now + 60_000, createdAt: now } : null;
          },
        };
        await wrappedStore.putBlob({
          vaultId: mailboxId,
          blobKey: `pubinbox:${freshFile}`,
          kind: 'public_inbox',
          payloadText: JSON.stringify(freshEnvelope),
          updatedAt: now,
        });
        await wrappedStore.putBlob({
          vaultId: mailboxId,
          blobKey: `pubinbox:${staleFile}`,
          kind: 'public_inbox',
          payloadText: JSON.stringify(staleEnvelope),
          updatedAt: staleTs,
        });
        d1Queries.length = 0;
        const res = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/messages?include=envelopes`, {
          method: 'GET',
          headers: { 'x-ps-inbox-token': sessionToken },
        }), env, { store: wrappedStore });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.deepEqual(body.files, [freshFile]);
        assert.equal(body.messages.length, 1);
        assert.equal(body.messages[0].file, freshFile);
        assert.deepEqual(body.messages[0].envelope, freshEnvelope);
        const selectQueries = d1Queries.filter((q) => q.sql.includes('SELECT blob_key, kind, payload, updated_at'));
        assert.equal(selectQueries.length, 1, 'D1 include=envelopes uses 1 single SELECT query');
        assert.equal(d1Blobs.has(`${mailboxId}|pubinbox:${staleFile}`), false, 'D1 stale blob auto-purged');
        continue;
      }

      await store.createSession({ sessionHash: sessionHashHex, vaultId: mailboxId, expiresAt: now + 60_000, createdAt: now });
      await store.putBlob({
        vaultId: mailboxId,
        blobKey: `pubinbox:${freshFile}`,
        kind: 'public_inbox',
        payloadText: JSON.stringify(freshEnvelope),
        updatedAt: now,
      });
      await store.putBlob({
        vaultId: mailboxId,
        blobKey: `pubinbox:${staleFile}`,
        kind: 'public_inbox',
        payloadText: JSON.stringify(staleEnvelope),
        updatedAt: staleTs,
      });

      const plainRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/messages`, {
        method: 'GET',
        headers: { 'x-ps-inbox-token': sessionToken },
      }), env, { store });
      assert.equal(plainRes.status, 200);
      const plainJson = await plainRes.json();
      assert.deepEqual(plainJson.files, [freshFile]);
      assert.equal('messages' in plainJson, false, `${name}: default endpoint omits messages`);
      assert.equal(await store.getBlob({ vaultId: mailboxId, blobKey: `pubinbox:${staleFile}` }), null, `${name}: stale blob purged`);

      await store.putBlob({
        vaultId: mailboxId,
        blobKey: `pubinbox:${staleFile}`,
        kind: 'public_inbox',
        payloadText: JSON.stringify(staleEnvelope),
        updatedAt: staleTs,
      });
      const envRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/messages?include=envelopes`, {
        method: 'GET',
        headers: { 'x-ps-inbox-token': sessionToken },
      }), env, { store });
      assert.equal(envRes.status, 200);
      const envJson = await envRes.json();
      assert.deepEqual(envJson.files, [freshFile]);
      assert.equal(envJson.messages.length, 1, `${name}: returns 1 live message`);
      assert.equal(envJson.messages[0].file, freshFile);
      const opened = await vaultCrypto.openInboxSubmission(privJwk, vaultId, envJson.messages[0].envelope);
      assert.equal(opened.form.identity.firstName, 'Camille');
      assert.equal(await store.getBlob({ vaultId: mailboxId, blobKey: `pubinbox:${staleFile}` }), null, `${name}: stale blob purged with include=envelopes`);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('takeDurableRateLimits batches via db.batch() when available and falls back cleanly when absent', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const d1Sql = await fs.readFile(new URL('../cloudflare/remote-vault-migrations/0002_rate_limits.sql', import.meta.url), 'utf8');
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(d1Sql);

  let batchCalls = 0;
  let prepareCalls = 0;
  const makeBoundStmt = (sql, args) => ({
    _sql: sql,
    _args: args,
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => {
      const info = sqlite.prepare(sql).run(...args);
      return { success: true, meta: { changes: Number(info.changes ?? 0) } };
    },
  });

  const dbWithBatch = {
    prepare(sql) {
      prepareCalls += 1;
      return {
        bind(...args) {
          return makeBoundStmt(sql, args);
        },
      };
    },
    async batch(stmts) {
      batchCalls += 1;
      return stmts.map((s) => ({
        results: sqlite.prepare(s._sql).all(...s._args),
        success: true,
      }));
    },
  };

  const now = Date.now();
  assert.deepEqual(await takeDurableRateLimits({ RATE_LIMIT_DB: dbWithBatch }, [], { now }), []);
  assert.equal(batchCalls, 0);

  const first = await takeDurableRateLimits({ RATE_LIMIT_DB: dbWithBatch }, [
    { bucketName: 'batch-ip', key: '198.51.100.1', limit: 1 },
    { bucketName: 'batch-global', key: 'global', limit: 5, windowMs: 3_600_000 },
  ], { now });
  assert.equal(batchCalls, 1);
  assert.equal(prepareCalls, 2);
  assert.deepEqual(first, [
    { allowed: true, retryAfterSec: 0, backend: 'd1' },
    { allowed: true, retryAfterSec: 0, backend: 'd1' },
  ]);

  const second = await takeDurableRateLimits({ RATE_LIMIT_DB: dbWithBatch }, [
    { bucketName: 'batch-ip', key: '198.51.100.1', limit: 1 },
    { bucketName: 'batch-global', key: 'global', limit: 5, windowMs: 3_600_000 },
  ], { now });
  assert.equal(batchCalls, 2);
  assert.equal(second[0].allowed, false);
  assert.equal(second[0].backend, 'd1');
  assert.ok(second[0].retryAfterSec >= 1);
  assert.deepEqual(second[1], { allowed: true, retryAfterSec: 0, backend: 'd1' });

  // Fallback when db.batch is absent (legacy mock DB without .batch)
  const dbWithoutBatch = { prepare: dbWithBatch.prepare };
  const withoutBatchRes = await takeDurableRateLimits({ RATE_LIMIT_DB: dbWithoutBatch }, [
    { bucketName: 'nobatch-a', key: '198.51.100.2', limit: 1 },
    { bucketName: 'nobatch-b', key: 'global', limit: 2 },
  ], { now });
  assert.equal(batchCalls, 2, 'db.batch not called when absent');
  assert.deepEqual(withoutBatchRes, [
    { allowed: true, retryAfterSec: 0, backend: 'd1' },
    { allowed: true, retryAfterSec: 0, backend: 'd1' },
  ]);

  // Fallback when db.batch throws -> falls back cleanly to memory/individual checks
  resetPagesRateLimits();
  const brokenBatchDb = {
    prepare() {
      return {
        bind() {
          return {
            first: async () => { throw new Error('no such table: api_rate_limits'); },
          };
        },
      };
    },
    async batch() {
      throw new Error('no such table: api_rate_limits');
    },
  };
  const memFallback1 = await takeDurableRateLimits({ RATE_LIMIT_DB: brokenBatchDb }, [
    { bucketName: 'fallback-ip', key: '198.51.100.3', limit: 1 },
    { bucketName: 'fallback-global', key: 'global', limit: 2 },
  ], { now });
  assert.deepEqual(memFallback1, [
    { allowed: true, retryAfterSec: 0, backend: 'memory' },
    { allowed: true, retryAfterSec: 0, backend: 'memory' },
  ]);
  const memFallback2 = await takeDurableRateLimits({}, [
    { bucketName: 'fallback-ip', key: '198.51.100.3', limit: 1 },
    { bucketName: 'fallback-global', key: 'global', limit: 2 },
  ], { now });
  assert.equal(memFallback2[0].allowed, false);
  assert.equal(memFallback2[0].backend, 'memory');
  assert.deepEqual(memFallback2[1], { allowed: true, retryAfterSec: 0, backend: 'memory' });
  resetPagesRateLimits();
});

test('places/detail caches 200 lookups in caches.default and places endpoints batch D1 rate limits', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const d1Sql = await fs.readFile(new URL('../cloudflare/remote-vault-migrations/0002_rate_limits.sql', import.meta.url), 'utf8');
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(d1Sql);
  let batchCalls = 0;
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            _sql: sql,
            _args: args,
            first: async () => sqlite.prepare(sql).get(...args) ?? null,
          };
        },
      };
    },
    async batch(stmts) {
      batchCalls += 1;
      return stmts.map((s) => ({ results: sqlite.prepare(s._sql).all(...s._args), success: true }));
    },
  };

  const prevCaches = globalThis.caches;
  const cacheStore = new Map();
  globalThis.caches = {
    default: {
      async match(req) {
        return cacheStore.get(req.url)?.clone() ?? undefined;
      },
      async put(req, res) {
        cacheStore.set(req.url, res.clone());
      },
    },
  };

  let googleDetailCalls = 0;
  const mockFetch = async () => {
    googleDetailCalls += 1;
    return Response.json({
      id: 'ChIJ_Quebec_Pharmacy_123',
      displayName: { text: 'Pharmacie Cache Test' },
      nationalPhoneNumber: '(514) 555-0101',
      primaryType: 'pharmacy',
      types: ['pharmacy'],
      businessStatus: 'OPERATIONAL',
      addressComponents: [
        { longText: '123', types: ['street_number'] },
        { longText: 'Rue Principale', types: ['route'] },
        { longText: 'Montréal', types: ['locality'] },
        { shortText: 'QC', types: ['administrative_area_level_1'] },
        { longText: 'H2X 1A1', types: ['postal_code'] },
      ],
    });
  };

  try {
    const env = {
      RATE_LIMIT_DB: db,
      GOOGLE_PLACES_API_KEY: 'AIzaTestGooglePlacesKey_1234567890',
    };
    const pending = [];
    const waitUntil = (p) => pending.push(p);

    const missRes = await onPlacesDetail({
      request: new Request('https://pharmasoins.ca/api/places/detail', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.40', 'content-type': 'application/json' },
        body: JSON.stringify({ placeId: 'ChIJ_Quebec_Pharmacy_123' }),
      }),
      env,
      waitUntil,
      fetchImpl: mockFetch,
    });
    await Promise.all(pending);
    assert.equal(missRes.status, 200);
    assert.equal(missRes.headers.get('x-ps-places-cache'), 'miss');
    assert.equal(missRes.headers.get('cache-control'), 'no-store');
    assert.equal(googleDetailCalls, 1);
    assert.equal(batchCalls, 1);
    assert.equal(cacheStore.has('https://cache.pharmasoins.ca/places-detail/v1/ChIJ_Quebec_Pharmacy_123'), true);

    const hitRes = await onPlacesDetail({
      request: new Request('https://pharmasoins.ca/api/places/detail', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.40', 'content-type': 'application/json' },
        body: JSON.stringify({ placeId: 'ChIJ_Quebec_Pharmacy_123' }),
      }),
      env,
      waitUntil,
      fetchImpl: mockFetch,
    });
    assert.equal(hitRes.status, 200);
    assert.equal(hitRes.headers.get('x-ps-places-cache'), 'hit');
    assert.equal(hitRes.headers.get('cache-control'), 'no-store');
    assert.equal(googleDetailCalls, 1, 'cache hit avoids upstream Google Places API call');
    assert.equal(batchCalls, 2);
    assert.equal((await hitRes.json()).place.name, 'Pharmacie Cache Test');

    // Stub mode never reads/writes edge cache
    const stubRes = await onPlacesDetail({
      request: new Request('https://pharmasoins.ca/api/places/detail', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.40', 'content-type': 'application/json' },
        body: JSON.stringify({ placeId: 'ChIJ_Quebec_Pharmacy_123' }),
      }),
      env: { ...env, PLACES_STUB: '1' },
      waitUntil,
      fetchImpl: mockFetch,
    });
    assert.equal(stubRes.status, 200);
    assert.equal(stubRes.headers.get('x-ps-places-cache'), null);

    // Search uses 1 batch call too
    const searchRes = await onPlacesSearch({
      request: new Request('https://pharmasoins.ca/api/places/search', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.41', 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'Pharmacie' }),
      }),
      env: { ...env, PLACES_STUB: '1' },
    });
    assert.equal(searchRes.status, 200);
    assert.equal(batchCalls, 4);
  } finally {
    globalThis.caches = prevCaches;
  }
});

test('public-inbox/socket-ticket requires session auth, advertises socket honestly, and submit schedules waitUntil notify', async () => {
  resetPagesRateLimits();
  const publicOrigin = 'https://pharmasoins.ca';
  const store = createMemoryRemoteVaultStore();
  const notifySecret = 'unit-test-public-inbox-notify-secret-0123456789abcdef';
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const pk = vaultCrypto.encodePublicKeyCompact(pubJwk);
  const vaultId = 'c'.repeat(32);

  // /status requires BOTH flag and secret to advertise socket: true.
  const disabledStatus = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/status`), {
    PUBLIC_ORIGIN: publicOrigin,
    PUBLIC_INBOX_SOCKET_ENABLED: 'true',
  }, { store })).json();
  assert.equal(disabledStatus.socket, false);

  const notifyCalls = [];
  const waitUntilPromises = [];
  const rateRows = new Map();
  const mockRateDb = {
    prepare(sql) {
      return {
        bind(bucketKey, now, expiresAt) {
          return {
            async first() {
              if (sql.includes('INSERT INTO api_rate_limits')) {
                const prev = rateRows.get(bucketKey);
                const count = !prev || prev.expiresAt <= now ? 1 : prev.count + 1;
                const next = {
                  windowStart: !prev || prev.expiresAt <= now ? now : prev.windowStart,
                  count,
                  expiresAt: !prev || prev.expiresAt <= now ? expiresAt : prev.expiresAt,
                };
                rateRows.set(bucketKey, next);
                return { count: next.count, expiresAt: next.expiresAt };
              }
              return null;
            },
            async run() {
              rateRows.delete(bucketKey);
              return { success: true };
            },
          };
        },
      };
    },
    async batch(stmts) {
      return Promise.all(stmts.map(async (s) => ({ results: [await s.first()] })));
    },
  };
  const env = {
    PUBLIC_ORIGIN: publicOrigin,
    RATE_LIMIT_DB: mockRateDb,
    PUBLIC_INBOX_SOCKET_ENABLED: 'true',
    PUBLIC_INBOX_NOTIFY_TOKEN: notifySecret,
    RELAY: {
      fetch: async (req) => {
        notifyCalls.push(await req.json());
        return Response.json({ ok: true, delivered: 1 });
      },
    },
  };
  const enabledStatus = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/status`), env, { store })).json();
  assert.equal(enabledStatus.socket, true);

  // Unauthenticated ticket request fails closed with 401.
  const unauthTicket = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/socket-ticket`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'cf-connecting-ip': '203.0.113.50' },
  }), env, { store });
  assert.equal(unauthTicket.status, 401);

  // Issue a public-inbox session and obtain a 60s HMAC ticket.
  const chal = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.50' },
    body: JSON.stringify({ vaultId, pk }),
  }), env, { store })).json();
  const proof = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, chal.challengeId, chal.serverEpk);
  const { token } = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.50' },
    body: JSON.stringify({
      vaultId,
      pk,
      challengeId: chal.challengeId,
      proof,
      complianceAttestation: signedComplianceAttestation(vaultId),
    }),
  }), env, { store })).json();

  const ticketRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/socket-ticket`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'x-ps-inbox-token': token, 'cf-connecting-ip': '203.0.113.50' },
  }), env, { store });
  assert.equal(ticketRes.status, 200);
  const ticketBody = await ticketRes.json();
  assert.match(ticketBody.mailboxId, /^pub-[a-f0-9]{32}$/);
  assert.match(ticketBody.ticket, /^\d{13}\.[a-f0-9]{16}\.[a-f0-9]{64}$/);
  const [expStr, nonce, sig] = ticketBody.ticket.split('.');
  assert.equal(sig, await hmacSha256(notifySecret, `ws-ticket|${ticketBody.mailboxId}|${expStr}|${nonce}`));

  // Submitting passes notify promise to waitUntil; publishing patient status does not notify the pharmacy socket.
  const submissionId = '4'.repeat(32);
  const statusKey = vaultCrypto.createPublicStatusKey();
  const statusAuth = await vaultCrypto.publicStatusAuth(statusKey);
  const envelope = await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, {
    submissionId, statusKey, statusAuth, form: SAMPLE_FORM,
  });
  const submitRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.51' },
    body: JSON.stringify({ vaultId, pk, statusAuth, envelope }),
  }), env, { store, waitUntil: (p) => waitUntilPromises.push(p) });
  assert.equal(submitRes.status, 201);
  assert.equal(waitUntilPromises.length, 1);
  await Promise.all(waitUntilPromises);
  assert.deepEqual(notifyCalls, [{ mailboxId: ticketBody.mailboxId, type: 'inbox', submissionId }]);

  const statusSeal = await vaultCrypto.sealPublicStatus(statusKey, submissionId, { state: 'received' });
  const pubStatusRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/status`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'x-ps-inbox-token': token, 'cf-connecting-ip': '203.0.113.50' },
    body: JSON.stringify({ submissionId, envelope: statusSeal }),
  }), env, { store, waitUntil: (p) => waitUntilPromises.push(p) });
  assert.equal(pubStatusRes.status, 200);
  assert.equal(notifyCalls.length, 1, 'status updates do not wake the pharmacy WebSocket');
});

test('public-inbox status relay streams encrypted 6-step progression and interventionSummary across the full consultation lifecycle', async () => {
  resetPagesRateLimits();
  const publicOrigin = 'https://pharmasoins.ca';
  const store = createMemoryRemoteVaultStore();
  const env = { PUBLIC_ORIGIN: publicOrigin, CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' };

  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const pk = vaultCrypto.encodePublicKeyCompact(pubJwk);
  const vaultId = 'e'.repeat(32);
  const submissionId = '7'.repeat(32);
  const statusKey = vaultCrypto.createPublicStatusKey();
  const statusAuth = await vaultCrypto.publicStatusAuth(statusKey);

  const chal = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ vaultId, pk }),
  }), env, { store })).json();
  const proof = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, chal.challengeId, chal.serverEpk);
  const { token } = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({
      vaultId,
      pk,
      challengeId: chal.challengeId,
      proof,
      complianceAttestation: signedComplianceAttestation(vaultId),
    }),
  }), env, { store })).json();

  const envelope = await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, {
    submissionId,
    statusKey,
    statusAuth,
    form: SAMPLE_FORM,
    approach: 'web',
  });
  const submitRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ vaultId, pk, statusAuth, envelope }),
  }), env, { store });
  assert.equal(submitRes.status, 201);
  const { mailboxId } = await submitRes.json();

  const statusGetUrl = `${publicOrigin}/api/remote-vault/public-inbox/status/${mailboxId}/${submissionId}?auth=${statusAuth}`;
  const stages = [
    {
      state: 'received',
      caseCode: 'PS-1000-2000',
      workflowSteps: { patient_form: true, tech_confirmed: false, pharmacist_eval: false, intervention: false, follow_up: false, completed: false },
      interventionSummary: null,
      followUps: [],
    },
    {
      state: 'received',
      caseCode: 'PS-1000-2000',
      workflowSteps: { patient_form: true, tech_confirmed: true, pharmacist_eval: false, intervention: false, follow_up: false, completed: false },
      interventionSummary: null,
      followUps: [],
    },
    {
      state: 'received',
      caseCode: 'PS-1000-2000',
      workflowSteps: { patient_form: true, tech_confirmed: true, pharmacist_eval: true, intervention: false, follow_up: false, completed: false },
      interventionSummary: null,
      followUps: [],
    },
    {
      state: 'received',
      caseCode: 'PS-1000-2000',
      workflowSteps: { patient_form: true, tech_confirmed: true, pharmacist_eval: true, intervention: true, follow_up: false, completed: false },
      interventionSummary: { actType: 'prolongation', text: 'Ordonnance prolongée pour 30 jours.', recordedAt: '2026-12-11T16:00:00.000Z' },
      followUps: [],
    },
    {
      state: 'received',
      caseCode: 'PS-1000-2000',
      workflowSteps: { patient_form: true, tech_confirmed: true, pharmacist_eval: true, intervention: true, follow_up: true, completed: false },
      interventionSummary: { actType: 'prolongation', text: 'Ordonnance prolongée pour 30 jours.', recordedAt: '2026-12-11T16:00:00.000Z' },
      followUps: [{ actType: 'suivi-clinique', dueOn: '2026-12-25', plannedCount: 1, occurrenceIndex: 1, status: 'pending' }],
    },
    {
      state: 'done',
      caseCode: 'PS-1000-2000',
      workflowSteps: { patient_form: true, tech_confirmed: true, pharmacist_eval: true, intervention: true, follow_up: true, completed: true },
      interventionSummary: { actType: 'prolongation', text: 'Ordonnance prolongée pour 30 jours.', recordedAt: '2026-12-11T16:00:00.000Z' },
      followUps: [{ actType: 'suivi-clinique', dueOn: '2026-12-25', plannedCount: 1, occurrenceIndex: 1, status: 'pending' }],
    },
  ];

  for (const stage of stages) {
    const sealed = await vaultCrypto.sealPublicStatus(statusKey, submissionId, stage);
    const putRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/status`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json', 'x-ps-inbox-token': token },
      body: JSON.stringify({ submissionId, envelope: sealed }),
    }), env, { store });
    assert.equal(putRes.status, 200);

    const getRes = await handleRemoteVaultRequest(new Request(statusGetUrl, { method: 'GET' }), env, { store });
    assert.equal(getRes.status, 200);
    const getJson = await getRes.json();
    const opened = await vaultCrypto.openPublicStatus(statusKey, submissionId, getJson.envelope);
    assert.equal(opened.state, stage.state);
    assert.deepEqual(opened.workflowSteps, stage.workflowSteps);
    assert.deepEqual(opened.interventionSummary, stage.interventionSummary);
    assert.deepEqual(opened.followUps, stage.followUps);
  }

  const storedRows = await store.listBlobs({ vaultId: mailboxId, kind: 'public_status', includePayload: true });
  assert.equal(storedRows.length, 1);
  assert.doesNotMatch(String(storedRows[0].payload), /Ordonnance prolongée|prolongation|PS-1000-2000|completed/);
});

test('dev OTP codes are limited to explicit local development and fail closed in production', () => {
  const localRequest = new Request('http://127.0.0.1:8788/api/remote-vault/enroll/start', {
    headers: { host: '127.0.0.1:8788' },
  });
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true' }, localRequest), true);
  assert.equal(isDevOtpCodeAllowed({}, localRequest), false);
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'false' }, localRequest), false);
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true', ENVIRONMENT: 'production' }, localRequest), false);
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true', APP_ENV: 'prod' }, localRequest), false);
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true', CF_PAGES_BRANCH: 'main' }, localRequest), false);
  assert.equal(isDevOtpCodeAllowed({ REMOTE_VAULT_ALLOW_DEV_CODE: 'true', RESEND_API_KEY: 're_test_key_12345' }, localRequest), false);
  assert.equal(isDevOtpCodeAllowed(
    { REMOTE_VAULT_ALLOW_DEV_CODE: 'true' },
    new Request('https://pharmasoins.ca/api/remote-vault/enroll/start'),
  ), false);
  assert.equal(isDevOtpCodeAllowed(
    { REMOTE_VAULT_ALLOW_DEV_CODE: 'true' },
    new Request('http://127.0.0.1:8788/api/remote-vault/enroll/start', { headers: { host: 'pharmasoins.ca' } }),
  ), false);
});

test('WO-4: production remote-vault routes fail closed without a 32+ char pepper while loopback and fixtures stay enabled', async () => {
  resetPagesRateLimits();
  const store = createMemoryRemoteVaultStore();
  const publicOrigin = 'https://pharmasoins.ca';
  const routes = [
    ['/enroll/start', { email: 'pepper@pharmasoins.example', vaultId: 'a'.repeat(32) }],
    ['/enroll/complete', { email: 'pepper@pharmasoins.example', vaultId: 'a'.repeat(32), code: '123456' }],
    ['/auth-params', { email: 'pepper@pharmasoins.example' }],
    ['/login', { email: 'pepper@pharmasoins.example', clientAuthKey: 'dummy' }],
  ];

  for (const prodEnv of [{ PUBLIC_ORIGIN: publicOrigin }, { PUBLIC_ORIGIN: publicOrigin, REMOTE_VAULT_PEPPER: 'x'.repeat(31) }]) {
    const statusRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/status`), prodEnv, { store });
    assert.equal(statusRes.status, 200);
    for (const [sub, payload] of routes) {
      const res = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault${sub}`, {
        method: 'POST',
        headers: { origin: publicOrigin, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }), prodEnv, { store });
      assert.equal(res.status, 503, `${sub} must fail closed`);
      assert.deepEqual(await res.json(), { ok: false, code: 'remote-vault-pepper-missing' });
    }
  }

  const loopbackRes = await handleRemoteVaultRequest(new Request('http://127.0.0.1:8796/api/remote-vault/auth-params', {
    method: 'POST',
    headers: { origin: 'http://127.0.0.1:8796', 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'pepper@pharmasoins.example' }),
  }), {}, { store });
  assert.equal(loopbackRes.status, 200);
  assert.equal((await loopbackRes.json()).ok, true);

  const fixtureRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/auth-params`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'pepper@pharmasoins.example' }),
  }), { PUBLIC_ORIGIN: publicOrigin, CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' }, { store });
  assert.equal(fixtureRes.status, 200);
  assert.equal((await fixtureRes.json()).ok, true);

  const prodOkRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/auth-params`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'pepper@pharmasoins.example' }),
  }), { PUBLIC_ORIGIN: publicOrigin, REMOTE_VAULT_PEPPER: 'p'.repeat(32) }, { store });
  assert.equal(prodOkRes.status, 200);
  assert.equal((await prodOkRes.json()).ok, true);
});

test('D1 remote vault optimizes /manifest aggregate SQL, /events LIKE prefix, 12h session TTL, 0-D1-write status GET ETag/304, and pruneExpired', async () => {
  resetPagesRateLimits();
  const publicOrigin = 'https://pharmasoins.ca';
  const vaultId = 'e'.repeat(32);
  const syncToken = 'f'.repeat(64);
  const syncDigest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(syncToken)))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');

  const accountRow = {
    vault_id: vaultId,
    email_hash: 'a'.repeat(64),
    auth_salt: vaultCrypto.generateRemoteAuthSalt(),
    server_salt: vaultCrypto.generateRemoteAuthSalt(),
    auth_verifier_hash: 'verif',
    sync_token_hash: syncDigest,
    failed_attempts: 0,
    locked_until: 0,
    updated_at: 1000,
    created_at: 1000,
  };
  const blobRows = new Map([
    [`${vaultId}|snapshot`, { vault_id: vaultId, blob_key: 'snapshot', kind: 'snapshot', payload: '{"v":1,"iv":"i","ct":"c"}', r2_key: null, updated_at: 2000 }],
    [`${vaultId}|event:2026-11/001.enc`, { vault_id: vaultId, blob_key: 'event:2026-11/001.enc', kind: 'event', payload: '{"v":1,"id":"1","iv":"i","ct":"c"}', r2_key: null, updated_at: 1500 }],
    [`${vaultId}|event:2026-12/002.enc`, { vault_id: vaultId, blob_key: 'event:2026-12/002.enc', kind: 'event', payload: '{"v":1,"id":"2","iv":"i","ct":"c"}', r2_key: null, updated_at: 3000 }],
    [`${vaultId}|inbox:in1.enc`, { vault_id: vaultId, blob_key: 'inbox:in1.enc', kind: 'inbox', payload: '{}', r2_key: null, updated_at: 2500 }],
  ]);
  const sessionRows = new Map([
    ['expired-sess', { session_hash: 'expired-sess', vault_id: vaultId, expires_at: Date.now() - 10_000, created_at: 100 }],
    ['live-sess', { session_hash: 'live-sess', vault_id: vaultId, expires_at: Date.now() + 60_000, created_at: 100 }],
  ]);
  const challengeRows = new Map([
    ['expired-chal', { challenge_id: 'expired-chal', vault_id: vaultId, email_hash: 'x', code_hash: 'y', attempts: 0, expires_at: Date.now() - 10_000, created_at: 100 }],
  ]);
  const rateLimitRows = new Map([
    ['expired-rl', { bucket_key: 'expired-rl', window_start: 1, count: 1, expires_at: Date.now() - 10_000 }],
  ]);

  const sqlLog = [];
  const rateWrites = [];
  const mockD1 = {
    prepare(sql) {
      return {
        bind(...args) {
          const entry = { sql, args };
          return {
            sql,
            args,
            first: async () => {
              sqlLog.push(entry);
              if (sql.includes('INSERT INTO api_rate_limits')) {
                rateWrites.push(entry);
                return { count: 1, expires_at: args[2] };
              }
              if (sql.includes('FROM remote_vault_accounts WHERE sync_token_hash = ?')) {
                return args[0] === accountRow.sync_token_hash ? accountRow : null;
              }
              if (sql.includes('MAX(updated_at)') && sql.includes('FROM remote_vault_blobs')) {
                const rows = [...blobRows.values()].filter((r) => r.vault_id === args[0]);
                return {
                  max_updated: rows.reduce((m, r) => Math.max(m, r.updated_at), 0),
                  snapshot_count: rows.filter((r) => r.kind === 'snapshot').length,
                  event_count: rows.filter((r) => r.kind === 'event').length,
                  inbox_count: rows.filter((r) => r.kind === 'inbox').length,
                };
              }
              if (sql.includes('FROM remote_vault_blobs WHERE vault_id = ? AND blob_key = ?')) {
                return blobRows.get(`${args[0]}|${args[1]}`) ?? null;
              }
              return null;
            },
            all: async () => {
              sqlLog.push(entry);
              if (sql.includes('FROM remote_vault_blobs')) {
                const vid = args[0];
                const kind = sql.includes('AND kind = ?') ? args[1] : null;
                const prefixArgStart = kind ? 2 : 1;
                let ranges = null;
                if (sql.includes('blob_key >= ? AND blob_key < ?')) {
                  ranges = [];
                  for (let i = prefixArgStart; i + 1 < args.length; i += 2) {
                    ranges.push([args[i], args[i + 1]]);
                  }
                }
                const results = [...blobRows.values()]
                  .filter((r) => r.vault_id === vid && (!kind || r.kind === kind))
                  .filter((r) => !ranges || ranges.some(([lo, hi]) => r.blob_key >= lo && r.blob_key < hi))
                  .sort((a, b) => a.blob_key.localeCompare(b.blob_key));
                return { results };
              }
              return { results: [] };
            },
            run: async () => {
              sqlLog.push(entry);
              if (sql.includes('INSERT INTO remote_vault_blobs')) {
                const [vid, blobKey, kind, payload, r2Key, updatedAt] = args;
                blobRows.set(`${vid}|${blobKey}`, { vault_id: vid, blob_key: blobKey, kind, payload, r2_key: r2Key, updated_at: updatedAt });
              } else if (sql.includes('DELETE FROM remote_vault_blobs WHERE vault_id = ? AND blob_key = ?')) {
                blobRows.delete(`${args[0]}|${args[1]}`);
              } else if (sql.includes('DELETE FROM remote_vault_sessions WHERE expires_at <= ?')) {
                for (const [k, v] of sessionRows) if (v.expires_at <= args[0]) sessionRows.delete(k);
              } else if (sql.includes('DELETE FROM remote_vault_challenges WHERE expires_at <= ?')) {
                for (const [k, v] of challengeRows) if (v.expires_at <= args[0]) challengeRows.delete(k);
              } else if (sql.includes('DELETE FROM api_rate_limits WHERE expires_at <= ?')) {
                for (const [k, v] of rateLimitRows) if (v.expires_at <= args[0]) rateLimitRows.delete(k);
              }
              return { success: true };
            },
          };
        },
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };

  const d1Store = createD1RemoteVaultStore(mockD1);
  const env = { PUBLIC_ORIGIN: publicOrigin, REMOTE_VAULT_DB: mockD1 };

  // 1. GET /manifest uses 1 aggregate query instead of scanning rows.
  sqlLog.length = 0;
  const manRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/manifest`, {
    method: 'GET',
    headers: { 'x-ps-remote-sync': syncToken },
  }), env, { store: d1Store });
  assert.equal(manRes.status, 200);
  assert.deepEqual(await manRes.json(), {
    ok: true, updatedAt: 3000, hasSnapshot: true, eventCount: 2, inboxCount: 1,
  });
  assert.equal(sqlLog.filter((q) => q.sql.includes('MAX(updated_at)')).length, 1);
  assert.equal(sqlLog.filter((q) => q.sql.includes('ORDER BY blob_key')).length, 0);

  // 2. GET /events?months=2026-12 filters by blob_key B-tree range in SQL.
  sqlLog.length = 0;
  const evRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/events?months=2026-12`, {
    method: 'GET',
    headers: { 'x-ps-remote-sync': syncToken },
  }), env, { store: d1Store });
  assert.equal(evRes.status, 200);
  assert.deepEqual((await evRes.json()).files, ['2026-12/002.enc']);
  const rangeQuery = sqlLog.find((q) => q.sql.includes('blob_key >= ? AND blob_key < ?'));
  assert.ok(rangeQuery);
  assert.equal(rangeQuery.args.includes('event:2026-12/'), true);
  assert.equal(rangeQuery.args.includes('event:2026-120'), true);

  // 3. GET /public-inbox/status writes 0 rows to api_rate_limits, returns ETag, supports 304, and rejects wrong auth.
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const pk = vaultCrypto.encodePublicKeyCompact(pubJwk);
  const sid = '7'.repeat(32);
  const sKey = vaultCrypto.createPublicStatusKey();
  const sAuth = await vaultCrypto.publicStatusAuth(sKey);
  const mailboxId = await vaultCrypto.computePublicInboxMailboxId(vaultId, pk);

  const memStore = createMemoryRemoteVaultStore();
  const envWithD1Rl = { PUBLIC_ORIGIN: publicOrigin, REMOTE_VAULT_DB: mockD1 };

  const chal = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.45' },
    body: JSON.stringify({ vaultId, pk }),
  }), envWithD1Rl, { store: memStore })).json();
  const sessRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.45' },
    body: JSON.stringify({
      vaultId,
      pk,
      challengeId: chal.challengeId,
      proof: await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, chal.challengeId, chal.serverEpk),
      complianceAttestation: signedComplianceAttestation(vaultId),
    }),
  }), envWithD1Rl, { store: memStore });
  const sessJson = await sessRes.json();
  assert.equal(sessRes.status, 200);
  const ttlHours = (sessJson.expiresAt - Date.now()) / 3_600_000;
  assert.ok(ttlHours > 11.9 && ttlHours < 12.1, `expected ~12h public-inbox session TTL, got ${ttlHours}h`);

  const submitRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.44' },
    body: JSON.stringify({
      vaultId,
      pk,
      statusAuth: sAuth,
      envelope: await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, { submissionId: sid, statusKey: sKey, statusAuth: sAuth, form: SAMPLE_FORM }),
    }),
  }), envWithD1Rl, { store: memStore });
  assert.equal(submitRes.status, 201);

  const sealedStatus = await vaultCrypto.sealPublicStatus(sKey, sid, {
    state: 'callback',
    workflowSteps: { patient_form: true, tech_confirmed: true },
  });
  await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/status`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'x-ps-inbox-token': sessJson.token, 'cf-connecting-ip': '203.0.113.45' },
    body: JSON.stringify({ submissionId: sid, envelope: sealedStatus }),
  }), envWithD1Rl, { store: memStore });

  rateWrites.length = 0;
  const statusUrl = `${publicOrigin}/api/remote-vault/public-inbox/status/${mailboxId}/${sid}?auth=${sAuth}`;
  const getRes = await handleRemoteVaultRequest(new Request(statusUrl, {
    method: 'GET',
    headers: { 'cf-connecting-ip': '203.0.113.46' },
  }), envWithD1Rl, { store: memStore });
  assert.equal(getRes.status, 200);
  assert.equal(rateWrites.length, 0, 'GET /public-inbox/status must perform 0 D1 api_rate_limits writes');
  const etag = getRes.headers.get('etag');
  assert.match(etag || '', /^"ps-\d+"$/);

  // P0-4 regression: never-polled public_inbox blobs are purged server-side by pruneExpired() at 24h+15m.
  const beforePrune = await memStore.listBlobs({ vaultId: mailboxId, kind: 'public_inbox' });
  assert.equal(beforePrune.length, 1);
  await memStore.pruneExpired({ now: Date.now() + 24 * 60 * 60_000 + 15 * 60_000 });
  const afterPrune = await memStore.listBlobs({ vaultId: mailboxId, kind: 'public_inbox' });
  assert.equal(afterPrune.length, 0, 'pruneExpired must delete unpolled public_inbox blobs after 24h');

  const notModRes = await handleRemoteVaultRequest(new Request(statusUrl, {
    method: 'GET',
    headers: { 'cf-connecting-ip': '203.0.113.46', 'if-none-match': etag },
  }), envWithD1Rl, { store: memStore });
  assert.equal(notModRes.status, 304);
  assert.equal(notModRes.headers.get('etag'), etag);
  assert.equal(rateWrites.length, 0);

  const wrongAuthWithEtag = await handleRemoteVaultRequest(new Request(
    `${publicOrigin}/api/remote-vault/public-inbox/status/${mailboxId}/${sid}?auth=${'0'.repeat(64)}`,
    { method: 'GET', headers: { 'cf-connecting-ip': '203.0.113.46', 'if-none-match': etag } },
  ), envWithD1Rl, { store: memStore });
  assert.equal(wrongAuthWithEtag.status, 404, 'invalid auth never returns 304 even with matching ETag');

  // 4. pruneExpired cleans expired D1 sessions, challenges, and rate limits while preserving live sessions.
  await d1Store.pruneExpired({ now: Date.now() });
  assert.equal(sessionRows.has('expired-sess'), false);
  assert.equal(sessionRows.has('live-sess'), true);
  assert.equal(challengeRows.size, 0);
  assert.equal(rateLimitRows.size, 0);
});

test('0004_remote_access_hardening D1 store revokes all remote sessions & trusted devices on /password and /rotate-sync-token', async () => {
  resetPagesRateLimits();
  const sqlite = new DatabaseSync(':memory:');
  for (const rel of [
    '../cloudflare/remote-vault-migrations/0001_remote_vault.sql',
    '../cloudflare/remote-vault-migrations/0002_rate_limits.sql',
    '../cloudflare/remote-vault-migrations/0003_usage_metrics.sql',
    '../cloudflare/remote-vault-migrations/0004_remote_access_hardening.sql',
  ]) {
    sqlite.exec(await fs.readFile(new URL(rel, import.meta.url), 'utf8'));
  }
  const db = {
    prepare(sql) {
      let args = [];
      return {
        bind(...binds) { args = binds; return this; },
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        async run() { sqlite.prepare(sql).run(...args); return { success: true }; },
      };
    },
  };
  const store = createD1RemoteVaultStore(db);
  const publicOrigin = 'https://pharmasoins.ca';
  const sentMail = [];
  const mailFetch = async (_url, init) => {
    sentMail.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: 'mail-id' }), { status: 200 });
  };
  const env = {
    PUBLIC_ORIGIN: publicOrigin,
    REMOTE_VAULT_DB: db,
    REMOTE_VAULT_PEPPER: 'sqlite-pepper-0123456789abcdef0123456',
    RESEND_API_KEY: 're_test_key_123456',
  };

  const pass1 = 'InitialRemotePass2026!';
  const pass2 = 'RotatedRemotePass2026!';
  const created = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie D1 Hardened' },
    passphrase: pass1,
    iterations: 310_000,
  });
  const vaultId = created.meta.vaultId;
  const email = 'd1@pharmacie.example';
  const authSalt1 = vaultCrypto.generateRemoteAuthSalt();
  const authKey1 = await vaultCrypto.deriveRemoteAuthKey({ email, passphrase: pass1, authSalt: authSalt1, iterations: 310_000 });

  const jar = makeCookieJarFetch((req) => handleRemoteVaultRequest(req, env, { store, fetchImpl: mailFetch }));
  await jar(`${publicOrigin}/api/remote-vault/enroll/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, vaultId }),
  });
  const enrollCode = (String(sentMail.at(-1)?.text ?? '').match(/\b\d{6}\b/) ?? [])[0];
  const complete = await (await jar(`${publicOrigin}/api/remote-vault/enroll/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email,
      code: enrollCode,
      vaultId,
      authSalt: authSalt1,
      clientAuthKey: authKey1,
      meta: created.meta,
      complianceAttestation: signedComplianceAttestation(vaultId),
    }),
  })).json();
  const syncToken1 = complete.syncToken;

  // Separate remote browser signs in with 2FA + trustDevice=true
  const remoteBrowser = makeCookieJarFetch((req) => handleRemoteVaultRequest(req, env, { store, fetchImpl: mailFetch }));
  const loginInit = await (await remoteBrowser(`${publicOrigin}/api/remote-vault/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, clientAuthKey: authKey1 }),
  })).json();
  const loginOtp = (String(sentMail.at(-1)?.text ?? '').match(/\b\d{6}\b/) ?? [])[0];
  await remoteBrowser(`${publicOrigin}/api/remote-vault/login/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, challengeId: loginInit.challengeId, code: loginOtp, trustDevice: true }),
  });
  assert.equal((await remoteBrowser(`${publicOrigin}/api/remote-vault/meta`)).status, 200);
  const sess1 = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/sessions`, {
    method: 'GET',
    headers: { 'x-ps-remote-sync': syncToken1 },
  }), env, { store })).json();
  assert.equal(sess1.activeSessions, 2);
  assert.equal(sess1.trustedDevices, 1);

  // POST /password from lab syncToken revokes all remote sessions & trusted devices
  const authSalt2 = vaultCrypto.generateRemoteAuthSalt();
  const authKey2 = await vaultCrypto.deriveRemoteAuthKey({ email, passphrase: pass2, authSalt: authSalt2, iterations: 310_000 });
  const pwRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/password`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'x-ps-remote-sync': syncToken1 },
    body: JSON.stringify({
      currentClientAuthKey: authKey1,
      newAuthSalt: authSalt2,
      newClientAuthKey: authKey2,
      meta: created.meta,
      notifyEmail: email,
    }),
  }), env, { store, fetchImpl: mailFetch });
  assert.equal(pwRes.status, 200);
  assert.equal((await remoteBrowser(`${publicOrigin}/api/remote-vault/meta`)).status, 401);
  assert.equal((await store.countActiveSessionsForVault(vaultId)), 0);
  assert.equal((await store.countTrustedDevicesForVault(vaultId)), 0);

  // Re-verify remote browser with pass2 + trustDevice=true, then rotate-sync-token revokes sessions & trusted devices again
  const loginInit2 = await (await remoteBrowser(`${publicOrigin}/api/remote-vault/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, clientAuthKey: authKey2 }),
  })).json();
  assert.equal(loginInit2.mfaRequired, true);
  const loginOtp2 = (String(sentMail.at(-1)?.text ?? '').match(/\b\d{6}\b/) ?? [])[0];
  await remoteBrowser(`${publicOrigin}/api/remote-vault/login/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, challengeId: loginInit2.challengeId, code: loginOtp2, trustDevice: true }),
  });
  assert.equal((await remoteBrowser(`${publicOrigin}/api/remote-vault/meta`)).status, 200);
  const statusTrusted = await (await remoteBrowser(`${publicOrigin}/api/remote-vault/status`)).json();
  assert.equal(statusTrusted.authenticated, true);
  assert.equal(statusTrusted.trustedDevice, true);

  // POST /logout with forgetDevice:true clears the 30-day trusted-device cookie and row.
  const logoutForget = await remoteBrowser(`${publicOrigin}/api/remote-vault/logout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ forgetDevice: true }),
  });
  assert.equal(logoutForget.status, 200);
  const statusAfterForget = await (await remoteBrowser(`${publicOrigin}/api/remote-vault/status`)).json();
  assert.equal(statusAfterForget.authenticated, false);
  assert.equal(statusAfterForget.trustedDevice, false);
  assert.equal((await store.countTrustedDevicesForVault(vaultId)), 0);

  // Re-login requires 2FA again once forgotten.
  const loginInit3 = await (await remoteBrowser(`${publicOrigin}/api/remote-vault/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, clientAuthKey: authKey2 }),
  })).json();
  assert.equal(loginInit3.mfaRequired, true);
  const loginOtp3 = (String(sentMail.at(-1)?.text ?? '').match(/\b\d{6}\b/) ?? [])[0];
  await remoteBrowser(`${publicOrigin}/api/remote-vault/login/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, challengeId: loginInit3.challengeId, code: loginOtp3, trustDevice: true }),
  });

  const rotRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/rotate-sync-token`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'x-ps-remote-sync': syncToken1 },
    body: JSON.stringify({ currentClientAuthKey: authKey2 }),
  }), env, { store });
  assert.equal(rotRes.status, 200);
  assert.equal((await remoteBrowser(`${publicOrigin}/api/remote-vault/meta`)).status, 401);
  assert.equal((await store.countTrustedDevicesForVault(vaultId)), 0);
});

test('bilateral compliance agreement (/compliance/sign, /compliance/status) gates /enroll/complete and /public-inbox/session', async () => {
  resetPagesRateLimits();
  const store = createMemoryRemoteVaultStore();
  const publicOrigin = 'https://pharmasoins.ca';
  const env = {
    PUBLIC_ORIGIN: publicOrigin,
    REMOTE_VAULT_PEPPER: 'b'.repeat(64),
    CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
    REMOTE_VAULT_ALLOW_DEV_CODE: 'true',
    NODE_ENV: 'development',
  };

  const created = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Conformité Gate' },
    passphrase: 'StrongPassphrase2026!',
    iterations: 310_000,
  });
  const vaultId = created.meta.vaultId;
  const pk = vaultCrypto.encodePublicKeyCompact(created.meta.inboxIdentity.publicJwk);
  const privJwk = created.inboxPrivateJwk;

  const statusBefore = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/compliance/status?vaultId=${vaultId}`), env, { store })).json();
  assert.equal(statusBefore.ok, true);
  assert.equal(statusBefore.signed, false);
  assert.equal(statusBefore.currentVersion, ART77_MANDATE_VERSION);

  // Demo-mode public-inbox session stays open for trying out fictional demo patients before go-live.
  const demoChal = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
    body: JSON.stringify({ vaultId, pk }),
  }), env, { store })).json();
  const demoProof = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, demoChal.challengeId, demoChal.serverEpk);
  const demoSess = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
    body: JSON.stringify({ vaultId, pk, challengeId: demoChal.challengeId, proof: demoProof, mode: 'demo' }),
  }), env, { store });
  assert.equal(demoSess.status, 200, 'demo mode QR trial must work without pre-signing');

  // Live-mode public-inbox session is rejected with 403 until bilateral agreement is signed.
  const chal1 = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
    body: JSON.stringify({ vaultId, pk }),
  }), env, { store })).json();
  const proof1 = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, chal1.challengeId, chal1.serverEpk);
  const blockedSess = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
    body: JSON.stringify({ vaultId, pk, challengeId: chal1.challengeId, proof: proof1, mode: 'live' }),
  }), env, { store });
  assert.equal(blockedSess.status, 403);
  assert.equal((await blockedSess.json()).code, 'compliance-agreement-required');

  const staleRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/compliance/sign`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
    body: JSON.stringify(signedComplianceAttestation(vaultId, { version: '2026-12-24-v2' })),
  }), env, { store });
  assert.equal(staleRes.status, 400);
  assert.equal((await staleRes.json()).code, 'compliance-version-stale');

  const unacceptedRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/compliance/sign`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
    body: JSON.stringify(signedComplianceAttestation(vaultId, { accepted: false })),
  }), env, { store });
  assert.equal(unacceptedRes.status, 400);
  assert.equal((await unacceptedRes.json()).code, 'compliance-acceptance-required');

  const signRes = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/compliance/sign`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
    body: JSON.stringify(signedComplianceAttestation(vaultId)),
  }), env, { store });
  assert.equal(signRes.status, 200);
  const signJson = await signRes.json();
  assert.equal(signJson.ok, true);
  assert.match(signJson.receipt.receiptId, /^ps-art77-[a-f0-9]{16}$/);
  assert.match(signJson.receipt.serverSignature, /^[a-f0-9]{64}$/);
  assert.equal(signJson.receipt.countersignedBy, 'Pharmasoins (pharmasoins.ca)');

  const statusAfter = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/compliance/status?vaultId=${vaultId}`), env, { store })).json();
  assert.equal(statusAfter.signed, true);
  assert.equal(statusAfter.receiptId, signJson.receipt.receiptId);
  assert.equal('rprpEmail' in statusAfter, false);
  assert.equal('rprpName' in statusAfter, false);

  const chal2 = await (await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
    body: JSON.stringify({ vaultId, pk }),
  }), env, { store })).json();
  const proof2 = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, chal2.challengeId, chal2.serverEpk);
  const allowedSess = await handleRemoteVaultRequest(new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
    method: 'POST',
    headers: { origin: publicOrigin, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.90' },
    body: JSON.stringify({ vaultId, pk, challengeId: chal2.challengeId, proof: proof2 }),
  }), env, { store });
  assert.equal(allowedSess.status, 200);
  const allowedJson = await allowedSess.json();
  assert.equal(allowedJson.ok, true);
  assert.equal(allowedJson.complianceReceipt.receiptId, signJson.receipt.receiptId);

  const created2 = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Non Signée' },
    passphrase: 'StrongPassphrase2026!',
    iterations: 310_000,
  });
  const unsignedVaultId = created2.meta.vaultId;
  const loopback = 'http://127.0.0.1:8796';
  const start2 = await handleRemoteVaultRequest(new Request(`${loopback}/api/remote-vault/enroll/start`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'unsigned@pharmacie.example', vaultId: unsignedVaultId }),
  }), env, { store });
  assert.equal(start2.status, 200);
  const { devCode } = await start2.json();
  const authSalt2 = vaultCrypto.generateRemoteAuthSalt();
  const authKey2b = await vaultCrypto.deriveRemoteAuthKey({
    email: 'unsigned@pharmacie.example',
    passphrase: 'StrongPassphrase2026!',
    authSalt: authSalt2,
    iterations: 310_000,
  });
  const blockedEnroll = await handleRemoteVaultRequest(new Request(`${loopback}/api/remote-vault/enroll/complete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'unsigned@pharmacie.example',
      code: devCode,
      vaultId: unsignedVaultId,
      authSalt: authSalt2,
      clientAuthKey: authKey2b,
      meta: created2.meta,
    }),
  }), env, { store });
  assert.equal(blockedEnroll.status, 403);
  assert.equal((await blockedEnroll.json()).code, 'compliance-agreement-required');
});
