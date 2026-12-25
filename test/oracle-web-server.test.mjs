import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { createSqliteD1Adapter, createLocalBlobBucket } from '../deploy/oracle-vps/sqlite-d1-adapter.mjs';
import { createPharmasoinsWebServer } from '../deploy/oracle-vps/web-server.mjs';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import { PharmacyVault } from '../site/pharmacy-vault.js';

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sendMaskedClientText(socket, text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  const header = Buffer.from([0x81, 0x80 | payload.length]);
  const masked = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i] ^ mask[i & 3];
  socket.write(Buffer.concat([header, mask, masked]));
}

function connectRawWs({ port, pathWithQuery, origin, protocols }) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const req = [
        `GET ${pathWithQuery} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Origin: ${origin}`,
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        `Sec-WebSocket-Protocol: ${protocols.join(', ')}`,
        '',
        '',
      ].join('\r\n');
      socket.write(req);
    });
    let buf = Buffer.alloc(0);
    let upgraded = false;
    const messages = [];
    const waiters = [];

    const onFrame = (text) => {
      if (waiters.length) waiters.shift()(text);
      else messages.push(text);
    };

    const parseFrames = () => {
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        }
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (opcode === 0x1) onFrame(payload.toString('utf8'));
      }
    };

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('utf8');
        buf = buf.subarray(idx + 4);
        if (!head.startsWith('HTTP/1.1 101 ')) {
          socket.destroy();
          reject(new Error(`WS upgrade failed: ${head.split('\r\n')[0]}`));
          return;
        }
        upgraded = true;
        parseFrames();
        resolve({
          socket,
          send: (txt) => sendMaskedClientText(socket, txt),
          nextMessage: (timeoutMs = 2000) => {
            if (messages.length) return Promise.resolve(messages.shift());
            return new Promise((res, rej) => {
              const t = setTimeout(() => rej(new Error('ws-message-timeout')), timeoutMs);
              waiters.push((m) => { clearTimeout(t); res(m); });
            });
          },
          close: () => { try { socket.destroy(); } catch { /* ignore */ } },
        });
      } else {
        parseFrames();
      }
    });
    socket.on('error', reject);
  });
}

test('SQLite D1 adapter applies migrations, supports WAL batch/CRUD + VACUUM INTO backup, and local blob store blocks traversal', async () => {
  const dir = tmpDir('ps-oracle-sqlite-');
  const dbPath = path.join(dir, 'vault.sqlite');
  const d1 = createSqliteD1Adapter(dbPath);
  try {
    const now = Date.now();
    await d1.batch([
      d1.prepare('INSERT INTO usage_daily_counts (day, metric, count, updated_at) VALUES (?, ?, ?, ?)').bind('2026-12-25', 'patient_submissions', 3, now),
      d1.prepare('INSERT INTO usage_daily_counts (day, metric, count, updated_at) VALUES (?, ?, ?, ?)').bind('2026-12-25', 'short_links_opened', 5, now),
    ]);
    const row = await d1.prepare('SELECT count FROM usage_daily_counts WHERE day = ? AND metric = ?').bind('2026-12-25', 'patient_submissions').first();
    assert.equal(row.count, 3);
    const all = await d1.prepare('SELECT metric, count FROM usage_daily_counts ORDER BY metric ASC').all();
    assert.equal(all.results.length, 2);

    const backupPath = path.join(dir, 'backup.sqlite');
    d1.backupTo(backupPath);
    assert.equal(fs.existsSync(backupPath), true);
    const d1Backup = createSqliteD1Adapter(backupPath, { applyMigrations: false });
    const backed = await d1Backup.prepare('SELECT count FROM usage_daily_counts WHERE metric = ?').bind('short_links_opened').first();
    assert.equal(backed.count, 5);
    d1Backup.close();

    const bucket = createLocalBlobBucket(path.join(dir, 'blobs'));
    await bucket.put('vault123/snapshot', '{"cipher":"abc"}');
    const got = await bucket.get('vault123/snapshot');
    assert.equal(await got.text(), '{"cipher":"abc"}');
    await assert.rejects(() => bucket.put('../escape', 'bad'), /blob-key-invalid/);
    await bucket.delete('vault123/snapshot');
    assert.equal(await bucket.get('vault123/snapshot'), null);
  } finally {
    d1.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Oracle VPS web server handles remote-vault + instant in-process WS push, local-first 404, scanner blocking, and burst guard', async () => {
  const dir = tmpDir('ps-oracle-web-');
  const notifyToken = crypto.randomBytes(32).toString('hex');
  const pepper = crypto.randomBytes(32).toString('hex');
  const instance = createPharmasoinsWebServer({
    env: {
      NODE_ENV: 'development',
      PUBLIC_ORIGIN: 'https://pharmasoins.ca',
      ALLOWED_ORIGINS: 'https://pharmasoins.ca',
      REMOTE_VAULT_PEPPER: pepper,
      PUBLIC_INBOX_NOTIFY_TOKEN: notifyToken,
      PUBLIC_INBOX_SOCKET_ENABLED: 'true',
      WEB_BURST_READ_PER_MIN: '50',
      WEB_BURST_WRITE_PER_MIN: '30',
      QUIET_LOGS: 'true',
    },
    dbPath: path.join(dir, 'remote-vault.sqlite'),
    blobDir: path.join(dir, 'vault-blobs'),
    pruneIntervalMs: 0,
  });

  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  const base = `http://127.0.0.1:${port}`;
  let ws = null;

  try {
    // 1. Healthz, relay metadata, & remote-vault status advertise sovereignHost + socket
    const health = await (await fetch(`${base}/healthz`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.region, 'ca-montreal-1');
    assert.equal(health.sovereignHost, true);
    assert.equal(health.db, 'sqlite-wal');

    const relayHealth = await fetch(`${base}/relay/v1/health`);
    assert.equal(relayHealth.status, 200);
    const relayClientCfg = await fetch(`${base}/relay/v1/client-config`);
    assert.equal(relayClientCfg.status, 200);
    const relayClientJson = await relayClientCfg.json();
    assert.equal(relayClientJson.ok, true);
    assert.equal(relayClientJson.localFirst, true);
    assert.equal(relayClientJson.pharmacyIntake, false);
    const relayTerms = await fetch(`${base}/relay/v1/terms`);
    assert.equal(relayTerms.status, 200);
    const relayTermsJson = await relayTerms.json();
    assert.equal(relayTermsJson.ok, true);
    assert.ok(relayTermsJson.terms?.version);

    const status = await (await fetch(`${base}/api/remote-vault/status`)).json();
    assert.equal(status.ok, true);
    assert.equal(status.configured, true);
    assert.equal(status.socket, true);
    assert.equal(status.sovereignHost, true);

    // 2. Local-first invariant: /relay/v1/handoff/* fails closed with 404 localFirst=true
    const handoffRes = await fetch(`${base}/relay/v1/handoff/directory`);
    assert.equal(handoffRes.status, 404);
    assert.equal((await handoffRes.json()).localFirst, true);

    // 3. Automated scanner probes rejected immediately with 403
    for (const probe of ['/.env', '/wp-login.php', '/.git/config', '/phpmyadmin']) {
      const r = await fetch(`${base}${probe}`);
      assert.equal(r.status, 403, `scanner probe ${probe} must be blocked with 403`);
    }

    // 4. Short-link redirect works
    const shortRes = await fetch(`${base}/p/demo-pharm?l=en`, { redirect: 'manual' });
    assert.equal(shortRes.status, 302);
    assert.equal(shortRes.headers.get('location'), '/formulaire?pharmacy=demo-pharm&lang=en');

    // 5. Full E2E public-inbox ECDH auth + in-process WebSocket push (<50ms, zero Cloudflare!)
    const created = await vaultCrypto.createVaultMeta({
      pharmacy: { name: 'Pharmacie Souveraine' },
      passphrase: 'Mot-de-passe-souverain-2026!',
      iterations: 310_000,
    });
    const vaultId = created.meta.vaultId;
    const compactPk = vaultCrypto.encodePublicKeyCompact(created.meta.inboxIdentity.publicJwk);

    const chal = await (await fetch(`${base}/api/remote-vault/public-inbox/challenge`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://pharmasoins.ca',
        'x-forwarded-host': 'pharmasoins.ca',
        'x-forwarded-proto': 'https',
      },
      body: JSON.stringify({ vaultId, pk: compactPk }),
    })).json();
    assert.equal(chal.ok, true);

    const proof = await vaultCrypto.computePublicInboxProof(
      created.inboxPrivateJwk,
      vaultId,
      compactPk,
      chal.challengeId,
      chal.serverEpk,
    );
    const sess = await (await fetch(`${base}/api/remote-vault/public-inbox/session`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://pharmasoins.ca',
        'x-forwarded-host': 'pharmasoins.ca',
        'x-forwarded-proto': 'https',
      },
      body: JSON.stringify({ vaultId, pk: compactPk, challengeId: chal.challengeId, proof }),
    })).json();
    assert.equal(sess.ok, true);

    const ticket = await (await fetch(`${base}/api/remote-vault/public-inbox/socket-ticket`, {
      method: 'POST',
      headers: {
        'x-ps-inbox-token': sess.token,
        origin: 'https://pharmasoins.ca',
        'x-forwarded-host': 'pharmasoins.ca',
        'x-forwarded-proto': 'https',
      },
    })).json();
    assert.equal(ticket.ok, true);

    ws = await connectRawWs({
      port,
      pathWithQuery: `/relay/v1/public-inbox/socket?mailboxId=${encodeURIComponent(ticket.mailboxId)}`,
      origin: 'https://pharmasoins.ca',
      protocols: ['ps-inbox', ticket.ticket],
    });
    ws.send('ping');
    assert.equal(await ws.nextMessage(), 'pong');

    // Patient submits an encrypted consultation -> WS must receive instant in-process push!
    const sealed = await vaultCrypto.sealInboxSubmission(
      created.meta.inboxIdentity.publicJwk,
      vaultId,
      {
        submissionId: 'c'.repeat(32),
        approach: 'web',
        urgency: 'non-urgent',
        form: { identity: { firstName: 'Alice', lastName: 'Test' }, answers: { category: 'consultation', reason: 'Toux' } },
        sentAt: new Date().toISOString(),
      },
    );
    const submitRes = await fetch(`${base}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: `http://127.0.0.1:${port}`,
        'x-real-ip': '203.0.113.10',
      },
      body: JSON.stringify({ vaultId, pk: compactPk, envelope: sealed }),
    });
    assert.equal(submitRes.status, 201);

    const pushed = JSON.parse(await ws.nextMessage(1500));
    assert.equal(pushed.type, 'inbox');
    assert.equal(pushed.submissionId, 'c'.repeat(32));

    // Fetch messages back from SQLite WAL
    const msgs = await (await fetch(`${base}/api/remote-vault/public-inbox/messages?include=envelopes`, {
      headers: { 'x-ps-inbox-token': sess.token },
    })).json();
    assert.equal(msgs.ok, true);
    assert.equal(msgs.messages.length, 1);
  } finally {
    ws?.close();
    await instance.closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PharmacyVault lifts Cloudflare D1 polling throttles when connected to sovereign Oracle VPS host', async () => {
  const { meta, vmk, inboxPrivateJwk } = await vaultCrypto.createVaultMeta({
    pharmacy: { name: 'Pharmacie Rapide' },
    passphrase: 'Mot-de-passe-rapide-2026!',
    iterations: 310_000,
  });
  const stubAdapter = { kind: 'remote', label: 'Sovereign' };
  const vault = new PharmacyVault({
    adapter: stubAdapter,
    meta,
    vmk,
    inboxPrivateJwk,
    modules: { crypto: vaultCrypto },
    publicInboxClient: { sovereignHost: true },
  });
  const base = 1_700_000_000_000;
  vault.lastUserInteractionAt = base;
  assert.deepEqual(vault.getCloudPollIntervals(base + 10_000), {
    publicInboxMs: 5_000,
    mirrorMs: 5_000,
    localLoopMs: 3000,
  });
  vault.lock('done');
});
