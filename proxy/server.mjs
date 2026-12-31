// Zero-bloat Node.js 22+ sovereign clinical AI proxy for Oracle VPS (ca-montreal-1).
// Listens strictly on 127.0.0.1:8787 behind Caddy TLS 1.3 (api.pharmasoins.ca, DNS-Only).
// Zero disk payload persistence: logs metadata ONLY (ts, route, task, model, provider, status,
// latencyMs, token counts, estimatedCostCad). Never logs bodies, prompts, clinical notes, raw IPs,
// API keys, or upstream error payloads.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  analyzeConsultation,
  assistConsultation,
  generateAdaptiveQuestions,
  getPublicAiStatus,
  scrubTextForAi,
  testAiConnection,
  translateClinicalSummary,
} from '../clinical/shared/ai-clinical.mjs';
import { chatClinicalAssistant } from '../clinical/shared/ai-chat.mjs';
import {
  assertValidCqlConfig,
  CQL_PROXY_REGION,
  CQL_REQUIRED_HOST,
  readCqlEnv,
} from '../clinical/shared/cql-provider.mjs';
import { scanPublicModePii } from '../clinical/shared/pii-guard.mjs';

export const PROXY_HOST = '127.0.0.1';
export const PROXY_PORT = 8787;
export const MAX_BODY_BYTES = 262_144; // 256 KB hard cap
export const DEFAULT_RATE_PER_MIN = 20;
export const DEFAULT_RATE_PER_HOUR = 120;
export const DEFAULT_SPEND_COUNTERS_PATH = '/var/lib/pharmasoins/spend-counters.json';

const REASONING_MODES = new Set(['auto', 'low', 'high']);
const HARD_PROXY_PII_KINDS = new Set(['ramq', 'sin', 'email', 'phone', 'postal']);
const TRANSLATE_ALLOWED_FIELDS = [
  'sourceLocale', 'targetLocale', 'motif', 'allergies', 'intolerances', 'smoking', 'alcohol',
  'otherPharmacy', 'medsChanged', 'otcNatural', 'onset', 'course', 'location', 'tried',
  'associated', 'dynamicQa', 'clinicalTexts', 'pharmacistClarification',
  'includeSubjectiveSummary',
];
const TRANSLATE_PII_FIELDS = new Set([
  'name', 'firstname', 'lastname', 'fullname', 'ramq', 'phone', 'email', 'address',
  'postalcode', 'dob', 'dateofbirth', 'birthdate', 'photoattachment',
  'nom', 'prenom', 'nomcomplet', 'telephone', 'tel', 'courriel', 'adresse',
  'codepostal', 'datenaissance', 'ddn', 'nas', 'sin', 'nam', 'identite', 'identity',
]);
const SAFE_QA_ID_RE = /^[a-z0-9_.-]{1,64}$/i;
const RAMQ_ID_RE = /^[A-Z]{4}[\s-]?\d{4}[\s-]?\d{4}$/i;

function plainObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function normalizeIp(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const zoneIdx = s.indexOf('%');
  const clean = zoneIdx > 0 ? s.slice(0, zoneIdx) : s;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(clean);
  if (mapped) return mapped[1];
  if (!clean) return 'unknown';
  if (!clean.includes(':') || !/^[0-9a-f:]+$/i.test(clean)) return clean;
  const halves = clean.split('::');
  if (halves.length > 2) return clean;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return clean;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return clean;
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`;
}

function isDirectLoopbackSocket(req) {
  const raw = String(req.socket?.remoteAddress ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(raw);
  const ip = mapped ? mapped[1] : raw;
  return (ip === '127.0.0.1' || ip === '::1')
    && !req.headers['x-real-ip']
    && !req.headers['x-forwarded-for'];
}

function parseAllowedOrigins(env) {
  const raw = typeof env?.ALLOWED_ORIGINS === 'string' && env.ALLOWED_ORIGINS.trim()
    ? env.ALLOWED_ORIGINS
    : 'https://pharmasoins.ca,https://www.pharmasoins.ca';
  return new Set(raw.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean));
}

function isOriginAllowed(origin, allowedSet, isDev) {
  if (!origin) return true; // Non-browser health/CLI probes; browser CORS still enforces ACAO.
  const clean = String(origin).trim().replace(/\/+$/, '');
  if (allowedSet.has(clean)) return true;
  if (isDev) {
    try {
      const u = new URL(clean);
      if ((u.protocol === 'http:' || u.protocol === 'https:')
        && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1' || u.hostname === '[::1]')) {
        return true;
      }
    } catch { /* reject */ }
  }
  return false;
}

function hasLegacyByok(req, body) {
  if (String(req.headers['x-ps-ai-key'] ?? '').trim() || String(req.headers['x-ps-ai-provider'] ?? '').trim()) {
    return true;
  }
  if (plainObj(body)) {
    if (typeof body.apiKey === 'string' && body.apiKey.trim()) return true;
    if (typeof body.provider === 'string' && body.provider.trim()) return true;
  }
  return false;
}

function reasoningModeFromHeaders(headers) {
  const raw = String(headers['x-ps-ai-reasoning'] ?? '').trim().toLowerCase();
  return REASONING_MODES.has(raw) ? raw : 'auto';
}

function sanitizeTranslateValue(value, depth = 0, parentKey = '') {
  if (depth > 5) return undefined;
  if (typeof value === 'string') {
    const keyLower = String(parentKey || '').toLowerCase();
    if (keyLower === 'id') {
      const trimmed = value.trim();
      const scrubbed = scrubTextForAi(trimmed, 64, []);
      return SAFE_QA_ID_RE.test(trimmed) && !RAMQ_ID_RE.test(trimmed) && scrubbed === trimmed ? trimmed : 'item';
    }
    if (keyLower === 'sourcelocale' || keyLower === 'targetlocale' || keyLower === 'group') {
      return value.trim().slice(0, 32);
    }
    return scrubTextForAi(value, 1000, []);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeTranslateValue(item, depth + 1, parentKey)).filter((v) => v !== undefined);
  }
  if (!plainObj(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (TRANSLATE_PII_FIELDS.has(k.toLowerCase())) continue;
    const next = sanitizeTranslateValue(v, depth + 1, k);
    if (next !== undefined) out[k] = next;
  }
  return out;
}

function buildTranslatePayload(body) {
  if (!plainObj(body)) return { error: 'body-invalid' };
  let targetLocale = 'fr';
  if (body.targetLocale !== undefined && body.targetLocale !== null && body.targetLocale !== '') {
    const norm = typeof body.targetLocale === 'string' ? body.targetLocale.trim().toLowerCase() : '';
    if (norm !== 'fr' && norm !== 'en') return { error: 'locale-invalid' };
    targetLocale = norm;
  }
  const payload = { targetLocale };
  if (typeof body.sourceLocale === 'string' && body.sourceLocale.trim()) {
    payload.sourceLocale = body.sourceLocale.trim().slice(0, 24);
  }
  for (const field of TRANSLATE_ALLOWED_FIELDS) {
    if (field === 'targetLocale' || body[field] === undefined) continue;
    const cleaned = sanitizeTranslateValue(body[field], 0, field);
    if (cleaned !== undefined) payload[field] = cleaned;
  }
  if (typeof body.includeSubjectiveSummary === 'boolean') {
    payload.includeSubjectiveSummary = body.includeSubjectiveSummary;
  }
  return { payload };
}

/**
 * In-memory sliding-window rate limiter keyed strictly by SHA-256(ephemeralSalt + normalizedIp).
 * Raw IPs are never stored in memory maps or written to disk.
 */
export class HashedIpRateLimiter {
  constructor({ perMin = DEFAULT_RATE_PER_MIN, perHour = DEFAULT_RATE_PER_HOUR, maxKeys = 5000 } = {}) {
    this.salt = crypto.randomBytes(32).toString('hex');
    this.perMin = Math.max(1, Number(perMin) || DEFAULT_RATE_PER_MIN);
    this.perHour = Math.max(this.perMin, Number(perHour) || DEFAULT_RATE_PER_HOUR);
    this.maxKeys = maxKeys;
    this.buckets = new Map();
  }

  hashIp(rawIp) {
    return crypto.createHash('sha256').update(`${this.salt}:${normalizeIp(rawIp)}`).digest('hex');
  }

  consume(rawIp, now = Date.now()) {
    const key = this.hashIp(rawIp);
    const hourCutoff = now - 3_600_000;
    const minCutoff = now - 60_000;
    if (this.buckets.size >= this.maxKeys) {
      for (const [k, list] of this.buckets) {
        const fresh = list.filter((ts) => ts > hourCutoff);
        if (!fresh.length) this.buckets.delete(k);
        else this.buckets.set(k, fresh);
      }
      while (this.buckets.size >= this.maxKeys) {
        const oldest = this.buckets.keys().next().value;
        if (oldest === undefined) break;
        this.buckets.delete(oldest);
      }
    }
    const existing = (this.buckets.get(key) ?? []).filter((ts) => ts > hourCutoff);
    const lastMin = existing.filter((ts) => ts > minCutoff);
    if (lastMin.length >= this.perMin) {
      const retryAfterSec = Math.max(1, Math.ceil(((lastMin[0] ?? now) + 60_000 - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    if (existing.length >= this.perHour) {
      const retryAfterSec = Math.max(1, Math.ceil(((existing[0] ?? now) + 3_600_000 - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    existing.push(now);
    this.buckets.set(key, existing);
    return { allowed: true, retryAfterSec: 0 };
  }
}

/**
 * Rolling daily/monthly aggregate token & CAD spend tracker (zero clinical/patient data).
 * Triggers a 503 circuit breaker once daily or monthly cap is reached.
 */
export class SpendBudgetTracker {
  constructor({
    countersPath = DEFAULT_SPEND_COUNTERS_PATH,
    dailyBudgetCad = 5.0,
    monthlyBudgetCad = 65.0,
    persist = true,
  } = {}) {
    this.countersPath = countersPath;
    this.dailyBudgetCad = Number(dailyBudgetCad) > 0 ? Number(dailyBudgetCad) : 5.0;
    this.monthlyBudgetCad = Number(monthlyBudgetCad) > 0 ? Number(monthlyBudgetCad) : 65.0;
    this.persist = persist;
    this.pendingCad = 0;
    this.state = this._load();
  }

  _todayKeys(now = new Date()) {
    const day = now.toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    return { day, month };
  }

  _empty(now = new Date()) {
    const { day, month } = this._todayKeys(now);
    return {
      day,
      dayCad: 0,
      dayRequests: 0,
      dayPromptTokens: 0,
      dayCachedTokens: 0,
      dayCompletionTokens: 0,
      month,
      monthCad: 0,
      monthRequests: 0,
      monthPromptTokens: 0,
      monthCachedTokens: 0,
      monthCompletionTokens: 0,
    };
  }

  _load() {
    if (!this.persist) return this._empty();
    try {
      if (!fs.existsSync(this.countersPath)) return this._empty();
      const raw = JSON.parse(fs.readFileSync(this.countersPath, 'utf8'));
      const base = this._empty();
      if (raw?.day === base.day) {
        base.dayCad = Number(raw.dayCad) || 0;
        base.dayRequests = Number(raw.dayRequests) || 0;
        base.dayPromptTokens = Number(raw.dayPromptTokens) || 0;
        base.dayCachedTokens = Number(raw.dayCachedTokens) || 0;
        base.dayCompletionTokens = Number(raw.dayCompletionTokens) || 0;
      }
      if (raw?.month === base.month) {
        base.monthCad = Number(raw.monthCad) || 0;
        base.monthRequests = Number(raw.monthRequests) || 0;
        base.monthPromptTokens = Number(raw.monthPromptTokens) || 0;
        base.monthCachedTokens = Number(raw.monthCachedTokens) || 0;
        base.monthCompletionTokens = Number(raw.monthCompletionTokens) || 0;
      }
      return base;
    } catch {
      return this._empty();
    }
  }

  _rollover(now = new Date()) {
    const { day, month } = this._todayKeys(now);
    if (this.state.day !== day) {
      this.state.day = day;
      this.state.dayCad = 0;
      this.state.dayRequests = 0;
      this.state.dayPromptTokens = 0;
      this.state.dayCachedTokens = 0;
      this.state.dayCompletionTokens = 0;
    }
    if (this.state.month !== month) {
      this.state.month = month;
      this.state.monthCad = 0;
      this.state.monthRequests = 0;
      this.state.monthPromptTokens = 0;
      this.state.monthCachedTokens = 0;
      this.state.monthCompletionTokens = 0;
    }
  }

  _save() {
    if (!this.persist) return;
    try {
      const dir = path.dirname(this.countersPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
      const tmp = `${this.countersPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, this.countersPath);
    } catch {
      // Never fail clinical response solely due to aggregate counter persistence error.
    }
  }

  checkBudget(now = new Date()) {
    this._rollover(now);
    if (this.state.dayCad + this.pendingCad >= this.dailyBudgetCad) {
      return { allowed: false, scope: 'daily' };
    }
    if (this.state.monthCad + this.pendingCad >= this.monthlyBudgetCad) {
      return { allowed: false, scope: 'monthly' };
    }
    return { allowed: true, scope: null };
  }

  reserve(estimatedCad = 0.02, now = new Date()) {
    const check = this.checkBudget(now);
    if (!check.allowed) return { allowed: false, scope: check.scope, reservedCad: 0 };
    const amount = Math.max(0, Number(estimatedCad) || 0);
    this.pendingCad = Number((this.pendingCad + amount).toFixed(8));
    return { allowed: true, scope: null, reservedCad: amount };
  }

  release(reservedCad = 0) {
    const amount = Math.max(0, Number(reservedCad) || 0);
    this.pendingCad = Math.max(0, Number((this.pendingCad - amount).toFixed(8)));
  }

  record(tokenUsage, now = new Date()) {
    if (!tokenUsage || typeof tokenUsage !== 'object') return;
    this._rollover(now);
    const cad = Math.max(0, Number(tokenUsage.estimatedCostCad) || 0);
    const prompt = Math.max(0, Number(tokenUsage.promptTokens) || 0);
    const cached = Math.max(0, Number(tokenUsage.cachedTokens) || 0);
    const completion = Math.max(0, Number(tokenUsage.completionTokens) || 0);
    this.state.dayCad = Number((this.state.dayCad + cad).toFixed(8));
    this.state.dayRequests += 1;
    this.state.dayPromptTokens += prompt;
    this.state.dayCachedTokens += cached;
    this.state.dayCompletionTokens += completion;
    this.state.monthCad = Number((this.state.monthCad + cad).toFixed(8));
    this.state.monthRequests += 1;
    this.state.monthPromptTokens += prompt;
    this.state.monthCachedTokens += cached;
    this.state.monthCompletionTokens += completion;
    this._save();
  }
}

function readBoundedJson(req, limitBytes = MAX_BODY_BYTES, { optional = false } = {}) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers['content-length'] ?? 0);
    if (Number.isFinite(contentLength) && contentLength > limitBytes) {
      req.resume();
      reject(Object.assign(new Error('body-too-large'), { status: 413 }));
      return;
    }
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.byteLength;
      if (total > limitBytes) {
        settled = true;
        req.pause();
        reject(Object.assign(new Error('body-too-large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(Object.assign(new Error('body-invalid'), { status: 400 }));
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (total === 0) {
        if (optional) resolve({});
        else reject(Object.assign(new Error('body-invalid'), { status: 400 }));
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('body-invalid'), { status: 400 }));
      }
    });
  });
}

function securityHeadersFor(origin, allowedSet, isDev) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'strict-transport-security': 'max-age=31536000',
    vary: 'Origin',
  };
  if (origin && isOriginAllowed(origin, allowedSet, isDev)) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-methods'] = 'GET, POST, OPTIONS';
    headers['access-control-allow-headers'] = 'Content-Type, X-PS-AI-Reasoning, X-PS-Images-Cropped';
    headers['access-control-max-age'] = '600';
  }
  return headers;
}

function sendJson(res, status, payload, headers = {}) {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, { ...headers, 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

/**
 * Metadata-only log emitter: strictly forbids request/response bodies, prompts, raw IPs, or secrets.
 */
function defaultLogMeta(entry) {
  const safe = {
    ts: entry.ts || new Date().toISOString(),
    route: entry.route,
    task: entry.task || null,
    model: entry.model || null,
    provider: entry.provider || null,
    status: entry.status,
    latencyMs: entry.latencyMs,
    promptTokens: entry.promptTokens ?? 0,
    cachedTokens: entry.cachedTokens ?? 0,
    completionTokens: entry.completionTokens ?? 0,
    estimatedCostCad: entry.estimatedCostCad ?? 0,
  };
  process.stdout.write(`${JSON.stringify(safe)}\n`);
}

function extractUsageFromResult(result) {
  const u = result?.tokenUsage ?? result?.aiMeta?.tokenUsage ?? null;
  if (!u || typeof u !== 'object') return null;
  return {
    promptTokens: Math.max(0, Number(u.promptTokens) || 0),
    cachedTokens: Math.max(0, Number(u.cachedTokens) || 0),
    completionTokens: Math.max(0, Number(u.completionTokens) || 0),
    estimatedCostCad: Math.max(0, Number(u.estimatedCostCad) || 0),
  };
}

/**
 * Create the local Pharmasoins AI proxy HTTP server.
 */
export function createProxyServer(env = process.env, {
  fetchImpl = fetch,
  logFn = defaultLogMeta,
  rateLimiter = null,
  budgetTracker = null,
  skipStartupValidation = false,
} = {}) {
  if (!skipStartupValidation) {
    assertValidCqlConfig(env, { requireApiKey: true });
  }
  const cfg = readCqlEnv(env);
  const allowedOrigins = parseAllowedOrigins(env);
  const isDev = String(env?.NODE_ENV ?? '').trim().toLowerCase() === 'development';
  const limiter = rateLimiter || new HashedIpRateLimiter({
    perMin: env?.PROXY_RATE_LIMIT_PER_MIN ?? DEFAULT_RATE_PER_MIN,
    perHour: env?.PROXY_RATE_LIMIT_PER_HOUR ?? DEFAULT_RATE_PER_HOUR,
  });
  const budget = budgetTracker || new SpendBudgetTracker({
    countersPath: env?.SPEND_COUNTERS_PATH || DEFAULT_SPEND_COUNTERS_PATH,
    dailyBudgetCad: cfg.dailyBudgetCad,
    monthlyBudgetCad: cfg.monthlyBudgetCad,
    persist: true,
  });

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = String(req.method || 'GET').toUpperCase();
    const origin = String(req.headers.origin ?? '').trim();
    const baseHeaders = securityHeadersFor(origin, allowedOrigins, isDev);
    const xRealIp = String(req.headers['x-real-ip'] ?? '').split(',')[0].trim();
    const xffIp = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    const clientIp = xRealIp || xffIp || String(req.socket?.remoteAddress ?? '').trim();
    const directLoopback = isDirectLoopbackSocket(req);

    let loggedTask = null;
    let loggedModel = null;
    let loggedProvider = null;
    let loggedUsage = null;
    const finish = (status, payload, extraHeaders = {}) => {
      sendJson(res, status, payload, { ...baseHeaders, ...extraHeaders });
      logFn({
        ts: new Date().toISOString(),
        route: pathname,
        task: loggedTask,
        model: loggedModel,
        provider: loggedProvider,
        status,
        latencyMs: Math.max(1, Date.now() - startedAt),
        promptTokens: loggedUsage?.promptTokens ?? 0,
        cachedTokens: loggedUsage?.cachedTokens ?? 0,
        completionTokens: loggedUsage?.completionTokens ?? 0,
        estimatedCostCad: loggedUsage?.estimatedCostCad ?? 0,
      });
    };

    if (origin && !isOriginAllowed(origin, allowedOrigins, isDev)) {
      finish(403, { ok: false, code: 'origin-refused' });
      return;
    }

    if (method === 'OPTIONS') {
      res.writeHead(204, baseHeaders);
      res.end();
      return;
    }

    if (pathname === '/health') {
      if (method !== 'GET') {
        finish(405, { ok: false, code: 'method-not-allowed' });
        return;
      }
      finish(200, {
        ok: true,
        region: CQL_PROXY_REGION,
        provider: 'cql',
        upstream: CQL_REQUIRED_HOST,
        complexModel: cfg.complexModel,
        lightModel: cfg.lightModel,
        deepModel: cfg.deepModel,
      });
      return;
    }

    if (pathname === '/api/ai/status') {
      if (method !== 'GET') {
        finish(405, { ok: false, code: 'method-not-allowed' });
        return;
      }
      finish(200, getPublicAiStatus(env));
      return;
    }

    const isAiPost = pathname === '/api/ai/test'
      || pathname === '/api/ai/questions'
      || pathname === '/api/ai/analyze'
      || pathname === '/api/ai/assist'
      || pathname === '/api/ai/chat'
      || pathname === '/api/ai/translate';

    if (!isAiPost) {
      finish(404, { ok: false, code: 'not-found' });
      return;
    }
    if (method !== 'POST') {
      finish(405, { ok: false, code: 'method-not-allowed' });
      return;
    }
    if (!origin && !isDev && !(pathname === '/api/ai/test' && directLoopback)) {
      finish(403, { ok: false, code: 'origin-required' });
      return;
    }
    const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase();
    if (!isDev && secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'same-site') {
      finish(403, { ok: false, code: 'cross-site-refused' });
      return;
    }

    const rl = limiter.consume(clientIp);
    if (!rl.allowed) {
      finish(429, { ok: false, code: 'rate-limited' }, { 'retry-after': String(rl.retryAfterSec) });
      return;
    }

    let body;
    try {
      body = await readBoundedJson(req, MAX_BODY_BYTES, { optional: pathname === '/api/ai/test' });
    } catch (err) {
      finish(err?.status === 413 ? 413 : 400, { ok: false, code: err?.message || 'body-invalid' });
      return;
    }

    if (hasLegacyByok(req, body)) {
      finish(400, {
        ok: false,
        code: 'byok-removed',
        message: 'Les clés API infonuagiques BYOK ont été retirées. Utilisez CQL Canada (via le proxy Montréal) ou un serveur local auto-hébergé.',
      });
      return;
    }

    if (pathname === '/api/ai/chat' && String(env?.ALLOW_HOSTED_ASSISTANT_CHAT ?? '').trim().toLowerCase() !== 'true') {
      finish(403, {
        ok: false,
        code: 'assistant-chat-disabled',
        message: 'L’Assistant IA ne passe pas par le relais public Pharmasoins (désactivé en mode démo et interdit pour les dossiers réels). Connectez votre propre clé CQL Canada (direct.api.cql.ca) ou un serveur IA local (Ollama / LM Studio) dans Paramètres.',
      });
      return;
    }

    if (pathname === '/api/ai/test') {
      loggedTask = 'probe';
      const isLocalLoopback = !origin && directLoopback;
      if (!isLocalLoopback) {
        const status = getPublicAiStatus(env);
        finish(200, {
          ok: status.defaultConfigured === true,
          statusOnly: true,
          code: status.defaultConfigured ? 'managed-ready' : 'not-configured',
          region: status.activeRegion || status.region,
          proxyRegion: CQL_PROXY_REGION,
          upstream: CQL_REQUIRED_HOST,
          complexModel: cfg.complexModel,
          lightModel: cfg.lightModel,
        });
        return;
      }
      const result = await testAiConnection({ env, fetchImpl });
      loggedModel = result?.aiMeta?.model || result?.model || cfg.lightModel;
      loggedProvider = result?.aiMeta?.provider || 'cql';
      loggedUsage = extractUsageFromResult(result);
      if (loggedUsage) budget.record(loggedUsage);
      finish(result?.ok || result?.code === 'not-configured' ? 200 : (Number(result?.status) === 429 ? 429 : 503), result);
      return;
    }

    // Vision disabled by default on CQL text-only proxy.
    const hasImages = (Array.isArray(body?.images) && body.images.length > 0)
      || (Array.isArray(body?.clinical?.images) && body.clinical.images.length > 0);
    if (hasImages) {
      finish(403, {
        ok: false,
        code: 'vision-disabled',
        message: 'L’analyse de captures d’écran côté serveur est désactivée par défaut pour protéger la confidentialité.',
      });
      return;
    }

    // Server-side defense-in-depth (Loi 25 / LRSSS): hard-reject unambiguous direct PII
    // (RAMQ/NAM, SIN, email, phone, postal code) before calling upstream CQL.
    const piiScan = scanPublicModePii(body);
    const hardPiiCategories = (piiScan?.categories ?? []).filter((cat) => HARD_PROXY_PII_KINDS.has(cat));
    if (hardPiiCategories.length > 0) {
      finish(400, {
        ok: false,
        code: 'pii-detected',
        categories: hardPiiCategories,
        message: 'Requête refusée : retirez les identifiants directs (NAM/RAMQ, téléphone, courriel, code postal) avant d’utiliser le mode public dénominalisé.',
      });
      return;
    }

    const reserveCad = Number(env?.AI_BUDGET_RESERVE_CAD ?? 0.02);
    const budgetCheck = typeof budget.reserve === 'function'
      ? budget.reserve(reserveCad)
      : budget.checkBudget();
    if (!budgetCheck.allowed) {
      finish(503, {
        ok: false,
        code: 'ai-budget-exceeded',
        error: 'AI_BUDGET_GUARD_TRIGGERED',
        scope: budgetCheck.scope,
        retryable: false,
        message: 'Plafond quotidien ou mensuel du service IA atteint. Les protocoles cliniques locaux demeurent accessibles.',
      });
      return;
    }

    const reasoningMode = reasoningModeFromHeaders(req.headers);
    const reqEnv = {
      ...env,
      __recordUsage: (u) => {
        if (!u || typeof u !== 'object') return;
        loggedModel = u.model || loggedModel;
        loggedProvider = u.provider || loggedProvider;
        const prev = loggedUsage || { promptTokens: 0, cachedTokens: 0, completionTokens: 0, estimatedCostCad: 0 };
        loggedUsage = {
          promptTokens: prev.promptTokens + (Number(u.promptTokens) || 0),
          cachedTokens: prev.cachedTokens + (Number(u.cachedTokens) || 0),
          completionTokens: prev.completionTokens + (Number(u.completionTokens) || 0),
          estimatedCostCad: Number((prev.estimatedCostCad + (Number(u.estimatedCostCad) || 0)).toFixed(8)),
        };
        budget.record({
          promptTokens: Number(u.promptTokens) || 0,
          cachedTokens: Number(u.cachedTokens) || 0,
          completionTokens: Number(u.completionTokens) || 0,
          estimatedCostCad: Number(u.estimatedCostCad) || 0,
        });
      },
    };
    try {
      let result;
      if (pathname === '/api/ai/questions') {
        loggedTask = 'questions';
        result = await generateAdaptiveQuestions(body, { env: reqEnv, reasoningMode, fetchImpl });
      } else if (pathname === '/api/ai/analyze') {
        loggedTask = 'analyze';
        result = await analyzeConsultation(body, { env: reqEnv, reasoningMode, fetchImpl });
      } else if (pathname === '/api/ai/assist') {
        loggedTask = String(body?.mode || 'assist').trim().toLowerCase().slice(0, 32);
        result = await assistConsultation(body, { env: reqEnv, reasoningMode, fetchImpl });
      } else if (pathname === '/api/ai/chat') {
        loggedTask = 'chat';
        result = await chatClinicalAssistant(body, { env: reqEnv, fetchImpl });
      } else {
        loggedTask = 'translate';
        const { payload, error } = buildTranslatePayload(body);
        if (error) {
          finish(400, { ok: false, code: error });
          return;
        }
        result = await translateClinicalSummary(payload, { env: reqEnv, reasoningMode, fetchImpl });
      }

      loggedModel = loggedModel || result?.model || result?.aiMeta?.model || null;
      loggedProvider = loggedProvider || result?.source || result?.aiMeta?.provider || null;

      if (result?.aiUnavailable) {
        const outStatus = result.aiUnavailable.status === 429 ? 429 : (result.aiUnavailable.status === 502 ? 502 : 503);
        finish(outStatus, {
          ok: false,
          error: 'AI_CANADA_UNAVAILABLE',
          region: result.aiUnavailable.region || 'ca-bc-direct',
          retryable: result.aiUnavailable.retryable !== false,
        });
        return;
      }

      const isTranslateBadReq = pathname === '/api/ai/translate'
        && ['body-invalid', 'locale-invalid', 'payload-invalid'].includes(result?.code);
      const isAssistBadReq = pathname === '/api/ai/assist'
        && ['mode-invalid', 'body-invalid', 'payload-invalid'].includes(result?.code);
      const isChatBadReq = pathname === '/api/ai/chat'
        && ['body-invalid', 'messages-invalid', 'pii-detected'].includes(result?.code);
      const respStatus = (isTranslateBadReq || isAssistBadReq || isChatBadReq) ? 400 : 200;
      finish(respStatus, result);
    } catch {
      finish(500, { ok: false, code: 'proxy-internal-error' });
    } finally {
      if (typeof budget.release === 'function' && budgetCheck.reservedCad) {
        budget.release(budgetCheck.reservedCad);
      }
    }
  });

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const host = String(process.env.PROXY_HOST || PROXY_HOST).trim();
  const port = Number(process.env.PROXY_PORT || PROXY_PORT);
  const server = createProxyServer(process.env);

  server.listen(port, host, () => {
    const cfg = readCqlEnv(process.env);
    process.stdout.write(`${JSON.stringify({
      ts: new Date().toISOString(),
      event: 'startup',
      listen: `${host}:${port}`,
      region: CQL_PROXY_REGION,
      upstream: CQL_REQUIRED_HOST,
      complexModel: cfg.complexModel,
      lightModel: cfg.lightModel,
      deepModel: cfg.deepModel,
    })}\n`);
  });

  let shuttingDown = false;
  const shutdown = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), event: 'shutdown', signal: sig })}\n`);
    const forceTimer = setTimeout(() => process.exit(1), 15_000);
    forceTimer.unref?.();
    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
