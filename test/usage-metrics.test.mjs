import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import { createD1RemoteVaultStore, handleRemoteVaultRequest } from '../cloudflare/worker/remote-vault-core.mjs';
import { resetPagesRateLimits } from '../cloudflare/worker/pages-guard.mjs';
import {
  USAGE_METRICS,
  buildPublicUsageSnapshot,
  hashUsageActor,
  queryUsageSummary,
  recordUsageActor,
  recordUsageCount,
  resetUsageMetricsCache,
} from '../cloudflare/worker/usage-metrics.mjs';
import { onRequest as onDirectLink } from '../functions/api/direct-link.js';
import { onRequest as onShortLink } from '../functions/p/[id].js';
import { onRequest as onAiAnalyze } from '../functions/api/ai/analyze.js';
import { buildPages } from '../scripts/build-pages.mjs';
import { bindSqlLiterals, formatUsageReport, parseArgs } from '../scripts/usage-report.mjs';
import { buildLandingStatCards } from '../site/site-lang.js';

function createSqliteD1(sqlite) {
  return {
    prepare(sql) {
      let args = [];
      const execArgs = (stmtSql) => {
        // node:sqlite supports ?1, ?2... bound via positional args.
        const stmt = sqlite.prepare(stmtSql);
        return args.length ? stmt : stmt;
      };
      return {
        bind(...binds) {
          args = binds;
          return this;
        },
        async first() {
          const row = execArgs(sql).get(...args);
          return row ?? null;
        },
        async all() {
          const results = execArgs(sql).all(...args);
          return { results };
        },
        async run() {
          execArgs(sql).run(...args);
          return { success: true };
        },
      };
    },
  };
}

async function setupMigratedDb({ includeUsage = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const files = [
    '../cloudflare/remote-vault-migrations/0001_remote_vault.sql',
    '../cloudflare/remote-vault-migrations/0002_rate_limits.sql',
    ...(includeUsage ? ['../cloudflare/remote-vault-migrations/0003_usage_metrics.sql'] : []),
  ];
  for (const rel of files) {
    const sql = await fs.readFile(new URL(rel, import.meta.url), 'utf8');
    sqlite.exec(sql);
  }
  return { sqlite, db: createSqliteD1(sqlite) };
}

test('recordUsageCount and recordUsageActor aggregate accurately, deduplicate actors, hash IDs, and fail open', async () => {
  resetUsageMetricsCache();
  const { sqlite, db } = await setupMigratedDb({ includeUsage: true });
  const env = { REMOTE_VAULT_DB: db };
  const t1 = Date.UTC(2026, 11, 9, 14, 0, 0);

  const pending = [];
  const waitUntil = (p) => pending.push(p);

  const rawMailboxId = `pub-${'a'.repeat(32)}`;
  await recordUsageCount(env, USAGE_METRICS.PATIENT_SUBMISSIONS, { now: t1, waitUntil });
  await recordUsageCount(env, USAGE_METRICS.PATIENT_SUBMISSIONS, { delta: 2, now: t1, waitUntil });
  await recordUsageActor(env, USAGE_METRICS.PHARMACY_ACTIVE, rawMailboxId, { now: t1, waitUntil });
  await recordUsageActor(env, USAGE_METRICS.PHARMACY_ACTIVE, rawMailboxId, { now: t1, waitUntil });
  await Promise.all(pending);

  // Simulate another isolate cold start with the same actor on the same day -> INSERT OR IGNORE preserves 1 row.
  resetUsageMetricsCache();
  await recordUsageActor(env, USAGE_METRICS.PHARMACY_ACTIVE, rawMailboxId, { now: t1 });

  const actorRows = sqlite.prepare('SELECT day, metric, actor_hash FROM usage_daily_actors').all();
  assert.equal(actorRows.length, 1);
  assert.equal(actorRows[0].day, '2026-12-09');
  assert.match(actorRows[0].actor_hash, /^[a-f0-9]{24}$/);
  assert.equal(actorRows[0].actor_hash, await hashUsageActor(USAGE_METRICS.PHARMACY_ACTIVE, rawMailboxId));
  assert.ok(!JSON.stringify(actorRows).includes(rawMailboxId), 'raw mailbox/vault ID must never be stored');

  const countRow = sqlite.prepare('SELECT count FROM usage_daily_counts WHERE metric = ?').get(USAGE_METRICS.PATIENT_SUBMISSIONS);
  assert.equal(countRow.count, 3);

  // Fail-open when usage tables are missing.
  const { db: partialDb } = await setupMigratedDb({ includeUsage: false });
  assert.equal(await recordUsageCount({ REMOTE_VAULT_DB: partialDb }, USAGE_METRICS.PATIENT_SUBMISSIONS, { now: t1 }), false);
  assert.equal(await recordUsageActor({ REMOTE_VAULT_DB: partialDb }, USAGE_METRICS.PHARMACY_ACTIVE, rawMailboxId, { now: t1 }), false);
});

test('existing Pages Functions piggyback usage metrics with zero extra endpoints and fail open on simulated sends', async () => {
  resetUsageMetricsCache();
  resetPagesRateLimits();
  const { sqlite, db } = await setupMigratedDb({ includeUsage: true });
  const store = createD1RemoteVaultStore(db);
  const publicOrigin = 'https://pharmasoins.ca';

  const keyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const privJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const pubJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const pk = vaultCrypto.encodePublicKeyCompact(pubJwk);
  const vaultId = 'a'.repeat(32);

  const env = {
    PUBLIC_ORIGIN: publicOrigin,
    REMOTE_VAULT_DB: db,
    DIRECT_LINK_AUTH_TOKEN: 'dl-secret-token-1234',
    RESEND_API_KEY: 're_test_key_123456',
    RESEND_FROM: 'Pharmasoins <noreply@example.com>',
    TELNYX_API_KEY: 'KEY_test_telnyx_123456',
    TELNYX_FROM: '+15145550199',
  };

  // 1. Pharmacy ECDH public-inbox session -> pharmacy_active
  const chalRes = await handleRemoteVaultRequest(
    new Request(`${publicOrigin}/api/remote-vault/public-inbox/challenge`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ vaultId, pk }),
    }),
    env,
    { store },
  );
  assert.equal(chalRes.status, 200);
  const chal = await chalRes.json();
  const proofHex = await vaultCrypto.computePublicInboxProof(privJwk, vaultId, pk, chal.challengeId, chal.serverEpk);

  const sessRes = await handleRemoteVaultRequest(
    new Request(`${publicOrigin}/api/remote-vault/public-inbox/session`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ vaultId, pk, challengeId: chal.challengeId, proof: proofHex }),
    }),
    env,
    { store },
  );
  assert.equal(sessRes.status, 200);

  // 2. Patient QR submission -> patient_submissions + pharmacy_active
  const submissionId = '1'.repeat(32);
  const statusKey = vaultCrypto.createPublicStatusKey();
  const statusAuth = await vaultCrypto.publicStatusAuth(statusKey);
  const envelope = await vaultCrypto.sealInboxSubmission(pubJwk, vaultId, {
    submissionId,
    statusKey,
    statusAuth,
    form: { version: 1, locale: 'fr', intent: 'symptoms', answers: { reason: 'Toux' } },
  });
  const submitRes = await handleRemoteVaultRequest(
    new Request(`${publicOrigin}/api/remote-vault/public-inbox/submit`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ vaultId, pk, statusAuth, envelope }),
    }),
    env,
    { store },
  );
  assert.equal(submitRes.status, 201);

  // 3. Direct-link live SMS + Email (via mock fetchImpl) and simulated send excluded
  const okFetch = async () => new Response(JSON.stringify({ id: 'ok', data: { id: 'ok' } }), { status: 200 });
  const smsRes = await onDirectLink({
    request: new Request(`${publicOrigin}/api/direct-link`, {
      method: 'POST',
      headers: {
        origin: publicOrigin,
        'content-type': 'application/json',
        'x-ps-direct-link-token': env.DIRECT_LINK_AUTH_TOKEN,
      },
      body: JSON.stringify({
        channel: 'sms',
        destination: '514-555-0142',
        url: `${publicOrigin}/p/pharm-demo`,
      }),
    }),
    env,
    fetchImpl: okFetch,
  });
  assert.equal(smsRes.status, 200);

  const emailRes = await onDirectLink({
    request: new Request(`${publicOrigin}/api/direct-link`, {
      method: 'POST',
      headers: {
        origin: publicOrigin,
        'content-type': 'application/json',
        'x-ps-direct-link-token': env.DIRECT_LINK_AUTH_TOKEN,
      },
      body: JSON.stringify({
        channel: 'email',
        destination: 'patient@example.invalid',
        url: `${publicOrigin}/formulaire?pharmacy=pharm-demo`,
      }),
    }),
    env,
    fetchImpl: okFetch,
  });
  assert.equal(emailRes.status, 200);

  // Simulated direct-link must not increment usage counters.
  const simRes = await onDirectLink({
    request: new Request(`${publicOrigin}/api/direct-link`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        channel: 'sms',
        destination: '514-555-0143',
        url: `${publicOrigin}/p/pharm-demo`,
      }),
    }),
    env: { REMOTE_VAULT_DB: db, CONSULTATION_PHARMACY_MODE: 'isolated-fixtures' },
  });
  assert.equal(simRes.status, 200);

  // 4. Short-link GET increments, HEAD does not
  const shortGet = await onShortLink({
    request: new Request(`${publicOrigin}/p/pharm-demo`, { method: 'GET' }),
    params: { id: 'pharm-demo' },
    env,
  });
  assert.equal(shortGet.status, 302);
  const shortHead = await onShortLink({
    request: new Request(`${publicOrigin}/p/pharm-demo`, { method: 'HEAD' }),
    params: { id: 'pharm-demo' },
    env,
  });
  assert.equal(shortHead.status, 302);

  // 5. AI analyze 200 increments ai_analyses, non-200 does not
  const aiOk = await onAiAnalyze({
    request: new Request(`${publicOrigin}/api/ai/analyze`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ category: 'consultation', answers: { reason: 'Mal de gorge' } }),
    }),
    env,
  });
  assert.equal(aiOk.status, 200);

  const aiBad = await onAiAnalyze({
    request: new Request(`${publicOrigin}/api/ai/analyze`, { method: 'GET' }),
    env,
  });
  assert.equal(aiBad.status, 405);

  const summary = await queryUsageSummary(db, { now: Date.now() });
  assert.equal(summary.pharmacies.allTime, 1);
  assert.equal(summary.pharmacies.liveSessionsNow, 1);
  assert.equal(summary.totals.patientSubmissions, 1);
  assert.equal(summary.totals.directLinksSms, 1);
  assert.equal(summary.totals.directLinksEmail, 1);
  assert.equal(summary.totals.shortLinksOpened, 1);
  assert.equal(summary.totals.aiAnalyses, 1);
  assert.equal(sqlite.prepare('SELECT count FROM usage_daily_counts WHERE metric = ?').get('direct_links_sms').count, 1);
});

test('queryUsageSummary and buildPublicUsageSnapshot aggregate time windows and format report cleanly', async () => {
  const { sqlite, db } = await setupMigratedDb({ includeUsage: true });
  const now = Date.UTC(2026, 11, 20, 15, 0, 0); // 2026-12-20
  const insertActor = sqlite.prepare('INSERT INTO usage_daily_actors (day, metric, actor_hash, first_seen_at) VALUES (?, ?, ?, ?)');
  const insertCount = sqlite.prepare('INSERT INTO usage_daily_counts (day, metric, count, updated_at) VALUES (?, ?, ?, ?)');

  // 1 active today, 2 distinct in 7d, 3 distinct in 30d, 4 distinct all-time
  insertActor.run('2026-12-20', 'pharmacy_active', 'actor1'.padEnd(24, '0'), now);
  insertActor.run('2026-12-16', 'pharmacy_active', 'actor1'.padEnd(24, '0'), now);
  insertActor.run('2026-12-16', 'pharmacy_active', 'actor2'.padEnd(24, '0'), now);
  insertActor.run('2026-12-01', 'pharmacy_active', 'actor3'.padEnd(24, '0'), now);
  insertActor.run('2026-10-01', 'pharmacy_active', 'actor4'.padEnd(24, '0'), now);

  insertCount.run('2026-12-20', 'patient_submissions', 5, now);
  insertCount.run('2026-12-05', 'patient_submissions', 12, now);
  insertCount.run('2026-10-01', 'patient_submissions', 40, now);
  insertCount.run('2026-12-20', 'direct_links_sms', 3, now);
  insertCount.run('2026-12-20', 'direct_links_email', 4, now);
  insertCount.run('2026-12-20', 'ai_analyses', 9, now);

  const summary = await queryUsageSummary(db, { now, days: 30 });
  assert.equal(summary.pharmacies.activeToday, 1);
  assert.equal(summary.pharmacies.active7d, 2);
  assert.equal(summary.pharmacies.active30d, 3);
  assert.equal(summary.pharmacies.allTime, 4);
  assert.equal(summary.last30d.patientSubmissions, 17);
  assert.equal(summary.totals.patientSubmissions, 57);
  assert.equal(summary.totals.directLinksSms, 3);
  assert.equal(summary.totals.directLinksEmail, 4);
  assert.equal(summary.totals.aiAnalyses, 9);

  const snapshot = buildPublicUsageSnapshot(summary);
  assert.deepEqual(snapshot, {
    schemaVersion: 1,
    updatedAt: '2026-12-20T15:00:00.000Z',
    pharmaciesActive30d: 3,
    pharmaciesAllTime: 4,
    patientSubmissionsTotal: 57,
    directLinksTotal: 7,
    aiAnalysesTotal: 9,
  });

  const report = formatUsageReport(summary, { source: 'test' });
  assert.match(report, /Active last 30 days:\s+3/);
  assert.match(report, /Patient submissions:\s+17 \/ 57/);

  assert.equal(
    bindSqlLiterals('SELECT * FROM t WHERE a = ?1 AND b = ?2', ['pharmacy_active', 12345]),
    "SELECT * FROM t WHERE a = 'pharmacy_active' AND b = 12345",
  );
  assert.deepEqual(parseArgs(['--json', '--write-snapshot', '--days', '14', '--db', 'custom']), {
    json: true,
    writeSnapshot: true,
    migrate: false,
    help: false,
    db: 'custom',
    days: 14,
  });
});

test('buildLandingStatCards renders Day-1, pharmacy-only, and live cards across FR/EN', () => {
  const dayOneFr = buildLandingStatCards(null, 'fr');
  assert.equal(dayOneFr.cards.length, 4);
  assert.equal(dayOneFr.cards[0].value, '56');
  assert.equal(dayOneFr.note, null);
  assert.equal(dayOneFr.cards.every((c) => c.live === false), true);

  const phOnlyEn = buildLandingStatCards({
    updatedAt: '2026-12-10T12:00:00.000Z',
    pharmaciesActive30d: 4,
    pharmaciesAllTime: 6,
    patientSubmissionsTotal: 0,
  }, 'en');
  assert.equal(phOnlyEn.cards[0].value, '4');
  assert.equal(phOnlyEn.cards[0].label, 'Active pharmacies');
  assert.equal(phOnlyEn.cards[0].live, true);
  assert.equal(phOnlyEn.cards[3].value, '0');
  assert.match(phOnlyEn.note, /Privacy-preserving aggregate counts/);

  const bothFr = buildLandingStatCards({
    updatedAt: '2026-12-10T12:00:00.000Z',
    pharmaciesActive30d: 1,
    pharmaciesAllTime: 2,
    patientSubmissionsTotal: 25,
  }, 'fr');
  assert.equal(bothFr.cards[0].value, '1');
  assert.equal(bothFr.cards[0].label, 'Pharmacie active');
  assert.equal(bothFr.cards[1].value, '25');
  assert.equal(bothFr.cards[1].label, 'Demandes préparées');
  assert.match(bothFr.note, /Mise à jour :/);
});

test('buildPages ships static /usage-snapshot.json outside _routes.json (zero Worker invocations)', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ps-usage-build-'));
  try {
    const outDir = path.join(tmp, 'dist');
    buildPages({ outDir });
    const snapshot = JSON.parse(await fs.readFile(path.join(outDir, 'usage-snapshot.json'), 'utf8'));
    assert.equal(snapshot.schemaVersion, 1);
    assert.equal(typeof snapshot.pharmaciesActive30d, 'number');
    const routes = JSON.parse(await fs.readFile(path.join(outDir, '_routes.json'), 'utf8'));
    assert.equal(routes.include.includes('/usage-snapshot.json'), false);
    assert.equal(routes.include.some((p) => p.includes('usage')), false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
