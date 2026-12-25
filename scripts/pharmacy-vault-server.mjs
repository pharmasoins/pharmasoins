// Optional zero-install-on-workstation LAN Vault server for Pharmasoins.
// Stores ONLY client-encrypted files on disk (same directory layout as Chrome/Edge Shared Folder mode):
//   <dir>/vault.meta.json
//   <dir>/events/YYYY-MM/<ts>_<device>_<id>.enc
//   <dir>/snapshots/latest.snapshot.enc
//   <dir>/inbox/<ts>_<submissionId>.inbox.enc
// Serves static dist/ pages under strict CSP + /api/vault/* sync & iPad kiosk dropbox + SSE push.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildPages, CSP, TABLEAU_CSP, TABLEAU_CONNECT_SRC } from './build-pages.mjs';
import {
  generateAdaptiveQuestions,
  analyzeConsultation,
  assistConsultation,
  testAiConnection,
  getPublicAiStatus,
} from '../clinical/shared/ai-clinical.mjs';
import { placesEnabled, placesSearch, placesDetail } from '../cloudflare/worker/consultation-places.mjs';
import { onRequest as pagesDirectLink } from '../functions/api/direct-link.js';
import { onRequest as pagesAiTranslate } from '../functions/api/ai/translate.js';
import { createFsRemoteVaultStore, handleRemoteVaultRequest } from '../cloudflare/worker/remote-vault-core.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// Only /tableau and /tableau.html may reach a self-hosted OpenAI-compatible endpoint directly.
const TABLEAU_PATHS = new Set(['/tableau', '/tableau.html']);

// Relay browser modules the CDN build normally ships in dist/. The source fallback only covers a
// stale dist/ and keeps these paths off the relay API proxy.
const RELAY_MODULE_SOURCES = Object.freeze({
  '/relay/v1/privacy-pipeline.js': path.join(ROOT, 'clinical/shared/privacy-pipeline.mjs'),
  '/relay/v1/self-hosted-openai-provider.js': path.join(ROOT, 'clinical/shared/self-hosted-openai-provider.mjs'),
  '/relay/v1/pii-guard.js': path.join(ROOT, 'clinical/shared/pii-guard.mjs'),
  '/relay/v1/byok-client.js': path.join(ROOT, 'clinical/shared/byok-client.mjs'),
});

function buildSelfHostedTableauCsp() {
  if (String(process.env.SELF_HOSTED_MODE ?? '').trim().toLowerCase() !== 'true') {
    return TABLEAU_CSP;
  }
  const extra = String(process.env.CSP_EXTRA_CONNECT_SRC ?? '')
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => /^https?:\/\/[A-Za-z0-9.-]+(?::(?:\d{1,5}|\*))?$/.test(entry));
  if (!extra.length) return TABLEAU_CSP;
  return TABLEAU_CSP.replace(TABLEAU_CONNECT_SRC, `${TABLEAU_CONNECT_SRC} ${extra.join(' ')}`);
}

function loadLocalEnv(rootDir) {
  for (const name of ['.env', '.dev.vars']) {
    let text;
    try { text = fs.readFileSync(path.join(rootDir, name), 'utf8'); } catch { continue; }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      const [, key, rest] = match;
      let value = rest.trim();
      const quote = value[0];
      if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) value = value.slice(1, -1);
      else value = value.replace(/\s+#.*$/, '').trim();
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}
const MONTH_DIR_RE = /^\d{4}-\d{2}$/;
const SAFE_FILE_RE = /^[A-Za-z0-9._-]+\.(?:enc|json)$/;
const SUBMISSION_ID_RE = /^[a-f0-9]{16,64}$/;
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};
const LEGACY_REDIRECTS = {
  '/intake': '/formulaire',
  '/intake.html': '/formulaire',
  '/register': '/inscription',
  '/register.html': '/inscription',
  '/staff': '/professionnel',
  '/staff.html': '/professionnel',
  '/equipe': '/professionnel',
  '/equipe.html': '/professionnel',
  '/invite': '/invitation',
  '/invite.html': '/invitation',
  '/soutenir': '/don',
  '/soutenir.html': '/don',
  '/comment': '/documents',
  '/comment.html': '/documents',
};

function parseCliArgs(argv) {
  const opts = {
    dir: path.join(ROOT, 'data', 'pharmacy-vault'),
    port: 8796,
    host: '127.0.0.1',
    useHttps: false,
    cert: null,
    key: null,
    distDir: path.join(ROOT, 'dist'),
    enableRemoteVault: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir' && argv[i + 1]) opts.dir = path.resolve(argv[++i]);
    else if (arg === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (arg === '--host' && argv[i + 1]) opts.host = String(argv[++i]);
    else if (arg === '--https') opts.useHttps = true;
    else if (arg === '--cert' && argv[i + 1]) opts.cert = path.resolve(argv[++i]);
    else if (arg === '--key' && argv[i + 1]) opts.key = path.resolve(argv[++i]);
    else if (arg === '--dist' && argv[i + 1]) opts.distDir = path.resolve(argv[++i]);
    else if (arg === '--enable-remote-vault') opts.enableRemoteVault = true;
  }
  return opts;
}

export function lanIpv4Addresses() {
  const ifaces = os.networkInterfaces();
  const out = [];
  for (const entries of Object.values(ifaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) out.push(entry.address);
    }
  }
  return [...new Set(out)];
}

function findOpenSsl() {
  const candidates = [
    'openssl',
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe',
  ];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['version'], { stdio: 'ignore' });
      return bin;
    } catch { /* try next */ }
  }
  return null;
}

function ensureSelfSignedCert(vaultDir, lanIps) {
  const tlsDir = path.join(vaultDir, '.lan-tls');
  const certPath = path.join(tlsDir, 'cert.pem');
  const keyPath = path.join(tlsDir, 'key.pem');
  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath), certPath, keyPath };
  }
  const openssl = findOpenSsl();
  if (!openssl) {
    throw new Error('openssl-not-found-for-lan-https: install OpenSSL or pass --cert and --key');
  }
  fs.mkdirSync(tlsDir, { recursive: true });
  const sanEntries = ['DNS:localhost', 'IP:127.0.0.1', ...lanIps.map((ip) => `IP:${ip}`)].join(',');
  const cnfPath = path.join(tlsDir, 'openssl.cnf');
  fs.writeFileSync(cnfPath, [
    '[req]',
    'prompt = no',
    'distinguished_name = dn',
    'x509_extensions = v3_ext',
    '[dn]',
    'CN = Pharmasoins Local Vault',
    '[v3_ext]',
    `subjectAltName = ${sanEntries}`,
    'keyUsage = digitalSignature, keyEncipherment',
    'extendedKeyUsage = serverAuth',
  ].join('\n'));
  execFileSync(openssl, [
    'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', '825', '-nodes',
    '-keyout', keyPath, '-out', certPath, '-config', cnfPath,
  ], { stdio: 'ignore' });
  try { fs.unlinkSync(cnfPath); } catch { /* ignore */ }
  return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath), certPath, keyPath };
}

function setSecurityHeaders(res, extra = {}, csp = CSP) {
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  setSecurityHeaders(res, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.writeHead(status);
  res.end(text);
}

async function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('payload-too-large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('invalid-json'));
      }
    });
    req.on('error', reject);
  });
}

async function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.destroy();
        reject(new Error('payload-too-large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, filePath);
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function constantTimeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function buildCleanProxyHeaders(req) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (value !== undefined && lower !== 'host' && lower !== 'cf-connecting-ip' && lower !== 'x-forwarded-for' && lower !== 'x-real-ip') {
      headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
  }
  headers.set('x-forwarded-for', req.socket?.remoteAddress || '127.0.0.1');
  return headers;
}

function ensureWorkstationToken(vaultDir) {
  const tokenPath = path.join(vaultDir, '.workstation-token');
  try {
    if (fs.existsSync(tokenPath)) {
      if (process.platform !== 'win32') {
        const st = fs.statSync(tokenPath);
        if ((st.mode & 0o077) !== 0) {
          throw new Error('workstation-token-insecure-permissions');
        }
      }
      const existing = fs.readFileSync(tokenPath, 'utf8').trim();
      if (/^[a-f0-9]{64}$/.test(existing)) return existing;
    }
  } catch (err) {
    if (err?.message === 'workstation-token-insecure-permissions') throw err;
    /* regenerate below */
  }
  const fresh = crypto.randomBytes(32).toString('hex');
  try {
    fs.mkdirSync(vaultDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tokenPath, `${fresh}\n`, { mode: 0o600 });
    if (process.platform !== 'win32') fs.chmodSync(tokenPath, 0o600);
  } catch { /* best-effort mode on Windows */ }
  return fresh;
}

function parseCookieValue(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) return part.slice(idx + 1).trim();
  }
  return '';
}

function isValidSameOrigin(req, expectedScheme, validHost, { requireOrigin = false } = {}) {
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && fetchSite !== 'same-origin') return false;
  const originHdr = req.headers.origin;
  if (!originHdr) return !requireOrigin;
  try {
    const parsed = new URL(originHdr);
    return parsed.protocol === `${expectedScheme}:` && parsed.host.toLowerCase() === validHost;
  } catch {
    return false;
  }
}

const STAFF_COOKIE_PATHS = new Set(['/tableau', '/connexion', '/inscription', '/professionnel', '/equipe', '/invitation']);

export async function startVaultServer(rawOptions = {}) {
  const opts = {
    dir: path.resolve(rawOptions.dir ?? path.join(ROOT, 'data', 'pharmacy-vault')),
    port: rawOptions.port ?? 8796,
    host: rawOptions.host ?? '127.0.0.1',
    useHttps: Boolean(rawOptions.useHttps || (rawOptions.cert && rawOptions.key)),
    cert: rawOptions.cert ?? null,
    key: rawOptions.key ?? null,
    distDir: path.resolve(rawOptions.distDir ?? path.join(ROOT, 'dist')),
    enableRemoteVault: Boolean(rawOptions.enableRemoteVault),
    remoteVaultDir: rawOptions.remoteVaultDir ? path.resolve(rawOptions.remoteVaultDir) : null,
  };
  const remoteVaultStore = opts.enableRemoteVault
    ? createFsRemoteVaultStore(opts.remoteVaultDir ?? path.join(opts.dir, '.remote-vault-sim'))
    : null;

  if (!fs.existsSync(path.join(opts.distDir, 'tableau.html'))) {
    buildPages({ root: ROOT, outDir: opts.distDir });
  }
  fs.mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(opts.dir, 'events'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(opts.dir, 'snapshots'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(opts.dir, 'inbox'), { recursive: true, mode: 0o700 });

  const lanIps = lanIpv4Addresses();
  let tlsCreds = null;
  if (opts.useHttps) {
    if (opts.cert && opts.key) {
      tlsCreds = { cert: fs.readFileSync(opts.cert), key: fs.readFileSync(opts.key) };
    } else {
      tlsCreds = ensureSelfSignedCert(opts.dir, lanIps);
    }
  }

  let updatedAt = Date.now();
  const sseClients = new Set();
  const broadcast = (type, detail = {}) => {
    updatedAt = Date.now();
    const frame = `event: ${type}\ndata: ${JSON.stringify({ updatedAt, ...detail })}\n\n`;
    for (const client of sseClients) {
      try { client.write(frame); } catch { sseClients.delete(client); }
    }
  };
  const pingTimer = setInterval(() => {
    for (const client of sseClients) {
      try { client.write(': ping\n\n'); } catch { sseClients.delete(client); }
    }
  }, 25_000);
  pingTimer.unref?.();

  const metaPath = path.join(opts.dir, 'vault.meta.json');
  const snapPath = path.join(opts.dir, 'snapshots', 'latest.snapshot.enc');
  const workstationToken = ensureWorkstationToken(opts.dir);
  const wsCookieValue = `ps_vault_ws=${workstationToken}; HttpOnly; SameSite=Strict; Path=/api/vault${tlsCreds ? '; Secure' : ''}`;
  const lanExposed = !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(String(opts.host).toLowerCase());
  const PAIR_CODE_TTL_MS = 5 * 60_000;
  const pairingCodes = new Map();

  const createPairingCode = () => {
    const now = Date.now();
    for (const [code, exp] of pairingCodes) {
      if (exp <= now) pairingCodes.delete(code);
    }
    while (pairingCodes.size >= 32) {
      const oldest = pairingCodes.keys().next().value;
      if (oldest === undefined) break;
      pairingCodes.delete(oldest);
    }
    const code = crypto.randomBytes(24).toString('base64url');
    pairingCodes.set(code, now + PAIR_CODE_TTL_MS);
    return code;
  };

  const consumePairingCode = (candidate) => {
    if (typeof candidate !== 'string' || candidate.length < 16 || candidate.length > 128) return false;
    const now = Date.now();
    for (const [code, exp] of pairingCodes) {
      if (exp <= now) pairingCodes.delete(code);
    }
    for (const [code, exp] of pairingCodes) {
      if (code.length === candidate.length
        && crypto.timingSafeEqual(Buffer.from(code, 'utf8'), Buffer.from(candidate, 'utf8'))) {
        pairingCodes.delete(code);
        return exp > now;
      }
    }
    return false;
  };

  const hasValidWorkstationAuth = (req) => {
    const hdr = typeof req.headers['x-ps-vault-workstation'] === 'string'
      ? req.headers['x-ps-vault-workstation'].trim()
      : '';
    if (hdr && constantTimeHexEqual(hdr, workstationToken)) return true;
    const cookieTok = parseCookieValue(req.headers.cookie, 'ps_vault_ws');
    return Boolean(cookieTok && constantTimeHexEqual(cookieTok, workstationToken));
  };

  const isAllowedHost = (rawHost) => {
    const h = String(rawHost ?? '').trim().toLowerCase();
    if (!h) return false;
    const p = server?.address?.()?.port ?? opts.port;
    const defaultPort = tlsCreds ? 443 : 80;
    const bases = ['127.0.0.1', 'localhost', '[::1]', opts.host.toLowerCase(), ...lanIps.map((ip) => ip.toLowerCase())];
    for (const base of bases) {
      if (h === `${base}:${p}`) return true;
      if (Number(p) === defaultPort && h === base) return true;
    }
    return false;
  };

  const serveStatic = (req, res, pathname, reqUrl) => {
    const redirTarget = LEGACY_REDIRECTS[pathname];
    if (redirTarget) {
      setSecurityHeaders(res, { Location: redirTarget, 'cache-control': 'no-store' });
      res.writeHead(308);
      res.end();
      return;
    }
    const cleanPath = pathname === '/' ? '/index.html' : pathname;
    const baseStaffPath = cleanPath.replace(/\.html$/, '');
    const isStaffPage = STAFF_COOKIE_PATHS.has(baseStaffPath);
    if (isStaffPage && reqUrl?.searchParams?.has('ws_pair')) {
      const hasProxyHeaders = Boolean(
        req.headers['x-forwarded-for'] || req.headers.forwarded || req.headers.via,
      );
      const candidate = reqUrl.searchParams.get('ws_pair') ?? '';
      if (!hasProxyHeaders && consumePairingCode(candidate)) {
        setSecurityHeaders(res, {
          Location: pathname,
          'cache-control': 'no-store',
          'set-cookie': wsCookieValue,
        });
        res.writeHead(302);
        res.end();
        return;
      }
    }
    const candidates = [cleanPath];
    if (!path.extname(cleanPath)) candidates.push(`${cleanPath}.html`);
    let chosen = null;
    for (const rel of candidates) {
      const resolved = path.resolve(opts.distDir, rel.replace(/^\/+/, ''));
      if (!resolved.startsWith(opts.distDir + path.sep) && resolved !== opts.distDir) {
        setSecurityHeaders(res);
        res.writeHead(400);
        res.end('bad-path');
        return;
      }
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        chosen = resolved;
        break;
      }
    }
    const moduleSource = !chosen ? (RELAY_MODULE_SOURCES[pathname] ?? null) : null;
    const served = chosen ?? (moduleSource && fs.existsSync(moduleSource) ? moduleSource : null);
    if (!served) {
      const notFound = path.join(opts.distDir, '404.html');
      setSecurityHeaders(res, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.writeHead(404);
      res.end(fs.existsSync(notFound) ? fs.readFileSync(notFound) : 'Not found');
      return;
    }
    const ext = path.extname(served);
    const mime = served === moduleSource ? 'application/javascript; charset=utf-8' : (MIME_TYPES[ext] ?? 'application/octet-stream');
    const cache = ext === '.html' ? 'no-store' : 'no-cache';
    const extraHeaders = { 'content-type': mime, 'cache-control': cache };
    setSecurityHeaders(res, extraHeaders, TABLEAU_PATHS.has(pathname) ? buildSelfHostedTableauCsp() : CSP);
    res.writeHead(200);
    res.end(fs.readFileSync(served));
  };

  const handleRequest = async (req, res) => {
    const scheme = tlsCreds ? 'https' : 'http';
    const rawHost = String(req.headers.host || '').trim().toLowerCase();
    if (!isAllowedHost(rawHost)) {
      return sendJson(res, 403, { ok: false, code: 'host-refused' });
    }
    const reqUrl = new URL(req.url || '/', `${scheme}://${rawHost}`);
    const pathname = reqUrl.pathname;

    const aiEnv = {
      AI_PROVIDER: process.env.AI_PROVIDER || 'cql',
      CQL_BASE_URL: process.env.CQL_BASE_URL || '',
      CQL_API_KEY: process.env.CQL_API_KEY || '',
      CQL_COMPLEX_MODEL: process.env.CQL_COMPLEX_MODEL || '',
      CQL_LIGHT_MODEL: process.env.CQL_LIGHT_MODEL || '',
      CQL_COMPLEX_REASONING_EFFORT: process.env.CQL_COMPLEX_REASONING_EFFORT || '',
      CQL_LIGHT_REASONING_EFFORT: process.env.CQL_LIGHT_REASONING_EFFORT || '',
      ALLOW_NON_DIRECT_CQL: process.env.ALLOW_NON_DIRECT_CQL || '',
      ALLOW_MANAGED_VISION: process.env.ALLOW_MANAGED_VISION || '',
      MCP_ORIGIN: process.env.MCP_ORIGIN || '',
      PHARMASOINS_MCP_ORIGIN: process.env.PHARMASOINS_MCP_ORIGIN || '',
      AIPHARM_READER_TOKEN: process.env.AIPHARM_READER_TOKEN || '',
      DKG_API_URL: process.env.DKG_API_URL || '',
      DKG_API_TOKEN: process.env.DKG_API_TOKEN || '',
      PHARMASOINS_DKG_GRAPH_ID: process.env.PHARMASOINS_DKG_GRAPH_ID || '',
    };
    const reasoningMode = ['auto', 'low', 'high'].includes(String(req.headers['x-ps-ai-reasoning'] || '').trim().toLowerCase())
      ? String(req.headers['x-ps-ai-reasoning'] || '').trim().toLowerCase()
      : 'auto';
    const hasLegacyByokHeaders = Boolean(
      String(req.headers['x-ps-ai-key'] || '').trim() || String(req.headers['x-ps-ai-provider'] || '').trim(),
    );
    const aiUnavailableOutcome = (result) => {
      const outage = result?.aiUnavailable;
      return outage
        ? {
            status: outage.status === 429 ? 429 : 503,
            body: {
              ok: false,
              error: 'AI_CANADA_UNAVAILABLE',
              region: outage.region || 'ca-bc-direct',
              retryable: outage.retryable !== false,
            },
          }
        : null;
    };

    if (pathname === '/api/ai/status') {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, code: 'method-not-allowed' });
      return sendJson(res, 200, getPublicAiStatus(aiEnv));
    }

    if (pathname === '/api/ai/translate') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, code: 'method-not-allowed' });
      if (!isValidSameOrigin(req, scheme, rawHost)) {
        return sendJson(res, 403, { ok: false, code: 'origin-refused' });
      }
      let rawBody;
      try {
        rawBody = await readRawBody(req, 32 * 1024);
      } catch (err) {
        return sendJson(res, err?.message === 'payload-too-large' ? 413 : 400, {
          ok: false,
          code: err?.message === 'payload-too-large' ? 'body-too-large' : 'body-invalid',
        });
      }
      const translateRequest = new Request(`${scheme}://${rawHost}${reqUrl.pathname}${reqUrl.search}`, {
        method: req.method,
        headers: buildCleanProxyHeaders(req),
        body: rawBody,
      });
      const webRes = await pagesAiTranslate({ request: translateRequest, env: aiEnv });
      const outHeaders = Object.fromEntries(webRes.headers);
      delete outHeaders['content-length'];
      delete outHeaders['strict-transport-security'];
      setSecurityHeaders(res, outHeaders);
      res.writeHead(webRes.status);
      res.end(Buffer.from(await webRes.arrayBuffer()));
      return;
    }

    if (pathname === '/api/ai/questions' || pathname === '/api/ai/analyze' || pathname === '/api/ai/assist'
      || pathname === '/api/ai/test') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, code: 'method-not-allowed' });
      if (!isValidSameOrigin(req, scheme, rawHost)) {
        return sendJson(res, 403, { ok: false, code: 'origin-refused' });
      }
      const maxAiBytes = (pathname === '/api/ai/analyze' || pathname === '/api/ai/assist')
        ? 4 * 1024 * 1024
        : 64 * 1024;
      let body;
      try { body = await readJsonBody(req, maxAiBytes); } catch (err) {
        if (pathname === '/api/ai/test' && err.message === 'invalid-json') {
          body = {};
        } else {
          return sendJson(res, err.message === 'payload-too-large' ? 413 : 400, { ok: false, code: err.message });
        }
      }
      if (hasLegacyByokHeaders) {
        return sendJson(res, 400, {
          ok: false,
          code: 'byok-removed',
          message: 'Les clés API infonuagiques BYOK ont été retirées. Utilisez CQL Canada (via le proxy Montréal) ou configurez un serveur local auto-hébergé directement dans le navigateur.',
        });
      }
      if (pathname === '/api/ai/test') {
        return sendJson(res, 200, await testAiConnection({ env: aiEnv }));
      }
      const result = pathname === '/api/ai/questions'
        ? await generateAdaptiveQuestions(body ?? {}, { env: aiEnv, reasoningMode })
        : pathname === '/api/ai/assist'
          ? await assistConsultation(body ?? {}, { env: aiEnv, reasoningMode })
          : await analyzeConsultation(body ?? {}, { env: aiEnv, reasoningMode });
      const unavailable = aiUnavailableOutcome(result);
      if (unavailable) return sendJson(res, unavailable.status, unavailable.body);
      return sendJson(res, result?.code === 'mode-invalid' ? 400 : 200, result);
    }

    if (pathname === '/api/places/search' || pathname === '/api/places/detail') {
      const placesEnv = {
        GOOGLE_PLACES_API_KEY: process.env.GOOGLE_PLACES_API_KEY || '',
        PLACES_STUB: process.env.PLACES_STUB || '',
      };
      if (pathname === '/api/places/search' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          enabled: placesEnabled(placesEnv),
          stub: placesEnv.PLACES_STUB === '1',
        });
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, code: 'method-not-allowed' });
      if (!isValidSameOrigin(req, scheme, rawHost)) {
        return sendJson(res, 403, { ok: false, code: 'origin-refused' });
      }
      let body;
      try { body = await readJsonBody(req, 16 * 1024); } catch (err) {
        return sendJson(res, err.message === 'payload-too-large' ? 413 : 400, { ok: false, code: err.message });
      }
      const upstream = pathname === '/api/places/detail'
        ? await placesDetail(placesEnv, body, fetch)
        : await placesSearch(placesEnv, body, fetch, { mode: body?.mode === 'address' ? 'address' : 'pharmacy' });
      const data = await upstream.json().catch(() => ({ ok: false, code: 'places-unavailable' }));
      return sendJson(res, upstream.status, data);
    }

    if (pathname === '/api/direct-link') {
      const directHeaders = buildCleanProxyHeaders(req);
      const hasBody = !['GET', 'HEAD'].includes(req.method || 'GET');
      if (hasBody && !isValidSameOrigin(req, scheme, rawHost)) {
        return sendJson(res, 403, { ok: false, code: 'origin-refused' });
      }
      let rawBody;
      if (hasBody) {
        try {
          rawBody = await readRawBody(req, 16 * 1024);
        } catch (err) {
          return sendJson(res, err?.message === 'payload-too-large' ? 413 : 400, {
            ok: false,
            code: err?.message === 'payload-too-large' ? 'body-too-large' : 'request-invalid',
          });
        }
      }
      const directRequest = new Request(`${scheme}://${rawHost}${reqUrl.pathname}${reqUrl.search}`, {
        method: req.method,
        headers: directHeaders,
        body: hasBody ? rawBody : undefined,
      });
      const directEnv = {
        RESEND_API_KEY: process.env.RESEND_API_KEY || '',
        RESEND_FROM: process.env.RESEND_FROM || '',
        RESEND_RECEIPT_FROM: process.env.RESEND_RECEIPT_FROM || '',
        TELNYX_API_KEY: process.env.TELNYX_API_KEY || '',
        TELNYX_FROM: process.env.TELNYX_FROM || '',
        TELNYX_MESSAGING_PROFILE_ID: process.env.TELNYX_MESSAGING_PROFILE_ID || '',
        CONSULTATION_PHARMACY_MODE: process.env.CONSULTATION_PHARMACY_MODE || 'isolated-fixtures',
      };
      const webRes = await pagesDirectLink({ request: directRequest, env: directEnv });
      const outHeaders = Object.fromEntries(webRes.headers);
      delete outHeaders['content-length'];
      delete outHeaders['strict-transport-security'];
      setSecurityHeaders(res, outHeaders);
      res.writeHead(webRes.status);
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(await webRes.arrayBuffer()));
      return;
    }

    if (pathname === '/relay/v1/client-config' && (req.method === 'GET' || req.method === 'HEAD')) {
      setSecurityHeaders(res, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.writeHead(200);
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ ok: true, localFirst: true }));
      return;
    }

    if (pathname === '/api/remote-vault' || pathname.startsWith('/api/remote-vault/')) {
      const hasBody = !['GET', 'HEAD'].includes(req.method || 'GET');
      let rawBody;
      if (hasBody) {
        try {
          rawBody = await readRawBody(req, 10 * 1024 * 1024);
        } catch (err) {
          return sendJson(res, err?.message === 'payload-too-large' ? 413 : 400, {
            ok: false,
            code: err?.message === 'payload-too-large' ? 'body-too-large' : 'body-invalid',
          });
        }
      }
      const remoteHeaders = buildCleanProxyHeaders(req);
      const remoteReq = new Request(`${scheme}://${rawHost}${reqUrl.pathname}${reqUrl.search}`, {
        method: req.method,
        headers: remoteHeaders,
        body: hasBody && rawBody && rawBody.length > 0 ? rawBody : undefined,
      });
      const remoteEnv = {
        PUBLIC_ORIGIN: `${scheme}://${rawHost}`,
        RESEND_API_KEY: process.env.RESEND_API_KEY || '',
        RESEND_CONTACT_FROM: process.env.RESEND_CONTACT_FROM || '',
        REMOTE_VAULT_PEPPER: process.env.REMOTE_VAULT_PEPPER || '',
        REMOTE_VAULT_ALLOW_DEV_CODE: process.env.REMOTE_VAULT_ALLOW_DEV_CODE || 'true',
      };
      const webRes = await handleRemoteVaultRequest(remoteReq, remoteEnv, { store: remoteVaultStore });
      const outHeaders = Object.fromEntries(webRes.headers);
      delete outHeaders['content-length'];
      delete outHeaders['strict-transport-security'];
      const setCookies = typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
      if (setCookies.length) outHeaders['set-cookie'] = setCookies;
      setSecurityHeaders(res, outHeaders);
      res.writeHead(webRes.status);
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(await webRes.arrayBuffer()));
      return;
    }

    if (pathname === '/api/usage/beacon') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, code: 'method-not-allowed' });
      if (!isValidSameOrigin(req, scheme, rawHost)) return sendJson(res, 403, { ok: false, code: 'origin-refused' });
      return sendJson(res, 202, { ok: true, accepted: 0, local: true });
    }

    if (pathname === '/api/usage/public') {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, code: 'method-not-allowed' });
      return sendJson(res, 200, {
        ok: true,
        public: false,
        mode: 'private',
        founderAuthConfigured: false,
        local: true,
      });
    }

    if (!pathname.startsWith('/api/vault/')) {
      return serveStatic(req, res, pathname, reqUrl);
    }

    const sub = pathname.slice('/api/vault'.length);
    const writeMethod = req.method === 'PUT' || req.method === 'POST' || req.method === 'DELETE';
    if (writeMethod && !isValidSameOrigin(req, scheme, rawHost)) {
      return sendJson(res, 403, { ok: false, code: 'origin-refused' });
    }

    const hasAuthHeader = typeof req.headers.authorization === 'string' && req.headers.authorization.length > 0;

    // 1. iPad / Tablet encrypted dropbox endpoint (Bearer kiosk token required; refuses plaintext).
    if (sub === '/inbox' && req.method === 'POST') {
      const meta = readJsonIfExists(metaPath);
      if (!meta?.kiosk?.enabled || !meta.kiosk?.pairingTokenHash) {
        return sendJson(res, 403, { ok: false, code: 'kiosk-disabled' });
      }
      const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
      const presented = match?.[1]?.trim() ?? '';
      if (!constantTimeHexEqual(sha256Hex(presented), meta.kiosk.pairingTokenHash)) {
        return sendJson(res, 401, { ok: false, code: 'kiosk-unauthorized' });
      }
      let envelope;
      try {
        envelope = await readJsonBody(req, 256 * 1024);
      } catch (err) {
        return sendJson(res, err.message === 'payload-too-large' ? 413 : 400, { ok: false, code: err.message });
      }
      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)
          || 'form' in envelope || 'identity' in envelope || 'answers' in envelope) {
        return sendJson(res, 400, { ok: false, code: 'plaintext-refused' });
      }
      if (envelope.v !== 1 || envelope.alg !== 'P-256+HKDF-SHA256+AES-256-GCM'
          || envelope.vaultId !== meta.vaultId
          || !SUBMISSION_ID_RE.test(String(envelope.submissionId ?? ''))
          || typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string'
          || typeof envelope.ephemeral?.x !== 'string' || typeof envelope.ephemeral?.y !== 'string') {
        return sendJson(res, 400, { ok: false, code: 'inbox-envelope-invalid' });
      }
      const fileName = `${String(Date.now()).padStart(15, '0')}_${envelope.submissionId}.inbox.enc`;
      atomicWriteJson(path.join(opts.dir, 'inbox', fileName), envelope);
      broadcast('inbox', { file: fileName, submissionId: envelope.submissionId });
      return sendJson(res, 201, { ok: true, submissionId: envelope.submissionId });
    }

    // Refuse kiosk Bearer tokens on any workstation read/mutation route.
    if (hasAuthHeader && sub !== '/health') {
      return sendJson(res, 403, { ok: false, code: 'kiosk-token-forbidden' });
    }

    if (sub === '/health' && req.method === 'GET') {
      const boundPort = server.address()?.port ?? opts.port;
      const lanUrls = lanIps.map((ip) => `${scheme}://${ip}:${boundPort}`);
      return sendJson(res, 200, {
        ok: true,
        mode: 'lan-vault',
        https: Boolean(tlsCreds),
        port: boundPort,
        host: opts.host,
        lanUrls,
        hasMeta: fs.existsSync(metaPath),
      });
    }

    if (!hasValidWorkstationAuth(req)) {
      return sendJson(res, 401, { ok: false, code: 'workstation-unauthorized' });
    }

    if (sub === '/pair-code' && req.method === 'POST') {
      if (!isValidSameOrigin(req, scheme, rawHost, { requireOrigin: true })) {
        return sendJson(res, 403, { ok: false, code: 'origin-refused' });
      }
      const pairCode = createPairingCode();
      return sendJson(res, 200, {
        ok: true,
        pairCode,
        expiresAt: new Date(Date.now() + PAIR_CODE_TTL_MS).toISOString(),
        expiresInMs: PAIR_CODE_TTL_MS,
      });
    }

    if (sub === '/stream' && req.method === 'GET') {
      setSecurityHeaders(res, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      res.writeHead(200);
      res.write(`event: ready\ndata: ${JSON.stringify({ updatedAt })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (sub === '/meta') {
      if (req.method === 'GET') {
        const meta = readJsonIfExists(metaPath);
        if (!meta) return sendJson(res, 404, { ok: false, code: 'meta-missing' });
        return sendJson(res, 200, { ok: true, meta });
      }
      if (req.method === 'PUT') {
        let meta;
        try { meta = await readJsonBody(req, 256 * 1024); } catch (err) {
          return sendJson(res, 400, { ok: false, code: err.message });
        }
        if (!meta || meta.format !== 'pharmasoins-vault-meta') {
          return sendJson(res, 400, { ok: false, code: 'meta-invalid' });
        }
        if (lanExposed && (meta.accessMode === 'direct' || 'directKey' in meta)) {
          return sendJson(res, 400, { ok: false, code: 'direct-mode-forbidden-on-lan' });
        }
        atomicWriteJson(metaPath, meta);
        broadcast('meta');
        return sendJson(res, 200, { ok: true });
      }
    }

    if (sub === '/manifest' && req.method === 'GET') {
      const inboxFiles = fs.existsSync(path.join(opts.dir, 'inbox'))
        ? fs.readdirSync(path.join(opts.dir, 'inbox')).filter((n) => SAFE_FILE_RE.test(n))
        : [];
      return sendJson(res, 200, {
        ok: true,
        updatedAt,
        hasSnapshot: fs.existsSync(snapPath),
        inboxCount: inboxFiles.length,
      });
    }

    if (sub === '/events' && req.method === 'GET') {
      const monthsParam = reqUrl.searchParams.get('months');
      const eventsDir = path.join(opts.dir, 'events');
      const requestedMonths = monthsParam
        ? monthsParam.split(',').map((m) => m.trim()).filter((m) => MONTH_DIR_RE.test(m))
        : (fs.existsSync(eventsDir)
          ? fs.readdirSync(eventsDir, { withFileTypes: true })
            .filter((d) => d.isDirectory() && MONTH_DIR_RE.test(d.name))
            .map((d) => d.name)
          : []);
      requestedMonths.sort();
      const files = [];
      for (const month of requestedMonths) {
        const monthDir = path.join(eventsDir, month);
        if (!fs.existsSync(monthDir)) continue;
        const entries = fs.readdirSync(monthDir).filter((n) => SAFE_FILE_RE.test(n)).sort();
        for (const entry of entries) files.push(`${month}/${entry}`);
      }
      return sendJson(res, 200, { ok: true, files });
    }

    const eventMatch = /^\/events\/(\d{4}-\d{2})\/([A-Za-z0-9._-]+\.(?:enc|json))$/.exec(sub);
    if (eventMatch) {
      const [, month, file] = eventMatch;
      if (!MONTH_DIR_RE.test(month) || !SAFE_FILE_RE.test(file) || file.includes('..')) {
        return sendJson(res, 400, { ok: false, code: 'path-invalid' });
      }
      const target = path.join(opts.dir, 'events', month, file);
      if (req.method === 'GET') {
        const sealed = readJsonIfExists(target);
        if (!sealed) return sendJson(res, 404, { ok: false, code: 'event-missing' });
        return sendJson(res, 200, { ok: true, sealed });
      }
      if (req.method === 'PUT') {
        if (fs.existsSync(target)) return sendJson(res, 200, { ok: true, existed: true });
        let sealed;
        try { sealed = await readJsonBody(req, 256 * 1024); } catch (err) {
          return sendJson(res, 400, { ok: false, code: err.message });
        }
        atomicWriteJson(target, sealed);
        broadcast('event', { file: `${month}/${file}` });
        return sendJson(res, 201, { ok: true });
      }
    }

    if (sub === '/snapshot') {
      if (req.method === 'GET') {
        const snapshot = readJsonIfExists(snapPath);
        if (!snapshot) return sendJson(res, 404, { ok: false, code: 'snapshot-missing' });
        return sendJson(res, 200, { ok: true, snapshot });
      }
      if (req.method === 'PUT') {
        let snapshot;
        try { snapshot = await readJsonBody(req, 50 * 1024 * 1024); } catch (err) {
          return sendJson(res, err.message === 'payload-too-large' ? 413 : 400, { ok: false, code: err.message });
        }
        atomicWriteJson(snapPath, snapshot);
        broadcast('snapshot', { revision: snapshot?.revision ?? null });
        return sendJson(res, 200, { ok: true });
      }
    }

    if (sub === '/inbox' && req.method === 'GET') {
      const inboxDir = path.join(opts.dir, 'inbox');
      const files = fs.existsSync(inboxDir)
        ? fs.readdirSync(inboxDir).filter((n) => SAFE_FILE_RE.test(n)).sort()
        : [];
      return sendJson(res, 200, { ok: true, files });
    }

    const inboxMatch = /^\/inbox\/([A-Za-z0-9._-]+\.(?:enc|json))$/.exec(sub);
    if (inboxMatch) {
      const file = decodeURIComponent(inboxMatch[1]);
      if (!SAFE_FILE_RE.test(file) || file.includes('..')) {
        return sendJson(res, 400, { ok: false, code: 'path-invalid' });
      }
      const target = path.join(opts.dir, 'inbox', file);
      if (req.method === 'GET') {
        const envelope = readJsonIfExists(target);
        if (!envelope) return sendJson(res, 404, { ok: false, code: 'inbox-missing' });
        return sendJson(res, 200, { ok: true, envelope });
      }
      if (req.method === 'PUT') {
        let envelope;
        try { envelope = await readJsonBody(req, 256 * 1024); } catch (err) {
          return sendJson(res, 400, { ok: false, code: err.message });
        }
        if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)
            || 'form' in envelope || 'identity' in envelope || 'answers' in envelope) {
          return sendJson(res, 400, { ok: false, code: 'plaintext-refused' });
        }
        if (envelope.v !== 1 || envelope.alg !== 'P-256+HKDF-SHA256+AES-256-GCM') {
          return sendJson(res, 400, { ok: false, code: 'inbox-envelope-invalid' });
        }
        atomicWriteJson(target, envelope);
        broadcast('inbox', { file });
        return sendJson(res, 201, { ok: true });
      }
      if (req.method === 'DELETE') {
        try { fs.unlinkSync(target); } catch { /* already removed */ }
        return sendJson(res, 200, { ok: true });
      }
    }

    return sendJson(res, 404, { ok: false, code: 'not-found' });
  };

  const handler = async (req, res) => {
    try {
      await handleRequest(req, res);
    } catch {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, code: 'server-error' });
      } else {
        try { res.end(); } catch { /* ignore */ }
      }
    }
  };

  const server = tlsCreds
    ? https.createServer({ cert: tlsCreds.cert, key: tlsCreds.key }, (req, res) => { void handler(req, res); })
    : http.createServer((req, res) => { void handler(req, res); });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host, resolve);
  });

  const boundPort = server.address().port;
  const scheme = tlsCreds ? 'https' : 'http';
  const displayHost = opts.host === '0.0.0.0' ? '127.0.0.1' : opts.host;
  const origin = `${scheme}://${displayHost}:${boundPort}`;
  const lanUrls = lanIps.map((ip) => `${scheme}://${ip}:${boundPort}`);

  const close = () => new Promise((resolve) => {
    clearInterval(pingTimer);
    for (const client of sseClients) {
      try { client.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

  return {
    server,
    origin,
    port: boundPort,
    https: Boolean(tlsCreds),
    lanUrls,
    vaultDir: opts.dir,
    workstationToken,
    createPairingCode,
    close,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadLocalEnv(ROOT);
  const cliOpts = parseCliArgs(process.argv.slice(2));
  const started = await startVaultServer(cliOpts);
  console.log(`Pharmasoins Vault LAN Server (${started.https ? 'HTTPS' : 'HTTP'})`);
  console.log(`Vault folder : ${started.vaultDir}`);
  console.log(`Local URL    : ${started.origin}/tableau?ws_pair=${started.createPairingCode()}`);
  if (started.lanUrls.length) {
    console.log(`LAN URLs     : ${started.lanUrls.map((u) => `${u}/tableau?ws_pair=${started.createPairingCode()}`).join(', ')}`);
  }
  const stop = async () => {
    await started.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
