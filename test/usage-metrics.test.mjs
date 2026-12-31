import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as vaultCrypto from '../clinical/shared/vault-crypto.mjs';
import { ART77_MANDATE_SHA256, ART77_MANDATE_VERSION } from '../clinical/shared/privacy-governance.mjs';
import { createD1RemoteVaultStore, handleRemoteVaultRequest } from '../cloudflare/worker/remote-vault-core.mjs';
import { resetPagesRateLimits } from '../cloudflare/worker/pages-guard.mjs';
import {
  USAGE_METRICS,
  buildConfidentialPublicStats,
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
import { onRequest as onAiAssist } from '../functions/api/ai/assist.js';
import { onRequest as onAiQuestions } from '../functions/api/ai/questions.js';
import { onRequest as onAiTranslate } from '../functions/api/ai/translate.js';
import { onRequest as onEmailReceipt } from '../functions/api/email-receipt.js';
import { onRequest as onFeedback } from '../functions/api/feedback.js';
import { onRequest as onUsageBeacon } from '../functions/api/usage/beacon.js';
import { onRequest as onUsagePublic } from '../functions/api/usage/public.js';
import { fetchStripeDonationsSummary } from '../cloudflare/worker/stripe-donations.mjs';
import { buildTransparencyEconomics, computeClinicalImpact } from '../cloudflare/worker/transparency-economics.mjs';
import { buildPages } from '../scripts/build-pages.mjs';
import { buildEnvPatchPayload, parsePublicConfigArgs } from '../scripts/public-stats-config.mjs';
import { computeGitActivityFromTimestamps } from '../scripts/refresh-git-activity.mjs';
import { bindSqlLiterals, formatUsageReport, parseArgs, renderUsageHtmlReport } from '../scripts/usage-report.mjs';
import { buildTrendChartSvg, formatCadCurrency, formatQuebecTimestamp, formatStatsNumber, STATS_COPY } from '../site/statistiques.js';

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
    SELF_HOSTED_MODE: 'true',
    DIRECT_LINK_AUTH_TOKEN: 'dl-secret-token-1234',
    RESEND_API_KEY: 're_test_key_123456',
    RESEND_FROM: 'Pharmasoins <noreply@example.com>',
    TELNYX_API_KEY: 'KEY_test_telnyx_123456',
    TELNYX_FROM: '+15145550199',
  };

  // Sign bilateral compliance agreement before opening a public-inbox session (required gate).
  const compRes = await handleRemoteVaultRequest(
    new Request(`${publicOrigin}/api/remote-vault/compliance/sign`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        vaultId,
        version: ART77_MANDATE_VERSION,
        sha256: ART77_MANDATE_SHA256,
        termsVersion: '2026-12-04-v1',
        accepted: true,
        declaredAuthority: true,
        pharmacyName: 'Pharmacie Test Métriques',
        rprpName: 'Dre Jeanne RPRP',
        rprpTitle: 'Pharmacienne propriétaire / RPRP',
        rprpEmail: 'rprp@pharmacie.example',
        neq: '1234567890',
        scopes: { hostedAi: true, smsLink: true, zeroKnowledgeRelay: true },
        acceptedAt: new Date().toISOString(),
      }),
    }),
    env,
    { store },
  );
  assert.equal(compRes.status, 200);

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
    schemaVersion: 2,
    updatedAt: '2026-12-20T15:00:00.000Z',
    pharmaciesActive30d: 3,
    pharmaciesAllTime: 4,
    patientSubmissionsTotal: 57,
    directLinksTotal: 7,
    aiAnalysesTotal: 9,
    foldersCreatedTotal: 0,
    consultationsCreatedTotal: 0,
    consultationsCompletedTotal: 0,
    followupsCompletedTotal: 0,
    vaccinationsRecordedTotal: 0,
    aiTotalUses: 9,
  });

  const report = formatUsageReport(summary, { source: 'test' });
  assert.match(report, /Active last 30 days:\s+3/);
  assert.match(report, /Patient submissions:\s+17 \/ 57/);

  const htmlReport = renderUsageHtmlReport(summary, { source: 'test' });
  assert.match(htmlReport, /Zero-PHI Usage Dashboard/);
  assert.match(htmlReport, /<svg viewBox="0 0 720 190"/);

  assert.equal(
    bindSqlLiterals('SELECT * FROM t WHERE a = ?1 AND b = ?2', ['pharmacy_active', 12345]),
    "SELECT * FROM t WHERE a = 'pharmacy_active' AND b = 12345",
  );
  assert.deepEqual(parseArgs(['--json', '--days', '14', '--db', 'custom']), {
    json: true,
    html: null,
    open: false,
    publicJson: null,
    migrate: false,
    help: false,
    db: 'custom',
    days: 14,
  });
  const htmlOpts = parseArgs(['--html', '--public-json', 'out.json']);
  assert.ok(htmlOpts.html && htmlOpts.html.endsWith('pharmasoins-usage-report.html'));
  assert.equal(htmlOpts.open, false);
  assert.equal(htmlOpts.publicJson, 'out.json');
  const openOpts = parseArgs(['--open']);
  assert.equal(openOpts.open, true);
  assert.equal(openOpts.html, path.join('.tmp-usage', 'pharmasoins-usage-report.html'));
});

test('usage beacon validates strictly without PHI/PII and new server piggybacks record aggregates', async () => {
  resetUsageMetricsCache();
  resetPagesRateLimits();
  const { sqlite, db } = await setupMigratedDb({ includeUsage: true });
  const publicOrigin = 'https://pharmasoins.ca';
  const env = {
    PUBLIC_ORIGIN: publicOrigin,
    REMOTE_VAULT_DB: db,
    SELF_HOSTED_MODE: 'true',
    RESEND_API_KEY: 're_test_key_123456',
    RESEND_FROM: 'Pharmasoins <noreply@example.com>',
    EMAIL_RECEIPT_AUTH_TOKEN: 'rcpt-secret-token-1234',
  };

  // Reject GET, cross-origin, PII fields, unknown metrics, oversized deltas, bad workspaceHash
  assert.equal((await onUsageBeacon({
    request: new Request(`${publicOrigin}/api/usage/beacon`, { method: 'GET' }),
    env,
  })).status, 405);
  assert.equal((await onUsageBeacon({
    request: new Request(`${publicOrigin}/api/usage/beacon`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ events: [{ metric: 'consultation_created' }] }),
    }),
    env,
  })).status, 403);
  for (const badBody of [
    { events: [{ metric: 'vault_created', name: 'Jean Patient' }] },
    { events: [{ metric: 'consultation_created', ramq: 'JEAJ80010100' }] },
    { events: [{ metric: 'unknown_metric' }] },
    { events: [{ metric: 'vault_opened', workspaceHash: 'not-24-hex' }] },
    { events: [{ metric: 'consultation_created', delta: 999 }] },
  ]) {
    const res = await onUsageBeacon({
      request: new Request(`${publicOrigin}/api/usage/beacon`, {
        method: 'POST',
        headers: { origin: publicOrigin, 'content-type': 'application/json' },
        body: JSON.stringify(badBody),
      }),
      env,
    });
    assert.equal(res.status, 400);
  }

  // Accept valid batched events & deduplicate distinct folder hashes
  const h1 = 'a'.repeat(24);
  const h2 = 'b'.repeat(24);
  const trialHash = 'c'.repeat(24);
  const b1 = await onUsageBeacon({
    request: new Request(`${publicOrigin}/api/usage/beacon`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        events: [
          { metric: 'vault_created', workspaceHash: h1 },
          { metric: 'vault_created', workspaceHash: h1 },
          { metric: 'vault_created', workspaceHash: h2 },
          { metric: 'vault_opened', workspaceHash: h1 },
          { metric: 'test_mode_started', workspaceHash: trialHash },
          { metric: 'consultation_created', delta: 4 },
          { metric: 'consultation_completed', delta: 3 },
          { metric: 'followup_created', delta: 2 },
          { metric: 'followup_completed', delta: 1 },
          { metric: 'vaccination_recorded', delta: 2 },
        ],
      }),
    }),
    env,
  });
  assert.equal(b1.status, 202);
  assert.equal((await b1.json()).accepted, 10);

  // Server piggybacks: ai/assist, ai/questions, ai/translate, email-receipt, feedback
  const assistRes = await onAiAssist({
    request: new Request(`${publicOrigin}/api/ai/assist`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'evaluation', category: 'consultation', form: { answers: { reason: 'Toux' } } }),
    }),
    env,
  });
  assert.equal(assistRes.status, 200);

  const qRes = await onAiQuestions({
    request: new Request(`${publicOrigin}/api/ai/questions`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ motif: 'Mal de gorge' }),
    }),
    env,
  });
  assert.equal(qRes.status, 200);

  const trRes = await onAiTranslate({
    request: new Request(`${publicOrigin}/api/ai/translate`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ targetLocale: 'en', motif: 'Toux sèche' }),
    }),
    env,
  });
  assert.equal(trRes.status, 200);

  const okFetch = async () => new Response(JSON.stringify({ id: 'msg-ok' }), { status: 200 });
  const rcptRes = await onEmailReceipt({
    request: new Request(`${publicOrigin}/api/email-receipt`, {
      method: 'POST',
      headers: {
        origin: publicOrigin,
        'content-type': 'application/json',
        'x-ps-email-receipt-token': env.EMAIL_RECEIPT_AUTH_TOKEN,
      },
      body: JSON.stringify({
        email: 'patient@example.invalid',
        url: `${publicOrigin}/remise#r=${'1'.repeat(64)}`,
        caseCode: 'PS123',
        locale: 'fr',
      }),
    }),
    env,
    fetchImpl: okFetch,
  });
  assert.equal(rcptRes.status, 200);

  const fbRes = await onFeedback({
    request: new Request(`${publicOrigin}/api/feedback`, {
      method: 'POST',
      headers: { origin: publicOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({
        role: 'pharmacist',
        category: 'enhancement',
        area: 'tableau',
        title: 'Amélioration triage',
        message: 'Très utile au comptoir pour le triage des consultations.',
        privacyConfirmed: true,
        locale: 'fr',
      }),
    }),
    env,
    fetchImpl: okFetch,
  });
  assert.equal(fbRes.status, 200);

  const summary = await queryUsageSummary(db, { now: Date.now(), days: 30 });
  assert.equal(summary.folders.createdAllTime, 2);
  assert.equal(summary.folders.activeAllTime, 1);
  assert.equal(summary.trials.startedAllTime, 1);
  assert.equal(summary.trials.distinctSessionsAllTime, 1);
  assert.equal(summary.consultations.createdAllTime, 4);
  assert.equal(summary.consultations.completedAllTime, 3);
  assert.equal(summary.consultations.resolutionRateAllTimePct, 75);
  assert.equal(summary.totals.followupsCreated, 2);
  assert.equal(summary.totals.followupsCompleted, 1);
  assert.equal(summary.totals.vaccinationsRecorded, 2);
  assert.equal(summary.totals.aiAssists, 1);
  assert.equal(summary.totals.aiQuestions, 1);
  assert.equal(summary.totals.aiTranslations, 1);
  assert.equal(summary.totals.emailReceipts, 1);
  assert.equal(summary.totals.feedbackSubmitted, 1);
  assert.ok(!JSON.stringify(sqlite.prepare('SELECT actor_hash FROM usage_daily_actors').all()).includes(h1),
    'server re-hashes workspaceHash before storage');
});

test('buildPages ships clean landing page without usage-snapshot.json while keeping write-only usage beacon route', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ps-usage-build-'));
  try {
    const outDir = path.join(tmp, 'dist');
    buildPages({ outDir });
    await assert.rejects(fs.access(path.join(outDir, 'usage-snapshot.json')));
    const indexHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf8');
    assert.equal(indexHtml.includes('id="landing-stats"'), false);
    const routes = JSON.parse(await fs.readFile(path.join(outDir, '_routes.json'), 'utf8'));
    assert.equal(routes.include.includes('/api/usage/*'), true);
    assert.equal(routes.include.includes('/api/usage'), false);

    // Ready-to-flip public analytics page, headers, and redirects are shipped cleanly.
    const statsHtml = await fs.readFile(path.join(outDir, 'statistiques.html'), 'utf8');
    assert.match(statsHtml, /<link rel="canonical" href="https:\/\/pharmasoins\.ca\/statistiques">/);
    assert.match(statsHtml, /<meta name="robots" content="noindex">/);
    const statsJs = await fs.readFile(path.join(outDir, 'statistiques.js'), 'utf8');
    assert.doesNotMatch(statsJs, /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/);
    const headers = await fs.readFile(path.join(outDir, '_headers'), 'utf8');
    for (const p of ['/statistiques', '/statistiques.html']) {
      const idx = headers.indexOf(`\n${p}\n`);
      assert.ok(idx >= 0, `${p} missing from _headers`);
      assert.match(headers.slice(idx).split('\n\n')[0], /Cache-Control: no-store/, p);
    }
    const redirects = await fs.readFile(path.join(outDir, '_redirects'), 'utf8');
    assert.ok(redirects.includes('/stats /statistiques 308'), redirects);
    assert.ok(redirects.includes('/analytics /statistiques 308'), redirects);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('buildConfidentialPublicStats enforces zero-PHI & k-anonymity suppression across empty, small, and mature cohorts', async () => {
  const emptySummary = await queryUsageSummary(null, { now: Date.UTC(2026, 11, 20, 12, 0, 0), days: 30 });
  const emptyPublic = buildConfidentialPublicStats(emptySummary);
  assert.equal(emptyPublic.privacy.cohortSuppressed, false);
  assert.equal(emptyPublic.privacy.suppressedDays, 0);
  assert.equal(emptyPublic.adoption.foldersCreatedTotal, 0);
  assert.equal(emptyPublic.totals.consultationCompletionRatePct, null);
  const emptyJson = JSON.stringify(emptyPublic);
  for (const forbidden of ['liveSessionsNow', 'activeRemoteSessionsNow', 'trustedRemoteDevicesNow', 'cloudMirrorAccounts', 'remoteEnrollments', 'remoteLogins', 'testModeStarted', 'emailReceipts', 'feedbackSubmitted']) {
    assert.equal(emptyJson.includes(forbidden), false, `must not expose ${forbidden}`);
  }

  // Small cohort (< 3 distinct pharmacies/folders): suppress totals & all daily rows.
  const smallStats = buildConfidentialPublicStats({
    updatedAt: '2026-12-20T12:00:00Z',
    windowDays: 30,
    pharmacies: { active30d: 2, allTime: 2, liveSessionsNow: 1 },
    folders: { created30d: 2, createdAllTime: 2, activeAllTime: 2 },
    totals: { consultationsCreated: 12, consultationsCompleted: 9, patientSubmissions: 5 },
    last30d: { consultationsCreated: 12, consultationsCompleted: 9, patientSubmissions: 5 },
    daily: [{ day: '2026-12-20', pharmaciesActive: 2, foldersActive: 2, consultationsCreated: 12 }],
  });
  assert.equal(smallStats.privacy.cohortSuppressed, true);
  assert.equal(smallStats.adoption.pharmaciesAllTime, null);
  assert.equal(smallStats.adoption.pharmaciesActive30dSuppressed, true);
  assert.equal(smallStats.totals.consultationsCreated, null);
  assert.equal(smallStats.last30d.consultationsCreated, null);
  assert.deepEqual(smallStats.daily, [{ day: '2026-12-20', suppressed: true }]);

  // Mature cohort (>= 3): show mature days & cumulative counts, suppress single sub-threshold days.
  const matureStats = buildConfidentialPublicStats({
    updatedAt: '2026-12-20T12:00:00Z',
    windowDays: 30,
    pharmacies: { active30d: 4, allTime: 5, liveSessionsNow: 3, activeRemoteSessionsNow: 2, trustedRemoteDevicesNow: 6 },
    folders: { created30d: 3, createdAllTime: 6, activeAllTime: 5 },
    totals: { consultationsCreated: 10, consultationsCompleted: 8, followupsCompleted: 4, vaccinationsRecorded: 7, patientSubmissions: 9, directLinksSms: 2, directLinksEmail: 3, aiAnalyses: 4, aiAssists: 2, aiQuestions: 1, aiTranslations: 1, backupsExported: 5 },
    last30d: { consultationsCreated: 6, consultationsCompleted: 5, followupsCompleted: 3, vaccinationsRecorded: 4, patientSubmissions: 5, directLinksSms: 1, directLinksEmail: 2, aiAnalyses: 2, aiAssists: 1, aiQuestions: 1, aiTranslations: 0 },
    daily: [
      { day: '2026-12-20', pharmaciesActive: 4, foldersActive: 4, consultationsCreated: 6, consultationsCompleted: 5, followupsCompleted: 3, vaccinationsRecorded: 2, patientSubmissions: 4, aiTotal: 3 },
      { day: '2026-12-19', pharmaciesActive: 2, foldersActive: 2, consultationsCreated: 4, consultationsCompleted: 3, followupsCompleted: 1, vaccinationsRecorded: 5, patientSubmissions: 5, aiTotal: 1 },
    ],
  });
  assert.equal(matureStats.privacy.cohortSuppressed, false);
  assert.equal(matureStats.privacy.suppressedDays, 1);
  assert.equal(matureStats.adoption.foldersCreatedTotal, 6);
  assert.equal(matureStats.adoption.pharmaciesActive30d, 4);
  assert.equal(matureStats.totals.consultationCompletionRatePct, 80);
  assert.equal(matureStats.totals.directLinks, 5);
  assert.equal(matureStats.totals.aiTotalUses, 8);
  assert.equal(matureStats.daily[0].suppressed, false);
  assert.equal(matureStats.daily[0].pharmaciesActive, 4);
  assert.deepEqual(matureStats.daily[1], { day: '2026-12-19', suppressed: true });

  // Fewer than 5 total consultations leaves completion rate null.
  const lowVolume = buildConfidentialPublicStats({
    pharmacies: { active30d: 3, allTime: 3 },
    folders: { createdAllTime: 3 },
    totals: { consultationsCreated: 4, consultationsCompleted: 3 },
    last30d: {},
    daily: [],
  });
  assert.equal(lowVolume.totals.consultationCompletionRatePct, null);
});

test('/api/usage/public fails closed by default, enforces founder Bearer auth, and caches k-anonymized public mode', async () => {
  resetUsageMetricsCache();
  resetPagesRateLimits();
  const { db } = await setupMigratedDb({ includeUsage: true });
  const now = Date.now();
  for (let i = 1; i <= 4; i += 1) {
    await recordUsageActor({ REMOTE_VAULT_DB: db }, USAGE_METRICS.PHARMACY_ACTIVE, `pub-${i}`, { now });
    await recordUsageActor({ REMOTE_VAULT_DB: db }, USAGE_METRICS.VAULT_CREATED, `folder-${i}`, { now });
  }
  await recordUsageCount({ REMOTE_VAULT_DB: db }, USAGE_METRICS.CONSULTATION_CREATED, { delta: 6, now });
  await recordUsageCount({ REMOTE_VAULT_DB: db }, USAGE_METRICS.CONSULTATION_COMPLETED, { delta: 4, now });

  const founderToken = 'founder-secret-token-1234567890';
  const baseUrl = 'https://pharmasoins.ca/api/usage/public';

  // Method & query-string token rejection.
  assert.equal((await onUsagePublic({ request: new Request(baseUrl, { method: 'POST' }), env: { REMOTE_VAULT_DB: db } })).status, 405);
  const queryTokenRes = await onUsagePublic({ request: new Request(`${baseUrl}?token=leak`), env: { REMOTE_VAULT_DB: db } });
  assert.equal(queryTokenRes.status, 400);
  assert.equal((await queryTokenRes.json()).code, 'token-in-query-forbidden');

  // Private mode does not touch D1.
  const throwingDb = {
    prepare() {
      throw new Error('D1 should not be queried in private mode without auth');
    },
  };
  const privRes = await onUsagePublic({
    request: new Request(baseUrl, { method: 'GET' }),
    env: { REMOTE_VAULT_DB: throwingDb, USAGE_STATS_READ_TOKEN: founderToken },
  });
  assert.equal(privRes.status, 200);
  assert.equal(privRes.headers.get('cache-control'), 'no-store');
  assert.equal(privRes.headers.get('vary'), 'Authorization');
  assert.deepEqual(await privRes.json(), {
    ok: true,
    public: false,
    mode: 'private',
    founderAuthConfigured: true,
  });

  // Invalid Bearer returns 401; valid Bearer unlocks full summary + publicPreview.
  const badAuthRes = await onUsagePublic({
    request: new Request(baseUrl, { headers: { authorization: 'Bearer wrong-token', 'cf-connecting-ip': '198.51.100.10' } }),
    env: { REMOTE_VAULT_DB: db, USAGE_STATS_READ_TOKEN: founderToken },
  });
  assert.equal(badAuthRes.status, 401);

  const okFounderRes = await onUsagePublic({
    request: new Request(baseUrl, { headers: { authorization: `Bearer ${founderToken}`, 'cf-connecting-ip': '198.51.100.11' } }),
    env: { REMOTE_VAULT_DB: db, USAGE_STATS_READ_TOKEN: founderToken },
  });
  assert.equal(okFounderRes.status, 200);
  assert.equal(okFounderRes.headers.get('cache-control'), 'no-store');
  const founderBody = await okFounderRes.json();
  assert.equal(founderBody.mode, 'founder');
  assert.equal(founderBody.public, false);
  assert.equal(founderBody.summary.folders.createdAllTime, 4);
  assert.equal(founderBody.publicPreview.totals.consultationsCreated, 6);

  // Brute-force auth rate limit (> 20 attempts / 10 min per IP).
  resetPagesRateLimits();
  for (let i = 0; i < 20; i += 1) {
    const r = await onUsagePublic({
      request: new Request(baseUrl, { headers: { authorization: 'Bearer bad', 'cf-connecting-ip': '198.51.100.77' } }),
      env: { REMOTE_VAULT_DB: db, USAGE_STATS_READ_TOKEN: founderToken },
    });
    assert.equal(r.status, 401);
  }
  const throttled = await onUsagePublic({
    request: new Request(baseUrl, { headers: { authorization: 'Bearer bad', 'cf-connecting-ip': '198.51.100.77' } }),
    env: { REMOTE_VAULT_DB: db, USAGE_STATS_READ_TOKEN: founderToken },
  });
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) >= 1);

  // Public mode returns 5-min cached k-anonymized payload with no operational leakage.
  resetPagesRateLimits();
  const pubRes = await onUsagePublic({
    request: new Request(baseUrl, { headers: { 'cf-connecting-ip': '198.51.100.88' } }),
    env: { REMOTE_VAULT_DB: db, PUBLIC_USAGE_STATS_ENABLED: 'true', USAGE_STATS_READ_TOKEN: founderToken },
  });
  assert.equal(pubRes.status, 200);
  assert.equal(pubRes.headers.get('cache-control'), 'public, max-age=300, stale-while-revalidate=60');
  assert.equal(pubRes.headers.get('vary'), 'Authorization');
  const pubBody = await pubRes.json();
  assert.equal(pubBody.public, true);
  assert.equal(pubBody.mode, 'public');
  assert.equal(pubBody.stats.adoption.foldersCreatedTotal, 4);
  assert.equal(pubBody.stats.totals.consultationsCreated, 6);
  assert.equal(pubBody.stats.impact.consultationsCompleted, 4);
  assert.ok(pubBody.stats.economics.costItems.length >= 9);
  assert.equal(founderBody.impact.consultationsCompleted, 4);
  assert.ok(founderBody.economics.directCosts.cumulativeCad > 0);
  assert.equal('summary' in pubBody, false);
});

test('public-stats-config parses arguments cleanly and patches only target production env vars', () => {
  assert.deepEqual(parsePublicConfigArgs([]), {
    mode: 'status',
    publicValue: null,
    project: 'pharmasoins-git',
    origin: 'https://pharmasoins.ca',
    deploy: true,
    help: false,
  });
  assert.deepEqual(parsePublicConfigArgs(['--public', 'on', '--no-deploy', '--project', 'custom-proj']), {
    mode: 'set-public',
    publicValue: true,
    project: 'custom-proj',
    origin: 'https://pharmasoins.ca',
    deploy: false,
    help: false,
  });
  assert.equal(parsePublicConfigArgs(['--public', 'off']).publicValue, false);
  assert.equal(parsePublicConfigArgs(['--init-founder-token']).mode, 'init-founder-token');
  assert.throws(() => parsePublicConfigArgs(['--public', 'maybe']), /Invalid --public value/);

  const patch = buildEnvPatchPayload({
    PUBLIC_USAGE_STATS_ENABLED: { type: 'plain_text', value: 'true' },
  });
  assert.deepEqual(patch, {
    deployment_configs: {
      production: {
        env_vars: {
          PUBLIC_USAGE_STATS_ENABLED: { type: 'plain_text', value: 'true' },
        },
      },
    },
  });
});

test('statistiques frontend helpers format FR/EN values cleanly without inline hacks', () => {
  assert.equal(typeof STATS_COPY.fr.heroTitle, 'string');
  assert.equal(typeof STATS_COPY.en.heroTitle, 'string');
  assert.equal(formatStatsNumber(null, 'fr'), '—');
  assert.ok(formatStatsNumber(1234, 'en').includes('1'));
  assert.match(formatQuebecTimestamp('2026-12-20T15:00:00Z', 'fr'), /heure du Québec/);
  assert.match(formatQuebecTimestamp('2026-12-20T15:00:00Z', 'en'), /Quebec time/);

  // Minimal XML-capable mock Document verifies pure createElementNS SVG construction.
  const fakeDoc = {
    createElementNS(ns, tag) {
      const attrs = {};
      const children = [];
      return {
        ns,
        tag,
        attrs,
        children,
        textContent: '',
        setAttribute(k, v) { attrs[k] = v; },
        appendChild(c) { children.push(c); return c; },
      };
    },
  };
  assert.equal(buildTrendChartSvg([{ day: '2026-12-20', suppressed: true }], { doc: fakeDoc }), null);
  const svg = buildTrendChartSvg([
    { day: '2026-12-20', suppressed: false, consultationsCreated: 5, consultationsCompleted: 4, patientSubmissions: 3 },
    { day: '2026-12-19', suppressed: false, consultationsCreated: 2, consultationsCompleted: 1, patientSubmissions: 2 },
  ], { doc: fakeDoc });
  assert.equal(svg.tag, 'svg');
  assert.ok(svg.children.some((c) => c.tag === 'polyline'));
  assert.ok(svg.children.some((c) => c.tag === 'circle'));
  assert.equal(formatCadCurrency(null, 'fr'), '—');
  assert.match(formatCadCurrency(134.95, 'fr'), /^134,95\s\$ CAD$/);
  assert.equal(formatCadCurrency(134.95, 'en'), '$134.95 CAD');
});

test('computeGitActivityFromTimestamps clusters sessions cleanly across multi-day commit history', () => {
  const empty = computeGitActivityFromTimestamps([]);
  assert.deepEqual(empty, {
    commits: 0,
    firstCommit: null,
    lastCommit: null,
    activeDays: 0,
    codingSessions: 0,
    estimatedHours: 0,
    methodology: { sessionGapMinutes: 120, preCommitRampMinutes: 25, minSessionMinutes: 30 },
  });

  // 1 commit on day 1 -> 1 session, min 30 min = 1h rounded; gap > 2h starts session 2 (90m + 25m = 115m)
  const base = Math.trunc(Date.UTC(2026, 10, 10, 14, 0, 0) / 1000);
  const res = computeGitActivityFromTimestamps([
    base + 14400 + 5400, // Session 2 end (+90m)
    base,                // Session 1
    base + 14400,        // Session 2 start (+4h > 2h gap)
  ]);
  assert.equal(res.commits, 3);
  assert.equal(res.activeDays, 1);
  assert.equal(res.codingSessions, 2);
  // 30 + 115 = 145 min -> Math.round(145/60) = 2h
  assert.equal(res.estimatedHours, 2);
  assert.equal(res.firstCommit, '2026-11-10');
  assert.equal(res.lastCommit, '2026-11-10');
});

test('fetchStripeDonationsSummary aggregates paginated CAD transactions without donor PII and fails open', async () => {
  const unconf = await fetchStripeDonationsSummary({});
  assert.equal(unconf.configured, false);
  assert.equal(unconf.status, 'unconfigured');
  assert.equal(unconf.netCad, 0);

  const now = Date.UTC(2026, 11, 15, 18, 0, 0);
  const recentSec = Math.trunc((now - 5 * 86_400_000) / 1000);
  const oldSec = Math.trunc((now - 45 * 86_400_000) / 1000);
  const urls = [];
  const fakeFetch = async (url) => {
    urls.push(url);
    if (!url.includes('starting_after=')) {
      return {
        ok: true,
        async json() {
          return {
            has_more: true,
            data: [
              { id: 'txn_1', type: 'charge', currency: 'cad', amount: 2500, fee: 103, net: 2397, created: recentSec, customer: 'cus_secret' },
              { id: 'txn_2', type: 'charge', currency: 'cad', amount: 5000, fee: 175, net: 4825, created: oldSec, billing_details: { email: 'donor@example.com' } },
              { id: 'txn_usd', type: 'charge', currency: 'usd', amount: 9999, fee: 500, net: 9499, created: recentSec },
            ],
          };
        },
      };
    }
    return {
      ok: true,
      async json() {
        return {
          has_more: false,
          data: [
            { id: 'txn_3', type: 'refund', currency: 'cad', amount: -500, fee: 0, net: -500, created: recentSec },
          ],
        };
      },
    };
  };

  const okSum = await fetchStripeDonationsSummary({ STRIPE_SECRET_KEY: 'sk_test_1234567890' }, { fetchImpl: fakeFetch, now });
  assert.equal(urls.length, 2);
  assert.equal(okSum.status, 'ok');
  assert.equal(okSum.grossCad, 75);
  assert.equal(okSum.stripeFeesCad, 2.78);
  assert.equal(okSum.refundsCad, 5);
  assert.equal(okSum.netCad, 67.22);
  assert.equal(okSum.donationCount, 2);
  assert.equal(okSum.last30dNetCad, 23.97);
  assert.equal(okSum.last30dCount, 1);
  assert.equal(JSON.stringify(okSum).includes('donor@example.com'), false);
  assert.equal(JSON.stringify(okSum).includes('cus_secret'), false);

  const failed = await fetchStripeDonationsSummary(
    { STRIPE_SECRET_KEY: 'sk_test_1234567890' },
    { fetchImpl: async () => ({ ok: false, status: 500 }) },
  );
  assert.equal(failed.configured, true);
  assert.equal(failed.status, 'unavailable');
  assert.equal(failed.netCad, 0);
});

test('buildTransparencyEconomics and computeClinicalImpact compute exact cost formulas, coverage, and k-anonymity masking', () => {
  const sampleSummary = {
    pharmacies: { allTime: 16, active30d: 16 },
    folders: { createdAllTime: 4 },
    totals: {
      consultationsCreated: 10,
      consultationsCompleted: 8,
      followupsCompleted: 6,
      vaccinationsRecorded: 5,
      patientSubmissions: 12,
      directLinksSms: 20,
      directLinksEmail: 4,
      aiAnalyses: 30,
      aiAssists: 10,
      aiQuestions: 8,
      aiTranslations: 2,
    },
    last30d: {
      directLinksSms: 10,
      aiAnalyses: 20,
      aiAssists: 5,
      aiQuestions: 5,
      aiTranslations: 0,
    },
  };

  const suppressedImpact = computeClinicalImpact(sampleSummary, { cohortSuppressed: true });
  assert.equal(suppressedImpact.suppressed, true);
  assert.equal(suppressedImpact.estimatedHoursSaved, null);

  const impact = computeClinicalImpact(sampleSummary, { cohortSuppressed: false });
  assert.equal(impact.suppressed, false);
  assert.equal(impact.aiTotalUses, 50);
  // 12*4 + 8*5 + 6*2 + 5*3 + 50*1.5 = 48 + 40 + 12 + 15 + 75 = 190 min = 3.2 hrs
  assert.equal(impact.estimatedMinutesSaved, 190);
  assert.equal(impact.estimatedHoursSaved, 3.2);

  const econ = buildTransparencyEconomics({
    summary: sampleSummary,
    stripeDonations: { status: 'ok', grossCad: 50, netCad: 48.25, stripeFeesCad: 1.75, refundsCad: 0, donationCount: 2, last30dNetCad: 48.25 },
    env: {
      COST_OTHER_MONTHLY_CAD: '12.50',
      COST_OTHER_LABEL_FR: 'Registre test',
      COST_OTHER_LABEL_EN: 'Test registry',
      MANUAL_DONATIONS_CAD: '20',
      MANUAL_DONATIONS_COUNT: '0',
      PERSONAL_TIME_EXTRA_HOURS: '10',
    },
    gitActivity: { commits: 100, activeDays: 20, codingSessions: 30, estimatedHours: 90, firstCommit: '2026-11-07', lastCommit: '2026-12-15' },
    now: Date.UTC(2026, 11, 15, 0, 0, 0),
    publicMode: true,
  });

  const byId = new Map(econ.costItems.map((i) => [i.id, i]));
  assert.equal(byId.get('dev_ai_tools').monthlyCad, 114.98);
  assert.equal(byId.get('server_host').monthlyCad, 20);
  assert.equal(byId.get('web_infra').monthlyCad, 7);
  assert.equal(byId.get('sms_delivery').liveUsageCount, 20);
  assert.equal(byId.get('clinical_ai_canada').cumulativeCad, 2);
  assert.match(byId.get('clinical_ai_canada').labelFr, /règles de confidentialité du Québec/);
  assert.match(byId.get('clinical_ai_canada').labelEn, /Quebec confidentiality rules/);
  assert.equal(byId.get('domain_ca').cumulativeCad, 18);
  assert.equal(byId.get('directory_lookup').monthlyCad, 0);
  assert.equal(byId.get('transactional_email').monthlyCad, 0);
  assert.equal(byId.get('payment_processing').cumulativeCad, 1.75);
  assert.equal(byId.get('other_ops').monthlyCad, 12.5);
  assert.equal(econ.volunteerTime.estimatedHours, 100);
  assert.equal(econ.volunteerTime.estimatedValueCad, 7500);
  assert.equal(econ.donations.netCad, 68.25);
  assert.equal(econ.donations.donationCountSuppressed, true);
  assert.equal(econ.donations.donationCount, null);
  assert.ok(econ.donations.coverageDirectPct > 0);
  assert.equal(econ.donations.founderOutOfPocketCad, Math.round((econ.directCosts.cumulativeCad - 68.25) * 100) / 100);
  assert.doesNotMatch(
    JSON.stringify(econ.costItems),
    /\b(?:Google AI Pro|Telnyx|Cloudflare|Bedrock|Vertex|Google Places|Stripe|Resend|Haiku|Sonnet|coffre)\b/i,
  );
  assert.doesNotMatch(JSON.stringify(econ.costItems), /certifié Loi 25/i);
});
