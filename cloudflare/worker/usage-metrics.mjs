// Zero-PHI server-side usage aggregates piggybacking on existing Pages Functions via waitUntil().
// Zero static `node:*` imports so Cloudflare Workers/Pages bundles cleanly without nodejs_compat.

import { sha256Hex } from './pages-guard.mjs';

export const USAGE_METRICS = Object.freeze({
  PHARMACY_ACTIVE: 'pharmacy_active',
  PATIENT_SUBMISSIONS: 'patient_submissions',
  DIRECT_LINKS_SMS: 'direct_links_sms',
  DIRECT_LINKS_EMAIL: 'direct_links_email',
  SHORT_LINKS_OPENED: 'short_links_opened',
  AI_ANALYSES: 'ai_analyses',
});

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
    default: break;
  }
}

export async function queryUsageSummary(db, { now = Date.now(), days = 30 } = {}) {
  const ts = Number.isFinite(Number(now)) ? Math.trunc(Number(now)) : Date.now();
  const windowDays = Math.min(365, Math.max(1, Math.trunc(Number(days) || 30)));
  const today = utcDayKey(ts);
  const since7d = shiftUtcDay(today, -6);
  const since14d = shiftUtcDay(today, -13);
  const since30d = shiftUtcDay(today, -29);
  const sinceWindow = shiftUtcDay(today, -(windowDays - 1));

  if (!db || typeof db.prepare !== 'function') {
    return {
      schemaVersion: 1,
      updatedAt: new Date(ts).toISOString(),
      windowDays,
      pharmacies: {
        activeToday: 0,
        active7d: 0,
        active30d: 0,
        allTime: 0,
        cloudMirrorAccounts: 0,
        liveSessionsNow: 0,
      },
      totals: emptyMetricTotals(),
      last30d: emptyMetricTotals(),
      daily: [],
    };
  }

  const [
    actorAgg,
    cloudAccountsRow,
    liveSessionsRow,
    allCountsRows,
    windowCountsRows,
    dailyActorRows,
    dailyCountRows,
  ] = await Promise.all([
    safeFirst(
      db,
      `SELECT
         COUNT(DISTINCT CASE WHEN day = ?2 THEN actor_hash END) AS active_today,
         COUNT(DISTINCT CASE WHEN day >= ?3 THEN actor_hash END) AS active_7d,
         COUNT(DISTINCT CASE WHEN day >= ?4 THEN actor_hash END) AS active_30d,
         COUNT(DISTINCT actor_hash) AS all_time
       FROM usage_daily_actors
       WHERE metric = ?1`,
      [USAGE_METRICS.PHARMACY_ACTIVE, today, since7d, since30d],
    ),
    safeFirst(db, 'SELECT COUNT(*) AS n FROM remote_vault_accounts'),
    safeFirst(
      db,
      "SELECT COUNT(DISTINCT vault_id) AS n FROM remote_vault_sessions WHERE vault_id LIKE 'pub-%' AND expires_at > ?1",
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
      'SELECT day, COUNT(DISTINCT actor_hash) AS active FROM usage_daily_actors WHERE metric = ?1 AND day >= ?2 GROUP BY day ORDER BY day DESC',
      [USAGE_METRICS.PHARMACY_ACTIVE, since14d],
    ),
    safeAll(
      db,
      'SELECT day, metric, count FROM usage_daily_counts WHERE day >= ?1 ORDER BY day DESC, metric ASC',
      [since14d],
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
        ...emptyMetricTotals(),
      });
    }
    return dailyMap.get(key);
  };
  for (const row of dailyActorRows) {
    if (!row?.day) continue;
    ensureDay(row.day).pharmaciesActive = nonNegInt(row.active);
  }
  for (const row of dailyCountRows) {
    if (!row?.day) continue;
    assignMetricRow(ensureDay(row.day), row.metric, row.count);
  }
  const daily = [...dailyMap.values()]
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
    .slice(0, 14);

  return {
    schemaVersion: 1,
    updatedAt: new Date(ts).toISOString(),
    windowDays,
    pharmacies: {
      activeToday: nonNegInt(actorAgg?.active_today),
      active7d: nonNegInt(actorAgg?.active_7d),
      active30d: nonNegInt(actorAgg?.active_30d),
      allTime: nonNegInt(actorAgg?.all_time),
      cloudMirrorAccounts: nonNegInt(cloudAccountsRow?.n),
      liveSessionsNow: nonNegInt(liveSessionsRow?.n),
    },
    totals,
    last30d,
    daily,
  };
}

export function buildPublicUsageSnapshot(summary = {}) {
  const pharmacies = summary?.pharmacies ?? {};
  const totals = summary?.totals ?? {};
  const sms = nonNegInt(totals.directLinksSms);
  const email = nonNegInt(totals.directLinksEmail);
  return {
    schemaVersion: 1,
    updatedAt: typeof summary?.updatedAt === 'string' && summary.updatedAt ? summary.updatedAt : null,
    pharmaciesActive30d: nonNegInt(pharmacies.active30d),
    pharmaciesAllTime: nonNegInt(pharmacies.allTime),
    patientSubmissionsTotal: nonNegInt(totals.patientSubmissions),
    directLinksTotal: sms + email,
    aiAnalysesTotal: nonNegInt(totals.aiAnalyses),
  };
}
