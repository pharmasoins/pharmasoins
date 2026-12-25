// Sovereign full-stack Node.js 26 HTTP + WebSocket server for Pharmasoins on Oracle VPS (ca-montreal-1).
// Replaces Cloudflare Pages Functions, Cloudflare Workers, Cloudflare D1, Cloudflare R2, and
// Cloudflare Durable Objects with local SQLite WAL + local disk blobs + in-process RFC 6455 WebSocket hub.
//
// Listens strictly on 127.0.0.1:8790 behind Caddy TLS 1.3 (which serves static `dist/` at native speed
// and proxies dynamic `/api/*`, `/relay/v1/*`, `/p/*`, `/status*`, `/mcp`, `/.well-known/*`, `/oauth/*`).
// Zero-PHI invariant: logs ONLY sanitized metadata (ts, method, pathGroup, status, latencyMs).

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createSqliteD1Adapter, createLocalBlobBucket } from './sqlite-d1-adapter.mjs';
import { SovereignInboxWsHub } from './ws-inbox-hub.mjs';

import { createD1RemoteVaultStore, handleRemoteVaultRequest } from '../../cloudflare/worker/remote-vault-core.mjs';
import { API_SECURITY_HEADERS } from '../../cloudflare/worker/pages-guard.mjs';
import { proxyOAuthRoute, proxyWellKnown } from '../../cloudflare/worker/mcp-oauth-proxy.mjs';
import { currentTerms, termsVersion } from '../../cloudflare/worker/terms.mjs';

import { onRequest as onMcp } from '../../functions/mcp.js';
import { onRequest as onStatus } from '../../functions/status.js';
import { onRequest as onStatusJson } from '../../functions/status.json.js';
import { onRequest as onDirectLink } from '../../functions/api/direct-link.js';
import { onRequest as onEmailReceipt } from '../../functions/api/email-receipt.js';
import { onRequest as onFeedback } from '../../functions/api/feedback.js';
import { onRequest as onAiAnalyze } from '../../functions/api/ai/analyze.js';
import { onRequest as onAiAssist } from '../../functions/api/ai/assist.js';
import { onRequest as onAiQuestions } from '../../functions/api/ai/questions.js';
import { onRequest as onAiStatus } from '../../functions/api/ai/status.js';
import { onRequest as onAiTest } from '../../functions/api/ai/test.js';
import { onRequest as onAiTranslate } from '../../functions/api/ai/translate.js';
import { onRequest as onDonateCheckout } from '../../functions/api/donate/checkout.js';
import { onRequest as onPlacesDetail } from '../../functions/api/places/detail.js';
import { onRequest as onPlacesSearch } from '../../functions/api/places/search.js';
import { onRequest as onTelnyxFaxWebhook } from '../../functions/api/telnyx/fax-webhook.js';
import { onRequest as onUsageBeacon } from '../../functions/api/usage/beacon.js';
import { onRequest as onUsagePublic } from '../../functions/api/usage/public.js';
import { onRequest as onShortLink } from '../../functions/p/[id].js';

const ROOT_DIR = fileURLToPath(new URL('../..', import.meta.url));
export const DEFAULT_WEB_HOST = '127.0.0.1';
export const DEFAULT_WEB_PORT = 8790;
const DEFAULT_PUBLIC_ORIGIN = 'https://pharmasoins.ca';

const SCANNER_PROBE_RE = /(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|wp-(?:login|admin|content|includes)|xmlrpc\.php|phpmyadmin|adminer|cgi-bin)|(?:\.(?:php|asp|aspx|jsp|cgi|sql|bak|old))$/i;
const VALID_IP_RE = /^[0-9a-fA-F:.]{2,64}$/;

const MAX_BODY_VAULT = 6 * 1024 * 1024; // 6 MiB for encrypted vault snapshots
const MAX_BODY_AI = 262_144;            // 256 KiB for AI requests
const MAX_BODY_DEFAULT = 131_072;       // 128 KiB for general API JSON

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function normalizeIp(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  return mapped ? mapped[1] : (s || 'unknown');
}

function isLoopbackRemote(remoteAddr) {
  const ip = normalizeIp(remoteAddr);
  return ip === '127.0.0.1' || ip === '::1';
}

function resolveTrustedClientIp(req, trustLoopbackProxy = true) {
  const remoteIp = normalizeIp(req.socket?.remoteAddress);
  if (trustLoopbackProxy && isLoopbackRemote(remoteIp)) {
    const xReal = String(req.headers['x-real-ip'] ?? '').trim();
    if (xReal && VALID_IP_RE.test(xReal)) return normalizeIp(xReal);
    const xff = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim() ?? '';
    if (xff && VALID_IP_RE.test(xff)) return normalizeIp(xff);
  }
  return remoteIp;
}

/**
 * Fast-path in-memory L7 burst shield running before SQLite/handlers to drop volumetric API floods
 * locally on the Oracle VPS without touching disk.
 */
class FastBurstGuard {
  constructor({ readPerMin = 300, writePerMin = 90, maxBuckets = 10_000 } = {}) {
    this.readPerMin = readPerMin;
    this.writePerMin = writePerMin;
    this.maxBuckets = maxBuckets;
    this._map = new Map();
  }

  check(ip, isWrite, now = Date.now()) {
    const key = `${isWrite ? 'w' : 'r'}:${ip}`;
    const limit = isWrite ? this.writePerMin : this.readPerMin;
    const winMs = 60_000;
    const cutoff = now - winMs;
    if (this._map.size > this.maxBuckets) {
      for (const [k, arr] of this._map) {
        const fresh = arr.filter((t) => t > cutoff);
        if (fresh.length === 0) this._map.delete(k);
        else this._map.set(k, fresh);
      }
    }
    const prev = this._map.get(key) || [];
    const fresh = prev.filter((t) => t > cutoff);
    if (fresh.length >= limit) {
      const retryAfterSec = Math.max(1, Math.ceil((fresh[0] + winMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    fresh.push(now);
    this._map.set(key, fresh);
    return { allowed: true };
  }
}

function bodyLimitForPath(pathname) {
  if (pathname.startsWith('/api/remote-vault/')) return MAX_BODY_VAULT;
  if (pathname.startsWith('/api/ai/')) return MAX_BODY_AI;
  return MAX_BODY_DEFAULT;
}

async function readRequestBody(req, maxBytes) {
  if (req.method === 'GET' || req.method === 'HEAD') return null;
  const declared = Number(req.headers['content-length'] ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    const err = new Error('body-too-large');
    err.status = 413;
    throw err;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('body-too-large');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : null;
}

function buildWebRequest(req, bodyBuf, { publicOrigin, clientIp }) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
  const xfProto = String(req.headers['x-forwarded-proto'] || '').trim().toLowerCase();
  const hostOnly = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  const isLocalHost = hostOnly === '127.0.0.1' || hostOnly === 'localhost' || hostOnly === '::1';
  const proto = (xfProto === 'http' || xfProto === 'https') ? xfProto : (isLocalHost ? 'http' : 'https');
  const baseOrigin = host ? `${proto}://${host}` : publicOrigin;
  const fullUrl = new URL(req.url || '/', baseOrigin).toString();

  const headers = new Headers();
  for (const [key, val] of Object.entries(req.headers)) {
    if (val === undefined) continue;
    const lower = key.toLowerCase();
    // Strip any external spoofed Cloudflare IP header; inject solely from trusted loopback proxy.
    if (lower === 'cf-connecting-ip' || lower === 'connection' || lower === 'keep-alive' || lower === 'transfer-encoding') {
      continue;
    }
    if (Array.isArray(val)) {
      for (const v of val) headers.append(lower, v);
    } else {
      headers.set(lower, val);
    }
  }
  if (clientIp && clientIp !== 'unknown') {
    headers.set('cf-connecting-ip', clientIp);
  }

  return new Request(fullUrl, {
    method: req.method || 'GET',
    headers,
    ...(bodyBuf && bodyBuf.length > 0 ? { body: bodyBuf } : {}),
  });
}

async function writeWebResponse(res, webRes) {
  const status = Number(webRes?.status) || 500;
  const headerObj = {};
  const setCookies = typeof webRes?.headers?.getSetCookie === 'function'
    ? webRes.headers.getSetCookie()
    : [];
  for (const [k, v] of webRes.headers.entries()) {
    if (k.toLowerCase() === 'set-cookie') continue;
    headerObj[k] = v;
  }
  if (setCookies.length) {
    headerObj['set-cookie'] = setCookies;
  }
  res.writeHead(status, headerObj);
  if (!webRes.body) {
    res.end();
    return;
  }
  const ab = await webRes.arrayBuffer();
  res.end(Buffer.from(ab));
}

function sanitizePathGroup(pathname) {
  if (pathname.startsWith('/api/remote-vault/')) {
    const segs = pathname.split('/').slice(0, 5).join('/');
    return segs;
  }
  if (pathname.startsWith('/p/')) return '/p/:id';
  if (pathname.startsWith('/oauth/')) return pathname.split('/').slice(0, 3).join('/');
  return pathname;
}

function tryServeStatic(distDir, pathname, method) {
  if (!distDir || (method !== 'GET' && method !== 'HEAD')) return null;
  const cleanPath = decodeURIComponent(pathname.split('?')[0]);
  if (cleanPath.includes('..') || cleanPath.includes('\\')) return null;

  const candidates = [];
  if (cleanPath === '/') {
    candidates.push('index.html');
  } else {
    const trimmed = cleanPath.replace(/^\/+/, '');
    candidates.push(trimmed);
    if (!path.extname(trimmed)) {
      candidates.push(`${trimmed}.html`, path.join(trimmed, 'index.html'));
    }
  }

  const rootResolved = path.resolve(distDir);
  for (const rel of candidates) {
    const full = path.resolve(rootResolved, rel);
    if (!full.startsWith(rootResolved + path.sep)) continue;
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        const ext = path.extname(full).toLowerCase();
        const body = method === 'HEAD' ? null : fs.readFileSync(full);
        return new Response(body, {
          status: 200,
          headers: {
            'content-type': MIME_BY_EXT[ext] || 'application/octet-stream',
            'x-content-type-options': 'nosniff',
            'x-frame-options': 'DENY',
            'referrer-policy': 'no-referrer',
          },
        });
      }
    } catch { /* try next candidate */ }
  }
  return null;
}

export function createPharmasoinsWebServer({
  env = process.env,
  dbPath = env.REMOTE_VAULT_SQLITE_PATH || '/var/lib/pharmasoins/remote-vault.sqlite',
  blobDir = env.REMOTE_VAULT_BLOB_DIR || '/var/lib/pharmasoins/vault-blobs',
  distDir = env.SERVE_STATIC === 'true' ? (env.DIST_DIR || path.join(ROOT_DIR, 'dist')) : '',
  pruneIntervalMs = 15 * 60_000,
  logger = null,
} = {}) {
  const publicOrigin = String(env.PUBLIC_ORIGIN || DEFAULT_PUBLIC_ORIGIN).replace(/\/+$/, '');
  const isDev = String(env.NODE_ENV || '').toLowerCase() === 'development' || env.ALLOW_DEV_ORIGIN === 'true';
  const allowedOrigins = new Set(
    String(env.ALLOWED_ORIGINS || `${publicOrigin},https://www.pharmasoins.ca`)
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );
  // Ensure an internal notify token always exists so the in-process WebSocket hub works out of the box.
  const notifyToken = String(env.PUBLIC_INBOX_NOTIFY_TOKEN || '').trim().length >= 32
    ? String(env.PUBLIC_INBOX_NOTIFY_TOKEN).trim()
    : crypto.randomBytes(32).toString('hex');

  const d1 = createSqliteD1Adapter(dbPath);
  const blobBucket = createLocalBlobBucket(blobDir);
  const remoteVaultStore = createD1RemoteVaultStore(d1, blobBucket);
  const wsHub = new SovereignInboxWsHub({
    notifyToken,
    allowedOrigins,
    allowDevLocalhost: isDev,
  });
  const burstGuard = new FastBurstGuard({
    readPerMin: Math.max(30, Number(env.WEB_BURST_READ_PER_MIN || 300)),
    writePerMin: Math.max(15, Number(env.WEB_BURST_WRITE_PER_MIN || 90)),
  });

  const runtimeEnv = {
    ...env,
    PUBLIC_ORIGIN: publicOrigin,
    SOVEREIGN_HOST: 'true',
    PUBLIC_INBOX_SOCKET_ENABLED: env.PUBLIC_INBOX_SOCKET_ENABLED === 'false' ? 'false' : 'true',
    PUBLIC_INBOX_NOTIFY_TOKEN: notifyToken,
    REMOTE_VAULT_DB: d1,
    RATE_LIMIT_DB: d1,
    REMOTE_VAULT_BUCKET: blobBucket,
    RELAY: wsHub.asRelayBinding(),
    MCP_ORIGIN: env.MCP_ORIGIN || env.PHARMASOINS_MCP_ORIGIN || 'http://127.0.0.1:27133',
  };

  const backgroundPromises = new Set();
  const waitUntil = (promise) => {
    const p = Promise.resolve(promise).catch(() => null);
    backgroundPromises.add(p);
    p.finally(() => backgroundPromises.delete(p));
  };

  // Periodically prune expired sessions, challenges, rate-limit rows, and 24 h public-inbox drops.
  const pruneTimer = pruneIntervalMs > 0
    ? setInterval(() => {
        void remoteVaultStore.pruneExpired({ now: Date.now() }).catch(() => null);
      }, pruneIntervalMs)
    : null;
  pruneTimer?.unref?.();

  const logMeta = (entry) => {
    if (typeof logger === 'function') {
      logger(entry);
      return;
    }
    if (env.QUIET_LOGS === 'true') return;
    // Metadata-only log line: zero IPs, headers, queries, tokens, or payloads.
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  };

  async function dispatchWebRequest(request, pathname) {
    const ctx = { request, env: runtimeEnv, waitUntil };

    // Internal health probe (zero PII/secrets)
    if (pathname === '/healthz' && (request.method === 'GET' || request.method === 'HEAD')) {
      return Response.json({
        ok: true,
        service: 'pharmasoins-web',
        region: 'ca-montreal-1',
        sovereignHost: true,
        db: d1.backend,
        ws: wsHub.stats(),
      }, { status: 200, headers: API_SECURITY_HEADERS });
    }

    // Remote vault + public inbox (zero-knowledge encrypted blobs & ephemeral 24 h queue)
    if (pathname === '/api/remote-vault' || pathname.startsWith('/api/remote-vault/')) {
      return handleRemoteVaultRequest(request, runtimeEnv, { store: remoteVaultStore, waitUntil });
    }

    // Read-only relay discovery metadata (local-first mode advertised cleanly so browser pages
    // skip disabled /relay/v1/handoff/* endpoints without noisy 404 console errors).
    if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/relay/v1/health') {
      return Response.json({
        ok: true,
        service: 'pharmasoins-sovereign-montreal',
        version: 1,
        region: 'ca-montreal-1',
        localFirst: true,
        sovereignHost: true,
        clinicalEnabled: false,
        clinicalData: false,
        holdsPrivateKeys: false,
        realPatientData: false,
      }, { status: 200, headers: API_SECURITY_HEADERS });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/relay/v1/client-config') {
      return Response.json({
        ok: true,
        intake: 'local-first',
        pharmacyIntake: false,
        localFirst: true,
        sovereignHost: true,
        synthetic: false,
        registration: 'closed-local-first',
        termsVersion: termsVersion(),
      }, { status: 200, headers: API_SECURITY_HEADERS });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/relay/v1/terms') {
      return Response.json({
        ok: true,
        terms: await currentTerms(),
      }, { status: 200, headers: API_SECURITY_HEADERS });
    }

    // Fail-closed local-first invariant for /relay/v1/handoff/* (and reject non-WS hits on socket/notify)
    if (pathname === '/relay/v1/public-inbox/notify') {
      return Response.json({ ok: false, code: 'not-found' }, { status: 404, headers: API_SECURITY_HEADERS });
    }
    if (pathname === '/relay/v1/public-inbox/socket') {
      return Response.json({ ok: false, code: 'upgrade-required' }, { status: 426, headers: API_SECURITY_HEADERS });
    }
    if (pathname.startsWith('/relay/v1/handoff/') || pathname === '/relay/v1/handoff') {
      return Response.json({ ok: false, code: 'handoff-disabled', localFirst: true }, {
        status: 404,
        headers: API_SECURITY_HEADERS,
      });
    }

    // Clinical AI routes
    if (pathname === '/api/ai/status') return onAiStatus(ctx);
    if (pathname === '/api/ai/questions') return onAiQuestions(ctx);
    if (pathname === '/api/ai/analyze') return onAiAnalyze(ctx);
    if (pathname === '/api/ai/assist') return onAiAssist(ctx);
    if (pathname === '/api/ai/translate') return onAiTranslate(ctx);
    if (pathname === '/api/ai/test') return onAiTest(ctx);

    // Public utility & integration APIs
    if (pathname === '/api/feedback') return onFeedback(ctx);
    if (pathname === '/api/donate/checkout') return onDonateCheckout(ctx);
    if (pathname === '/api/places/search') return onPlacesSearch(ctx);
    if (pathname === '/api/places/detail') return onPlacesDetail(ctx);
    if (pathname === '/api/direct-link') return onDirectLink(ctx);
    if (pathname === '/api/email-receipt') return onEmailReceipt(ctx);
    if (pathname === '/api/telnyx/fax-webhook') return onTelnyxFaxWebhook(ctx);
    if (pathname === '/api/usage/beacon') return onUsageBeacon(ctx);
    if (pathname === '/api/usage/public') return onUsagePublic(ctx);

    // First-party branded short-link redirect (/p/<pharmacyId>)
    const shortMatch = /^\/p\/([^/]+)$/.exec(pathname);
    if (shortMatch) {
      return onShortLink({ ...ctx, params: { id: decodeURIComponent(shortMatch[1]) } });
    }

    // Readiness & MCP OAuth/HTTP proxy (loopback to 127.0.0.1:27133)
    if (pathname === '/status') return onStatus(ctx);
    if (pathname === '/status.json') return onStatusJson(ctx);
    if (pathname === '/mcp') return onMcp(ctx);
    if (pathname === '/.well-known/oauth-authorization-server'
      || pathname === '/.well-known/oauth-protected-resource'
      || pathname === '/.well-known/openid-configuration'
      || pathname === '/.well-known/oauth-protected-resource/mcp') {
      return proxyWellKnown(ctx, pathname);
    }
    if (pathname.startsWith('/oauth/')) {
      return proxyOAuthRoute(ctx);
    }

    // Optional standalone static serving (used in tests or without Caddy)
    if (distDir) {
      const staticRes = tryServeStatic(distDir, pathname, request.method);
      if (staticRes) return staticRes;
    }

    return Response.json({ ok: false, code: 'not-found' }, { status: 404, headers: API_SECURITY_HEADERS });
  }

  const server = http.createServer(async (req, res) => {
    const t0 = Date.now();
    const rawUrl = req.url || '/';
    let pathname = '/';
    try {
      pathname = new URL(rawUrl, 'http://127.0.0.1').pathname.replace(/\/+$/, '') || '/';
    } catch {
      res.writeHead(400, API_SECURITY_HEADERS);
      res.end('{"ok":false,"code":"bad-request"}');
      return;
    }

    // Drop automated vulnerability/CMS scanners immediately before allocating anything.
    if (SCANNER_PROBE_RE.test(pathname)) {
      res.writeHead(403, API_SECURITY_HEADERS);
      res.end();
      return;
    }

    const clientIp = resolveTrustedClientIp(req, true);
    const isWrite = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
    if (pathname !== '/healthz') {
      const guard = burstGuard.check(clientIp, isWrite);
      if (!guard.allowed) {
        res.writeHead(429, {
          ...API_SECURITY_HEADERS,
          'content-type': 'application/json; charset=utf-8',
          'retry-after': String(guard.retryAfterSec),
        });
        res.end(JSON.stringify({ ok: false, code: 'rate-limited', retryAfterSec: guard.retryAfterSec }));
        return;
      }
    }

    let status = 500;
    try {
      const maxBytes = bodyLimitForPath(pathname);
      const bodyBuf = await readRequestBody(req, maxBytes);
      const webReq = buildWebRequest(req, bodyBuf, { publicOrigin, clientIp });
      const webRes = await dispatchWebRequest(webReq, pathname);
      status = webRes.status;
      await writeWebResponse(res, webRes);
    } catch (err) {
      status = Number(err?.status) || 500;
      const code = status === 413 ? 'body-too-large' : 'internal-error';
      if (!res.headersSent) {
        res.writeHead(status, { ...API_SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, code }));
      }
    } finally {
      if (pathname !== '/healthz') {
        logMeta({
          ts: new Date().toISOString(),
          method: req.method,
          route: sanitizePathGroup(pathname),
          status,
          ms: Date.now() - t0,
        });
      }
    }
  });

  // Anti-Slowloris & socket hygiene timeouts.
  server.headersTimeout = 10_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 30_000;

  server.on('upgrade', (req, socket, head) => {
    const clientIp = resolveTrustedClientIp(req, true);
    wsHub.handleUpgrade(req, socket, head, { clientIp });
  });

  const closeAll = async () => {
    if (pruneTimer) clearInterval(pruneTimer);
    wsHub.closeAll();
    await new Promise((resolve) => server.close(() => resolve()));
    await Promise.allSettled([...backgroundPromises]);
    d1.close();
  };

  return { server, d1, blobBucket, remoteVaultStore, wsHub, runtimeEnv, closeAll };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const host = process.env.WEB_HOST || DEFAULT_WEB_HOST;
  const port = Number(process.env.WEB_PORT || DEFAULT_WEB_PORT);
  const instance = createPharmasoinsWebServer({ env: process.env });
  instance.server.listen(port, host, () => {
    process.stdout.write(JSON.stringify({
      ts: new Date().toISOString(),
      event: 'listening',
      service: 'pharmasoins-web',
      host,
      port,
      region: 'ca-montreal-1',
      db: instance.d1.backend,
    }) + '\n');
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      void instance.closeAll().finally(() => process.exit(0));
    });
  }
}
