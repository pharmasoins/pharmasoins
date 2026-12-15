// Zero-PHI privacy-preserving analytics beacon for Pharmasoins workspace milestones.
// Strictly allowlisted aggregate counters & double-hashed opaque actor IDs only.
// Never reads/sets cookies, never accepts free-text, names, RAMQ, phones, emails, or IPs.
import {
  apiJson,
  checkSameOriginPost,
  clientIpFromRequest,
  readBoundedJsonWithSize,
  takeDurableRateLimit,
} from '../../../cloudflare/worker/pages-guard.mjs';
import {
  CLIENT_BEACON_METRICS,
  USAGE_METRICS,
  bindWaitUntil,
  recordUsageActor,
  recordUsageCount,
} from '../../../cloudflare/worker/usage-metrics.mjs';

const MAX_BODY_BYTES = 2048;
const MAX_EVENTS_PER_BATCH = 10;
const MAX_DELTA = 25;
const WORKSPACE_HASH_RE = /^[a-f0-9]{24}$/;
const ALLOWED_EVENT_KEYS = new Set(['metric', 'delta', 'workspaceHash']);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateBeaconBody(body) {
  if (!isPlainObject(body)) return { error: 'body-invalid' };
  const topKeys = Object.keys(body);
  if (topKeys.length !== 1 || topKeys[0] !== 'events') return { error: 'body-invalid' };
  if (!Array.isArray(body.events) || body.events.length === 0 || body.events.length > MAX_EVENTS_PER_BATCH) {
    return { error: 'events-invalid' };
  }
  const clean = [];
  for (const item of body.events) {
    if (!isPlainObject(item)) return { error: 'event-invalid' };
    for (const k of Object.keys(item)) {
      if (!ALLOWED_EVENT_KEYS.has(k)) return { error: 'event-field-forbidden' };
    }
    const metric = typeof item.metric === 'string' ? item.metric.trim() : '';
    if (!CLIENT_BEACON_METRICS.has(metric)) return { error: 'metric-invalid' };

    let workspaceHash = null;
    if (item.workspaceHash !== undefined && item.workspaceHash !== null && item.workspaceHash !== '') {
      const h = typeof item.workspaceHash === 'string' ? item.workspaceHash.trim() : '';
      if (!WORKSPACE_HASH_RE.test(h)) return { error: 'workspace-hash-invalid' };
      workspaceHash = h;
    }

    let delta = 1;
    if (item.delta !== undefined) {
      const n = Number(item.delta);
      if (!Number.isSafeInteger(n) || n < 1 || n > MAX_DELTA) return { error: 'delta-invalid' };
      delta = n;
    }
    if (
      metric === USAGE_METRICS.VAULT_CREATED
      || metric === USAGE_METRICS.VAULT_OPENED
      || metric === USAGE_METRICS.TEST_MODE_STARTED
    ) {
      delta = 1;
    }
    clean.push({ metric, delta, workspaceHash });
  }
  return { events: clean };
}

export const onRequest = async (context) => {
  const { request, env = {} } = context ?? {};
  const waitUntil = bindWaitUntil(context);
  if (request.method !== 'POST') {
    return apiJson(405, { ok: false, code: 'method-not-allowed' }, { allow: 'POST' });
  }
  const originCheck = checkSameOriginPost(request);
  if (!originCheck.ok) {
    return apiJson(403, { ok: false, code: originCheck.code });
  }
  const ip = clientIpFromRequest(request);
  const rl = await takeDurableRateLimit(env, 'usage-beacon', ip, { limit: 30, windowMs: 15 * 60_000 });
  if (!rl.allowed) {
    return apiJson(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(rl.retryAfterSec) });
  }
  let body;
  try {
    ({ data: body } = await readBoundedJsonWithSize(request, MAX_BODY_BYTES));
  } catch (err) {
    return apiJson(err?.message === 'body-too-large' ? 413 : 400, { ok: false, code: err?.message || 'body-invalid' });
  }
  const validated = validateBeaconBody(body);
  if (validated.error) {
    return apiJson(400, { ok: false, code: validated.error });
  }

  const now = Date.now();
  let accepted = 0;
  for (const ev of validated.events) {
    if (ev.metric === USAGE_METRICS.VAULT_OPENED) {
      if (!ev.workspaceHash) continue;
      await recordUsageActor(env, USAGE_METRICS.VAULT_OPENED, ev.workspaceHash, { now, waitUntil });
      accepted += 1;
      continue;
    }
    if (ev.metric === USAGE_METRICS.VAULT_CREATED || ev.metric === USAGE_METRICS.TEST_MODE_STARTED) {
      await recordUsageCount(env, ev.metric, { delta: 1, now, waitUntil });
      if (ev.workspaceHash) {
        await recordUsageActor(env, ev.metric, ev.workspaceHash, { now, waitUntil });
      }
      accepted += 1;
      continue;
    }
    await recordUsageCount(env, ev.metric, { delta: ev.delta, now, waitUntil });
    accepted += 1;
  }

  return apiJson(202, { ok: true, accepted });
};
