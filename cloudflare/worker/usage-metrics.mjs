// Zero-PHI server-side usage aggregates piggybacking on existing Pages Functions via waitUntil().
// Zero static `node:*` imports so Cloudflare Workers/Pages bundles cleanly without nodejs_compat.

import { sha256Hex } from './pages-guard.mjs';
import { computeClinicalImpact } from './transparency-economics.mjs';

export const USAGE_METRICS = Object.freeze({
  PHARMACY_ACTIVE: 'pharmacy_active',
  PATIENT_SUBMISSIONS: 'patient_submissions',
  DIRECT_LINKS_SMS: 'direct_links_sms',
  DIRECT_LINKS_EMAIL: 'direct_links_email',
  SHORT_LINKS_OPENED: 'short_links_opened',
  AI_ANALYSES: 'ai_analyses',
  AI_ASSISTS: 'ai_assists',
  AI_QUESTIONS: 'ai_questions',
  AI_TRANSLATIONS: 'ai_translations',
  EMAIL_RECEIPTS: 'email_receipts',
  FEEDBACK_SUBMITTED: 'feedback_submitted',
  REMOTE_ENROLLMENTS: 'remote_enrollments',
  REMOTE_LOGINS: 'remote_logins',
  VAULT_CREATED: 'vault_created',
  VAULT_OPENED: 'vault_opened',
  TEST_MODE_STARTED: 'test_mode_started',
  CONSULTATION_CREATED: 'consultation_created',
  CONSULTATION_COMPLETED: 'consultation_completed',
  FOLLOWUP_CREATED: 'followup_created',
  FOLLOWUP_COMPLETED: 'followup_completed',
  VACCINATION_RECORDED: 'vaccination_recorded',
  BACKUP_EXPORTED: 'backup_exported',
});

export const CLIENT_BEACON_METRICS = new Set([
  USAGE_METRICS.VAULT_CREATED,
  USAGE_METRICS.VAULT_OPENED,
  USAGE_METRICS.TEST_MODE_STARTED,
  USAGE_METRICS.CONSULTATION_CREATED,
  USAGE_METRICS.CONSULTATION_COMPLETED,
  USAGE_METRICS.FOLLOWUP_CREATED,
  USAGE_METRICS.FOLLOWUP_COMPLETED,
  USAGE_METRICS.VACCINATION_RECORDED,
  USAGE_METRICS.BACKUP_EXPORTED,
]);

export const CLIENT_ACTOR_METRICS = new Set([
  USAGE_METRICS.VAULT_CREATED,
  USAGE_METRICS.VAULT_OPENED,
  USAGE_METRICS.TEST_MODE_STARTED,
]);

const KNOWN_METRICS = new Set(Object.values(USAGE_METRICS));
const MAX_SEEN_ACTORS = 4096;

const COUNT_UPSERT_SQL = `
  INSERT INTO usage_daily_counts (day, metric, count, updated_at)
  VALUES (?1, ?2, ?3, ?4)
  ON CONFLICT(day, metric) DO UPDATE SET
    count = count + excluded.count,
    updated_at = excluded.updated_at
`;

const ACTOR_INSERT_SQL = `
  INSERT OR IGNORE INTO usage_daily_actors (day, metric, actor_hash, first_seen_at)
  VALUES (?1, ?2, ?3, ?4)
`;

let seenActorsByDb = new WeakMap();

export function resetUsageMetricsCache() {
  seenActorsByDb = new WeakMap();
}

export function utcDayKey(now = Date.now()) {
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  return new Date(ts).toISOString().slice(0, 10);
}

function shiftUtcDay(dayKey, deltaDays) {
  const [y, m, d] = String(dayKey).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

export function resolveUsageDb(env) {
  const db = env?.REMOTE_VAULT_DB || env?.RATE_LIMIT_DB || null;
  return typeof db?.prepare === 'function' ? db : null;
}

export async function hashUsageActor(metric, opaqueId) {
  const digest = await sha256Hex(`usage-actor|${String(metric ?? '').trim()}|${String(opaqueId ?? '').trim()}`);
  return digest.slice(0, 24);
}

function actorSetForDb(db, day) {
  let state = seenActorsByDb.get(db);
  if (!state || state.day !== day) {
    state = { day, keys: new Set() };
    seenActorsByDb.set(db, state);
  }
  return state.keys;
}

export function bindWaitUntil(context) {
  const fn = context?.waitUntil;
  return typeof fn === 'function' ? (promise) => fn.call(context, promise) : null;
}

function dispatchUsagePromise(promise, waitUntil) {
  if (typeof waitUntil === 'function') {
    try {
      waitUntil(promise);
    } catch {
      // Fail-open so telemetry never affects user-facing responses.
    }
    return Promise.resolve(true);
  }
  return promise;
}

export function recordUsageCount(env, metric, { delta = 1, now = Date.now(), waitUntil = null } = {}) {
  const db = resolveUsageDb(env);
  const step = Math.trunc(Number(delta));
  if (!db || !KNOWN_METRICS.has(metric) || !Number.isSafeInteger(step) || step <= 0) {
    return Promise.resolve(false);
  }
  const ts = Number.isFinite(Number(now)) ? Math.trunc(Number(now)) : Date.now();
  const day = utcDayKey(ts);
  const promise = (async () => {
    try {
      await db.prepare(COUNT_UPSERT_SQL).bind(day, metric, step, ts).run();
      return true;
    } catch {
      return false;
    }
  })();
  return dispatchUsagePromise(promise, waitUntil);
}

export function recordUsageActor(env, metric, opaqueId, { now = Date.now(), waitUntil = null } = {}) {
  const db = resolveUsageDb(env);
  const cleanId = String(opaqueId ?? '').trim();
  if (!db || !KNOWN_METRICS.has(metric) || !cleanId) {
    return Promise.resolve(false);
  }
  const ts = Number.isFinite(Number(now)) ? Math.trunc(Number(now)) : Date.now();
  const day = utcDayKey(ts);
  const promise = (async () => {
    let cache = null;
    let cacheKey = '';
    try {
      const actorHash = await hashUsageActor(metric, cleanId);
      cache = actorSetForDb(db, day);
      cacheKey = `${metric}|${actorHash}`;
      if (cache.has(cacheKey)) return true;
      if (cache.size >= MAX_SEEN_ACTORS) cache.clear();
      cache.add(cacheKey);
      await db.prepare(ACTOR_INSERT_SQL).bind(day, metric, actorHash, ts).run();
      return true;
    } catch {
      if (cache && cacheKey) cache.delete(cacheKey);
      return false;
    }
  })();
  return dispatchUsagePromise(promise, waitUntil);
}

function nonNegInt(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? n : (Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0);
}

async function safeFirst(db, sql, binds = []) {
  try {
    return await db.prepare(sql).bind(...binds).first();
  } catch {
    return null;
  }
}

async function safeAll(db, sql, binds = []) {
  try {
    const res = await db.prepare(sql).bind(...binds).all();
    return Array.isArray(res?.results) ? res.results : [];
  } catch {
    return [];
  }
}

function emptyMetricTotals() {
  return {
    patientSubmissions: 0,
    directLinksSms: 0,
    directLinksEmail: 0,
    shortLinksOpened: 0,
    aiAnalyses: 0,
    aiAssists: 0,
    aiQuestions: 0,
    aiTranslations: 0,
    emailReceipts: 0,
    feedbackSubmitted: 0,
    remoteEnrollments: 0,
    remoteLogins: 0,
    vaultCreated: 0,
    testModeStarted: 0,
    consultationsCreated: 0,
    consultationsCompleted: 0,
    followupsCreated: 0,
    followupsCompleted: 0,
    vaccinationsRecorded: 0,
    backupsExported: 0,
  };
}

function assignMetricRow(target, metric, total) {
  const val = nonNegInt(total);
  switch (metric) {
    case USAGE_METRICS.PATIENT_SUBMISSIONS: target.patientSubmissions = val; break;
    case USAGE_METRICS.DIRECT_LINKS_SMS: target.directLinksSms = val; break;
    case USAGE_METRICS.DIRECT_LINKS_EMAIL: target.directLinksEmail = val; break;
    case USAGE_METRICS.SHORT_LINKS_OPENED: target.shortLinksOpened = val; break;
    case USAGE_METRICS.AI_ANALYSES: target.aiAnalyses = val; break;
    case USAGE_METRICS.AI_ASSISTS: target.aiAssists = val; break;
    case USAGE_METRICS.AI_QUESTIONS: target.aiQuestions = val; break;
    case USAGE_METRICS.AI_TRANSLATIONS: target.aiTranslations = val; break;
    case USAGE_METRICS.EMAIL_RECEIPTS: target.emailReceipts = val; break;
    case USAGE_METRICS.FEEDBACK_SUBMITTED: target.feedbackSubmitted = val; break;
    case USAGE_METRICS.REMOTE_ENROLLMENTS: target.remoteEnrollments = val; break;
    case USAGE_METRICS.REMOTE_LOGINS: target.remoteLogins = val; break;
    case USAGE_METRICS.VAULT_CREATED: target.vaultCreated = val; break;
    case USAGE_METRICS.TEST_MODE_STARTED: target.testModeStarted = val; break;
    case USAGE_METRICS.CONSULTATION_CREATED: target.consultationsCreated = val; break;
    case USAGE_METRICS.CONSULTATION_COMPLETED: target.consultationsCompleted = val; break;
    case USAGE_METRICS.FOLLOWUP_CREATED: target.followupsCreated = val; break;
    case USAGE_METRICS.FOLLOWUP_COMPLETED: target.followupsCompleted = val; break;
    case USAGE_METRICS.VACCINATION_RECORDED: target.vaccinationsRecorded = val; break;
    case USAGE_METRICS.BACKUP_EXPORTED: target.backupsExported = val; break;
    default: break;
  }
}

function actorAggSql(whereExtra = '') {
  return `SELECT
    COUNT(DISTINCT CASE WHEN day = ?2 THEN actor_hash END) AS active_today,
    COUNT(DISTINCT CASE WHEN day >= ?3 THEN actor_hash END) AS active_7d,
    COUNT(DISTINCT CASE WHEN day >= ?4 THEN actor_hash END) AS active_30d,
    COUNT(DISTINCT actor_hash) AS all_time
  FROM usage_daily_actors
  WHERE metric = ?1${whereExtra}`;
}

export async function queryUsageSummary(db, { now = Date.now(), days = 30 } = {}) {
  const ts = Number.isFinite(Number(now)) ? Math.trunc(Number(now)) : Date.now();
  const windowDays = Math.min(365, Math.max(1, Math.trunc(Number(days) || 30)));
  const dailyHorizon = Math.min(windowDays, 30);
  const today = utcDayKey(ts);
  const since7d = shiftUtcDay(today, -6);
  const since30d = shiftUtcDay(today, -29);
  const sinceWindow = shiftUtcDay(today, -(windowDays - 1));
  const sinceDaily = shiftUtcDay(today, -(dailyHorizon - 1));

  if (!db || typeof db.prepare !== 'function') {
    return {
      schemaVersion: 2,
      updatedAt: new Date(ts).toISOString(),
      windowDays,
      pharmacies: {
        activeToday: 0,
        active7d: 0,
        active30d: 0,
        allTime: 0,
        cloudMirrorAccounts: 0,
        liveSessionsNow: 0,
        activeRemoteSessionsNow: 0,
        trustedRemoteDevicesNow: 0,
      },
      folders: {
        createdToday: 0,
        created7d: 0,
        created30d: 0,
        createdAllTime: 0,
        activeToday: 0,
        active7d: 0,
        active30d: 0,
        activeAllTime: 0,
      },
      trials: {
        startedWindow: 0,
        startedAllTime: 0,
        distinctSessionsToday: 0,
        distinctSessions7d: 0,
        distinctSessions30d: 0,
        distinctSessionsAllTime: 0,
      },
      consultations: {
        createdWindow: 0,
        createdAllTime: 0,
        completedWindow: 0,
        completedAllTime: 0,
        resolutionRateAllTimePct: 0,
      },
      totals: emptyMetricTotals(),
      last30d: emptyMetricTotals(),
      daily: [],
    };
  }

  const [
    actorAgg,
    vaultCreatedAgg,
    vaultOpenedAgg,
    trialAgg,
    cloudAccountsRow,
    liveSessionsRow,
    activeRemoteSessionsRow,
    trustedDevicesRow,
    allCountsRows,
    windowCountsRows,
    dailyActorRows,
    dailyCountRows,
  ] = await Promise.all([
    safeFirst(db, actorAggSql(), [USAGE_METRICS.PHARMACY_ACTIVE, today, since7d, since30d]),
    safeFirst(db, actorAggSql(), [USAGE_METRICS.VAULT_CREATED, today, since7d, since30d]),
    safeFirst(db, actorAggSql(), [USAGE_METRICS.VAULT_OPENED, today, since7d, since30d]),
    safeFirst(db, actorAggSql(), [USAGE_METRICS.TEST_MODE_STARTED, today, since7d, since30d]),
    safeFirst(db, 'SELECT COUNT(*) AS n FROM remote_vault_accounts'),
    safeFirst(
      db,
      "SELECT COUNT(DISTINCT vault_id) AS n FROM remote_vault_sessions WHERE vault_id LIKE 'pub-%' AND expires_at > ?1",
      [ts],
    ),
    safeFirst(
      db,
      "SELECT COUNT(*) AS n FROM remote_vault_sessions WHERE vault_id NOT LIKE 'pub-%' AND expires_at > ?1",
      [ts],
    ),
    safeFirst(
      db,
      'SELECT COUNT(*) AS n FROM remote_vault_trusted_devices WHERE expires_at > ?1',
      [ts],
    ),
    safeAll(
      db,
      'SELECT metric, SUM(count) AS total FROM usage_daily_counts GROUP BY metric',
    ),
    safeAll(
      db,
      'SELECT metric, SUM(count) AS total FROM usage_daily_counts WHERE day >= ?1 GROUP BY metric',
      [sinceWindow],
    ),
    safeAll(
      db,
      `SELECT day, metric, COUNT(DISTINCT actor_hash) AS active
       FROM usage_daily_actors
       WHERE metric IN (?1, ?2, ?3) AND day >= ?4
       GROUP BY day, metric
       ORDER BY day DESC`,
      [USAGE_METRICS.PHARMACY_ACTIVE, USAGE_METRICS.VAULT_CREATED, USAGE_METRICS.VAULT_OPENED, sinceDaily],
    ),
    safeAll(
      db,
      'SELECT day, metric, count FROM usage_daily_counts WHERE day >= ?1 ORDER BY day DESC, metric ASC',
      [sinceDaily],
    ),
  ]);

  const totals = emptyMetricTotals();
  for (const row of allCountsRows) {
    assignMetricRow(totals, row?.metric, row?.total);
  }

  const last30d = emptyMetricTotals();
  for (const row of windowCountsRows) {
    assignMetricRow(last30d, row?.metric, row?.total);
  }

  const dailyMap = new Map();
  const ensureDay = (day) => {
    const key = String(day ?? '');
    if (!dailyMap.has(key)) {
      dailyMap.set(key, {
        day: key,
        pharmaciesActive: 0,
        foldersCreated: 0,
        foldersActive: 0,
        aiTotal: 0,
        ...emptyMetricTotals(),
      });
    }
    return dailyMap.get(key);
  };
  for (const row of dailyActorRows) {
    if (!row?.day) continue;
    const entry = ensureDay(row.day);
    if (row.metric === USAGE_METRICS.PHARMACY_ACTIVE) entry.pharmaciesActive = nonNegInt(row.active);
    else if (row.metric === USAGE_METRICS.VAULT_CREATED) entry.foldersCreated = nonNegInt(row.active);
    else if (row.metric === USAGE_METRICS.VAULT_OPENED) entry.foldersActive = nonNegInt(row.active);
  }
  for (const row of dailyCountRows) {
    if (!row?.day) continue;
    const entry = ensureDay(row.day);
    assignMetricRow(entry, row.metric, row.count);
  }
  for (const entry of dailyMap.values()) {
    entry.aiTotal = nonNegInt(entry.aiAnalyses)
      + nonNegInt(entry.aiAssists)
      + nonNegInt(entry.aiQuestions)
      + nonNegInt(entry.aiTranslations);
  }
  const daily = [...dailyMap.values()]
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
    .slice(0, dailyHorizon);

  const distinctFoldersCreated = nonNegInt(vaultCreatedAgg?.all_time);
  const foldersCreatedAllTime = distinctFoldersCreated > 0 ? distinctFoldersCreated : totals.vaultCreated;
  const foldersCreated30d = nonNegInt(vaultCreatedAgg?.active_30d);
  const createdTotal = totals.consultationsCreated;
  const completedTotal = totals.consultationsCompleted;
  const resolutionRateAllTimePct = createdTotal > 0
    ? Math.min(100, Math.round((completedTotal / createdTotal) * 100))
    : 0;

  return {
    schemaVersion: 2,
    updatedAt: new Date(ts).toISOString(),
    windowDays,
    pharmacies: {
      activeToday: nonNegInt(actorAgg?.active_today),
      active7d: nonNegInt(actorAgg?.active_7d),
      active30d: nonNegInt(actorAgg?.active_30d),
      allTime: nonNegInt(actorAgg?.all_time),
      cloudMirrorAccounts: nonNegInt(cloudAccountsRow?.n),
      liveSessionsNow: nonNegInt(liveSessionsRow?.n),
      activeRemoteSessionsNow: nonNegInt(activeRemoteSessionsRow?.n),
      trustedRemoteDevicesNow: nonNegInt(trustedDevicesRow?.n),
    },
    folders: {
      createdToday: nonNegInt(vaultCreatedAgg?.active_today),
      created7d: nonNegInt(vaultCreatedAgg?.active_7d),
      created30d: foldersCreated30d,
      createdAllTime: foldersCreatedAllTime,
      activeToday: nonNegInt(vaultOpenedAgg?.active_today),
      active7d: nonNegInt(vaultOpenedAgg?.active_7d),
      active30d: nonNegInt(vaultOpenedAgg?.active_30d),
      activeAllTime: nonNegInt(vaultOpenedAgg?.all_time),
    },
    trials: {
      startedWindow: last30d.testModeStarted,
      startedAllTime: totals.testModeStarted,
      distinctSessionsToday: nonNegInt(trialAgg?.active_today),
      distinctSessions7d: nonNegInt(trialAgg?.active_7d),
      distinctSessions30d: nonNegInt(trialAgg?.active_30d),
      distinctSessionsAllTime: nonNegInt(trialAgg?.all_time),
    },
    consultations: {
      createdWindow: last30d.consultationsCreated,
      createdAllTime: createdTotal,
      completedWindow: last30d.consultationsCompleted,
      completedAllTime: completedTotal,
      resolutionRateAllTimePct,
    },
    totals,
    last30d,
    daily,
  };
}

export function buildPublicUsageSnapshot(summary = {}) {
  const pharmacies = summary?.pharmacies ?? {};
  const folders = summary?.folders ?? {};
  const totals = summary?.totals ?? {};
  const sms = nonNegInt(totals.directLinksSms);
  const email = nonNegInt(totals.directLinksEmail);
  const aiTotalUses = nonNegInt(totals.aiAnalyses)
    + nonNegInt(totals.aiAssists)
    + nonNegInt(totals.aiQuestions)
    + nonNegInt(totals.aiTranslations);
  return {
    schemaVersion: 2,
    updatedAt: typeof summary?.updatedAt === 'string' && summary.updatedAt ? summary.updatedAt : null,
    pharmaciesActive30d: nonNegInt(pharmacies.active30d),
    pharmaciesAllTime: nonNegInt(pharmacies.allTime),
    patientSubmissionsTotal: nonNegInt(totals.patientSubmissions),
    directLinksTotal: sms + email,
    aiAnalysesTotal: nonNegInt(totals.aiAnalyses),
    foldersCreatedTotal: nonNegInt(folders.createdAllTime),
    consultationsCreatedTotal: nonNegInt(totals.consultationsCreated),
    consultationsCompletedTotal: nonNegInt(totals.consultationsCompleted),
    followupsCompletedTotal: nonNegInt(totals.followupsCompleted),
    vaccinationsRecordedTotal: nonNegInt(totals.vaccinationsRecorded),
    aiTotalUses,
  };
}

/**
 * Build a Law 25-aware, k-anonymized public statistics payload.
 * Never exposes real-time session counts, operational auth metrics, actor hashes, or sub-threshold cohorts.
 */
export function buildConfidentialPublicStats(
  summary = {},
  { minCohort = 3, minDailyPharmacies = 3 } = {},
) {
  const pharmacies = summary?.pharmacies ?? {};
  const folders = summary?.folders ?? {};
  const t = summary?.totals ?? {};
  const w = summary?.last30d ?? {};

  const networkCohort = Math.max(
    nonNegInt(pharmacies.allTime),
    nonNegInt(folders.createdAllTime),
    nonNegInt(folders.activeAllTime),
  );
  const cohortSuppressed = networkCohort > 0 && networkCohort < minCohort;

  const rawDaily = Array.isArray(summary?.daily) ? summary.daily.slice(0, 14) : [];
  let suppressedDays = 0;
  const daily = rawDaily.map((row) => {
    const day = String(row?.day ?? '');
    if (cohortSuppressed) {
      return { day, suppressed: true };
    }
    const activeCohort = Math.max(
      nonNegInt(row?.pharmaciesActive),
      nonNegInt(row?.foldersActive),
    );
    if (activeCohort > 0 && activeCohort < minDailyPharmacies) {
      suppressedDays += 1;
      return { day, suppressed: true };
    }
    return {
      day,
      suppressed: false,
      pharmaciesActive: activeCohort,
      consultationsCreated: nonNegInt(row?.consultationsCreated),
      consultationsCompleted: nonNegInt(row?.consultationsCompleted),
      followupsCompleted: nonNegInt(row?.followupsCompleted),
      vaccinationsRecorded: nonNegInt(row?.vaccinationsRecorded),
      patientSubmissions: nonNegInt(row?.patientSubmissions),
      aiTotal: nonNegInt(row?.aiTotal),
    };
  });

  let adoption;
  let totals;
  let last30d;

  if (cohortSuppressed) {
    adoption = {
      foldersCreatedTotal: null,
      pharmaciesActive30d: null,
      pharmaciesActive30dSuppressed: true,
      pharmaciesAllTime: null,
    };
    totals = {
      consultationsCreated: null,
      consultationsCompleted: null,
      consultationCompletionRatePct: null,
      followupsCompleted: null,
      vaccinationsRecorded: null,
      patientSubmissions: null,
      directLinks: null,
      aiTotalUses: null,
      backupsExported: null,
    };
    last30d = {
      foldersCreated: null,
      consultationsCreated: null,
      consultationsCompleted: null,
      followupsCompleted: null,
      vaccinationsRecorded: null,
      patientSubmissions: null,
      directLinks: null,
      aiTotalUses: null,
    };
  } else {
    const active30dRaw = nonNegInt(pharmacies.active30d);
    const active30dSuppressed = active30dRaw > 0 && active30dRaw < minCohort;
    adoption = {
      foldersCreatedTotal: nonNegInt(folders.createdAllTime),
      pharmaciesActive30d: active30dSuppressed ? null : active30dRaw,
      pharmaciesActive30dSuppressed: active30dSuppressed,
      pharmaciesAllTime: nonNegInt(pharmacies.allTime),
    };
    const createdAll = nonNegInt(t.consultationsCreated);
    const completedAll = nonNegInt(t.consultationsCompleted);
    const completionRatePct = createdAll >= 5
      ? Math.min(100, Math.round((completedAll / createdAll) * 100))
      : null;
    const aiAll = nonNegInt(t.aiAnalyses)
      + nonNegInt(t.aiAssists)
      + nonNegInt(t.aiQuestions)
      + nonNegInt(t.aiTranslations);
    const ai30 = nonNegInt(w.aiAnalyses)
      + nonNegInt(w.aiAssists)
      + nonNegInt(w.aiQuestions)
      + nonNegInt(w.aiTranslations);
    totals = {
      consultationsCreated: createdAll,
      consultationsCompleted: completedAll,
      consultationCompletionRatePct: completionRatePct,
      followupsCompleted: nonNegInt(t.followupsCompleted),
      vaccinationsRecorded: nonNegInt(t.vaccinationsRecorded),
      patientSubmissions: nonNegInt(t.patientSubmissions),
      directLinks: nonNegInt(t.directLinksSms) + nonNegInt(t.directLinksEmail),
      aiTotalUses: aiAll,
      backupsExported: nonNegInt(t.backupsExported),
    };
    last30d = {
      foldersCreated: nonNegInt(folders.created30d),
      consultationsCreated: nonNegInt(w.consultationsCreated),
      consultationsCompleted: nonNegInt(w.consultationsCompleted),
      followupsCompleted: nonNegInt(w.followupsCompleted),
      vaccinationsRecorded: nonNegInt(w.vaccinationsRecorded),
      patientSubmissions: nonNegInt(w.patientSubmissions),
      directLinks: nonNegInt(w.directLinksSms) + nonNegInt(w.directLinksEmail),
      aiTotalUses: ai30,
    };
  }

  return {
    schemaVersion: 2,
    updatedAt: typeof summary?.updatedAt === 'string' && summary.updatedAt ? summary.updatedAt : null,
    windowDays: nonNegInt(summary?.windowDays || 30) || 30,
    adoption,
    totals,
    last30d,
    daily,
    impact: computeClinicalImpact(summary, { cohortSuppressed }),
    privacy: {
      zeroPhi: true,
      doubleHashedActors: true,
      minCohort,
      minDailyPharmacies,
      cohortSuppressed,
      suppressedDays,
    },
  };
}
