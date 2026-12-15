// Client-side zero-PHI telemetry beacon for anonymous aggregate usage counters.
// Sends only allowlisted event names, positive deltas, and client-hashed opaque IDs (24-char SHA-256 hex).
// Automatically disabled when offlineOnly is true, non-HTTP(S), or opted out by the user.

const OPT_OUT_KEY = 'ps_usage_telemetry_opt_out_v1';
const TRIAL_ID_KEY = 'ps_usage_trial_session_v1';
const OPENED_DAY_KEY = 'ps_usage_opened_day_v1';
const TRIAL_SENT_KEY = 'ps_usage_trial_sent_v1';
const CREATED_SENT_PREFIX = 'ps_usage_created_sent_v1:';
const FLUSH_DELAY_MS = 8000;
const MAX_BATCH = 10;

const CLIENT_METRICS = new Set([
  'vault_created',
  'vault_opened',
  'test_mode_started',
  'consultation_created',
  'consultation_completed',
  'followup_created',
  'followup_completed',
  'vaccination_recorded',
  'backup_exported',
]);

const IMMEDIATE_METRICS = new Set(['vault_created', 'test_mode_started']);
const hashCache = new Map();
const pendingQueue = [];
let flushTimer = null;
let listenersBound = false;

function safeStorage(kind) {
  try {
    return globalThis[kind] ?? null;
  } catch {
    return null;
  }
}

export function isUsageTelemetryOptOut() {
  try {
    return safeStorage('localStorage')?.getItem(OPT_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

export function setUsageTelemetryOptOut(disabled) {
  try {
    const ls = safeStorage('localStorage');
    if (!ls) return;
    if (disabled) ls.setItem(OPT_OUT_KEY, '1');
    else ls.removeItem(OPT_OUT_KEY);
  } catch {
    // storage blocked
  }
}

export function isUsageTelemetryEnabled(meta = null) {
  try {
    const proto = String(globalThis.location?.protocol ?? '');
    if (proto !== 'http:' && proto !== 'https:') return false;
  } catch {
    return false;
  }
  if (meta?.kiosk?.offlineOnly === true) return false;
  if (isUsageTelemetryOptOut()) return false;
  return true;
}

export async function hashWorkspaceId(vaultId) {
  const clean = String(vaultId ?? '').trim();
  if (!clean) return '';
  if (hashCache.has(clean)) return hashCache.get(clean);
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') return '';
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ps-usage-v1|${clean}`)),
  );
  let out = '';
  for (let i = 0; i < 12; i += 1) out += digest[i].toString(16).padStart(2, '0');
  if (hashCache.size >= 128) hashCache.clear();
  hashCache.set(clean, out);
  return out;
}

export function getEphemeralTrialHash() {
  try {
    const ss = safeStorage('sessionStorage');
    const existing = ss?.getItem(TRIAL_ID_KEY) ?? '';
    if (/^[a-f0-9]{24}$/.test(existing)) return existing;
    const bytes = new Uint8Array(12);
    globalThis.crypto.getRandomValues(bytes);
    const created = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    ss?.setItem(TRIAL_ID_KEY, created);
    return created;
  } catch {
    return '';
  }
}

function sendBeaconBatch(events) {
  if (!events.length) return;
  const payload = JSON.stringify({ events });
  try {
    if (typeof globalThis.navigator?.sendBeacon === 'function' && typeof Blob === 'function') {
      const ok = globalThis.navigator.sendBeacon(
        '/api/usage/beacon',
        new Blob([payload], { type: 'application/json' }),
      );
      if (ok) return;
    }
    if (typeof globalThis.fetch === 'function') {
      void globalThis.fetch('/api/usage/beacon', {
        method: 'POST',
        credentials: 'omit',
        keepalive: true,
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: payload,
      }).catch(() => null);
    }
  } catch {
    // telemetry is strictly best-effort and fail-open
  }
}

export function flushUsageQueue() {
  if (flushTimer) {
    globalThis.clearTimeout?.(flushTimer);
    flushTimer = null;
  }
  if (!pendingQueue.length) return;
  while (pendingQueue.length > 0) {
    const batch = pendingQueue.splice(0, MAX_BATCH);
    sendBeaconBatch(batch);
  }
}

function ensureLifecycleFlush() {
  if (listenersBound) return;
  listenersBound = true;
  try {
    globalThis.document?.addEventListener?.('visibilitychange', () => {
      if (globalThis.document.visibilityState === 'hidden') flushUsageQueue();
    });
    globalThis.addEventListener?.('pagehide', () => flushUsageQueue());
  } catch {
    // non-browser context
  }
}

function enqueueCoalesced(entry) {
  const existing = pendingQueue.find(
    (item) => item.metric === entry.metric && (item.workspaceHash ?? '') === (entry.workspaceHash ?? ''),
  );
  if (existing && !IMMEDIATE_METRICS.has(entry.metric) && entry.metric !== 'vault_opened') {
    existing.delta = Math.min(25, (existing.delta || 1) + (entry.delta || 1));
    return;
  }
  pendingQueue.push(entry);
}

export async function queueUsageEvent(metric, {
  vaultId = '',
  delta = 1,
  isTestMode = false,
  meta = null,
} = {}) {
  try {
    if (!CLIENT_METRICS.has(metric)) return false;
    if (!isUsageTelemetryEnabled(meta)) return false;

    if (isTestMode) {
      if (metric !== 'test_mode_started') return false;
      const ss = safeStorage('sessionStorage');
      if (ss?.getItem(TRIAL_SENT_KEY) === '1') return false;
      const trialHash = getEphemeralTrialHash();
      if (!trialHash) return false;
      ss?.setItem(TRIAL_SENT_KEY, '1');
      ensureLifecycleFlush();
      enqueueCoalesced({ metric: 'test_mode_started', delta: 1, workspaceHash: trialHash });
      flushUsageQueue();
      return true;
    }

    if (metric === 'test_mode_started') return false;

    let workspaceHash = '';
    if (metric === 'vault_created' || metric === 'vault_opened') {
      workspaceHash = await hashWorkspaceId(vaultId);
      if (!workspaceHash) return false;
      const ss = safeStorage('sessionStorage');
      if (metric === 'vault_created') {
        if (ss?.getItem(CREATED_SENT_PREFIX + workspaceHash) === '1') return false;
        ss?.setItem(CREATED_SENT_PREFIX + workspaceHash, '1');
      } else {
        const utcDay = new Date().toISOString().slice(0, 10);
        const token = `${workspaceHash}|${utcDay}`;
        if (ss?.getItem(OPENED_DAY_KEY) === token) return false;
        ss?.setItem(OPENED_DAY_KEY, token);
      }
    }

    ensureLifecycleFlush();
    const safeDelta = (metric === 'vault_created' || metric === 'vault_opened')
      ? 1
      : Math.min(25, Math.max(1, Math.trunc(Number(delta) || 1)));
    enqueueCoalesced({
      metric,
      delta: safeDelta,
      ...(workspaceHash ? { workspaceHash } : {}),
    });

    if (IMMEDIATE_METRICS.has(metric)) {
      flushUsageQueue();
    } else if (!flushTimer) {
      flushTimer = globalThis.setTimeout?.(() => flushUsageQueue(), FLUSH_DELAY_MS) ?? null;
    }
    return true;
  } catch {
    return false;
  }
}
