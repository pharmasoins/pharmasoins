// Self-hosted MCP OAuth 2.1 + PKCE S256 + RFC 7591 DCR + One-Time Invite Code
// server middleware for Pharmasoins (`server.mjs`). Zero inline scripts; strict CSP.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import express from 'express';
import { scopeForRole } from './mcp-auth-store.mjs';

const ACCESS_HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const AUTHORIZE_HTML_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'";
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'about:', 'blob:']);
const FLOW_TTL_MS = 15 * 60 * 1000;
const AUTH_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_AUTH_FAILURES_PER_WINDOW = 10;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const MAX_REGISTERS_PER_WINDOW = 20;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseHostHeader(rawHost) {
  const host = String(rawHost ?? '').trim();
  if (!host || /[\s/\\@#?]/.test(host)) return null;
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end < 0) return null;
    const hostname = host.slice(1, end).toLowerCase();
    return { host, hostname };
  }
  const colon = host.lastIndexOf(':');
  const hostname = (colon > 0 ? host.slice(0, colon) : host).toLowerCase();
  return { host, hostname };
}

function isLoopbackHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function safeStrEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Resolve the canonical external origin for OAuth metadata & WWW-Authenticate headers.
 */
export function resolvePublicBaseUrl(req, {
  publicUrl = 'https://pharmasoins.ca',
  allowedHosts = [],
  trustedProxies = new Set(),
  proxySecret = '',
} = {}) {
  const fallback = String(publicUrl || 'https://pharmasoins.ca').replace(/\/+$/, '');
  if (!req) return fallback;

  const allowedSet = new Set(allowedHosts.map((h) => String(h).trim().toLowerCase()).filter(Boolean));
  const remote = String(req.socket?.remoteAddress || '');
  const presentedSecret = String(req.headers?.['x-pharmasoins-proxy-secret'] || '');
  const proxyTrusted = trustedProxies.has(remote) || Boolean(proxySecret && safeStrEqual(presentedSecret, proxySecret));

  const forwardedOrigin = String(req.headers?.['x-pharmasoins-forwarded-origin'] || '').trim();
  if (forwardedOrigin && (proxyTrusted || allowedSet.size > 0)) {
    try {
      const parsed = new URL(forwardedOrigin);
      const hostname = parsed.hostname.toLowerCase();
      const protoOk = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopbackHostname(hostname));
      if (protoOk && !parsed.username && !parsed.password && parsed.pathname === '/' && !parsed.search && !parsed.hash) {
        if (isLoopbackHostname(hostname) || allowedSet.has(hostname)) {
          return parsed.origin;
        }
      }
    } catch {
      // Fall through to Host inspection.
    }
  }

  const parsedHost = parseHostHeader(req.headers?.host);
  if (parsedHost) {
    if (isLoopbackHostname(parsedHost.hostname)) {
      return `http://${parsedHost.host}`;
    }
    if (allowedSet.has(parsedHost.hostname) && !isIP(parsedHost.hostname)) {
      return `https://${parsedHost.host}`;
    }
  }

  return fallback;
}

/**
 * Build an RFC 9728 compliant WWW-Authenticate header for 401 responses.
 */
export function buildWwwAuthenticate(baseUrl, { error = null, description = null, scope = 'mcp:read' } = {}) {
  const base = String(baseUrl || 'https://pharmasoins.ca').replace(/\/+$/, '');
  const parts = [`resource_metadata="${base}/.well-known/oauth-protected-resource"`];
  if (scope) parts.push(`scope="${String(scope).replace(/"/g, '')}"`);
  if (error) parts.push(`error="${String(error).replace(/"/g, '')}"`);
  if (description) parts.push(`error_description="${String(description).replace(/"/g, '').slice(0, 140)}"`);
  return `Bearer ${parts.join(', ')}`;
}

export function isAllowedRedirectUri(rawUri) {
  if (typeof rawUri !== 'string' || !rawUri.trim() || rawUri.length > 1000) return false;
  if (/[\s<>]/.test(rawUri) || rawUri.includes('#')) return false;
  let parsed;
  try {
    parsed = new URL(rawUri);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (FORBIDDEN_SCHEMES.has(parsed.protocol)) return false;
  if (parsed.protocol === 'https:') return Boolean(parsed.hostname);
  if (parsed.protocol === 'http:') return isLoopbackHostname(parsed.hostname);
  return /^[a-z][a-z0-9+.-]{1,30}:$/.test(parsed.protocol);
}

function parseCookies(cookieHeader) {
  const out = {};
  const raw = String(cookieHeader || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function signFlowPayload(payload, secret) {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyFlowToken(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.', 2);
  if (!encoded || !sig) return null;
  const expected = createHmac('sha256', secret).update(encoded).digest('base64url');
  if (!safeStrEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || !Number.isFinite(parsed.exp) || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function renderHtmlShell({ title, body }) {
  return `<!DOCTYPE html>
<html lang="fr-CA">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <title>${escapeHtml(title)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f6f8fa;
      --card: #ffffff;
      --border: #d0d7de;
      --text: #1f2328;
      --muted: #57606a;
      --accent: #0f766e;
      --accent-hover: #0d5e58;
      --danger-bg: #fff1f2;
      --danger-border: #fda4af;
      --danger-text: #9f1239;
      --ok-bg: #ecfdf5;
      --ok-border: #6ee7b7;
      --ok-text: #065f46;
      --code-bg: #f0f3f6;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0d1117;
        --card: #161b22;
        --border: #30363d;
        --text: #e6edf3;
        --muted: #8b949e;
        --accent: #14b8a6;
        --accent-hover: #0d9488;
        --danger-bg: #3b1219;
        --danger-border: #881337;
        --danger-text: #fecdd3;
        --ok-bg: #0c2d23;
        --ok-border: #065f46;
        --ok-text: #a7f3d0;
        --code-bg: #0d1117;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    main {
      max-width: 580px;
      margin: 24px auto;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 24px;
      box-shadow: 0 4px 18px rgba(0, 0, 0, 0.06);
    }
    h1 { margin: 0 0 6px; font-size: 1.35rem; }
    .sub { margin: 0 0 18px; color: var(--muted); font-size: 0.94rem; }
    .badge {
      display: inline-block;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 0.78rem;
      font-weight: 600;
      background: var(--code-bg);
      border: 1px solid var(--border);
      margin-bottom: 12px;
    }
    .box {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px 14px;
      margin: 14px 0;
      font-size: 0.9rem;
    }
    .notice {
      background: var(--code-bg);
      color: var(--muted);
      font-size: 0.85rem;
    }
    .err {
      background: var(--danger-bg);
      border-color: var(--danger-border);
      color: var(--danger-text);
    }
    .ok {
      background: var(--ok-bg);
      border-color: var(--ok-border);
      color: var(--ok-text);
    }
    label { display: block; font-weight: 600; margin-bottom: 6px; font-size: 0.92rem; }
    input[type="text"] {
      width: 100%;
      padding: 11px 12px;
      font-size: 1rem;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg);
      color: var(--text);
      letter-spacing: 0.04em;
    }
    button {
      margin-top: 14px;
      width: 100%;
      padding: 11px 16px;
      font-size: 1rem;
      font-weight: 600;
      border: 0;
      border-radius: 8px;
      background: var(--accent);
      color: #ffffff;
      cursor: pointer;
    }
    button:hover { background: var(--accent-hover); }
    pre {
      overflow-x: auto;
      padding: 12px;
      border-radius: 8px;
      background: var(--code-bg);
      border: 1px solid var(--border);
      font-size: 0.82rem;
      line-height: 1.45;
    }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .meta { font-size: 0.82rem; color: var(--muted); margin-top: 14px; }
  </style>
</head>
<body>
  <main>
    ${body}
  </main>
</body>
</html>`;
}

function sendHtml(res, status, html, { csp = ACCESS_HTML_CSP } = {}) {
  res.status(status).set({
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': csp,
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
    'x-robots-tag': 'noindex, nofollow',
  }).send(html);
}

function decodeFormComponent(raw) {
  const withSpaces = String(raw ?? '').replace(/\+/g, ' ');
  try {
    return decodeURIComponent(withSpaces);
  } catch {
    return String(raw ?? '');
  }
}

function extractClientCredentials(req, body) {
  const bodyClientId = typeof body?.client_id === 'string' ? body.client_id : '';
  const bodyClientSecret = typeof body?.client_secret === 'string' ? body.client_secret : '';
  const authHeader = String(req.headers?.authorization || '').trim();
  if (!/^Basic\s+/i.test(authHeader)) {
    return { ok: true, clientId: bodyClientId, clientSecret: bodyClientSecret, usedBasic: false };
  }
  const encoded = authHeader.slice(authHeader.search(/\s/) + 1).trim();
  if (!encoded || /[^A-Za-z0-9+/=]/.test(encoded)) {
    return { ok: false, status: 401, error: 'invalid_client', error_description: 'Malformed Basic authorization header', usedBasic: true };
  }
  let decoded = '';
  try {
    decoded = Buffer.from(encoded, 'base64').toString('utf8');
  } catch {
    return { ok: false, status: 401, error: 'invalid_client', error_description: 'Malformed Basic authorization header', usedBasic: true };
  }
  const colonIdx = decoded.indexOf(':');
  if (colonIdx <= 0) {
    return { ok: false, status: 401, error: 'invalid_client', error_description: 'Malformed Basic client credentials', usedBasic: true };
  }
  const basicId = decodeFormComponent(decoded.slice(0, colonIdx));
  const basicSecret = decodeFormComponent(decoded.slice(colonIdx + 1));
  if (bodyClientId && bodyClientId !== basicId) {
    return { ok: false, status: 400, error: 'invalid_request', error_description: 'Conflicting client_id in Authorization header and body', usedBasic: true };
  }
  return { ok: true, clientId: basicId, clientSecret: basicSecret || bodyClientSecret, usedBasic: true };
}

function setCorsHeaders(res) {
  res.set({
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
}

function takeAttemptQuota(map, key, maxHits, windowMs) {
  const now = Date.now();
  if (map.size > 2000) {
    for (const [k, v] of map) if (v.until <= now) map.delete(k);
  }
  const entry = map.get(key);
  if (!entry || entry.until <= now) {
    return { allowed: true, count: 0, retryAfterSec: 0 };
  }
  if (entry.count >= maxHits) {
    return {
      allowed: false,
      count: entry.count,
      retryAfterSec: Math.max(1, Math.ceil((entry.until - now) / 1000)),
    };
  }
  return { allowed: true, count: entry.count, retryAfterSec: 0 };
}

function recordFailure(map, key, windowMs) {
  const now = Date.now();
  const prev = map.get(key);
  const next = !prev || prev.until <= now ? { count: 0, until: now + windowMs } : prev;
  next.count += 1;
  map.set(key, next);
}

function buildAuthorizePage({ clientName, redirectUri, scope, flowToken, error = null }) {
  let redirectHost = redirectUri;
  try { redirectHost = new URL(redirectUri).host || redirectUri; } catch { /* ignore */ }
  const errorBox = error
    ? `<div class="box err" role="alert">${escapeHtml(error)}</div>`
    : '';
  return renderHtmlShell({
    title: 'Pharmasoins MCP — Autorisation / Authorize',
    body: `
      <span class="badge">Pharmasoins MCP · OAuth 2.1 + PKCE</span>
      <h1>Autoriser l’accès MCP / Authorize MCP Access</h1>
      <p class="sub">Entrez votre code d’invitation à usage unique (PHS-INV-…) ou votre jeton personnel (phs_tok_…) pour connecter votre client IA au graphe de connaissances Pharmasoins.</p>
      <div class="box">
        <div><strong>Client / App :</strong> ${escapeHtml(clientName)}</div>
        <div><strong>Redirection :</strong> <code>${escapeHtml(redirectHost)}</code></div>
        <div><strong>Portée demandée / Requested scope :</strong> <code>${escapeHtml(scope || 'mcp:read')}</code></div>
      </div>
      ${errorBox}
      <form method="POST" action="/oauth/authorize">
        <input type="hidden" name="flow_token" value="${escapeHtml(flowToken)}">
        <label for="invite_code">Code d’invitation (PHS-INV-…) ou jeton personnel (phs_tok_…) / Invite code or personal token</label>
        <input id="invite_code" name="invite_code" type="text" placeholder="PHS-INV-XXXX-XXXX-XXXX ou phs_tok_..." autocomplete="off" autofocus required maxlength="120">
        <button type="submit">Autoriser la connexion / Authorize</button>
      </form>
      <div class="box notice">
        <strong>Confidentialité / Law 25 :</strong> Ce serveur MCP expose uniquement des protocoles et références cliniques dépersonnalisés. Ne transmettez jamais de noms de patients, NAM/RAMQ ou données nominatives dans vos requêtes.
      </div>
    `,
  });
}

function buildAccessPage({ baseUrl, result = null, error = null }) {
  const mcpUrl = `${baseUrl}/mcp`;
  const errorBox = error
    ? `<div class="box err" role="alert">${escapeHtml(error)}</div>`
    : '';
  const issuedBox = result
    ? `
      <div class="box ok">
        <div><strong>Jeton émis (affiché une seule fois) / Token issued (shown once)</strong></div>
        <div class="meta">Label : <strong>${escapeHtml(result.grant.label)}</strong> · Rôle : <code>${escapeHtml(result.grant.role)}</code>${result.grant.expiresAt ? ` · Expire : <code>${escapeHtml(result.grant.expiresAt.slice(0, 10))}</code>` : ''}</div>
        <pre><code>${escapeHtml(result.token)}</code></pre>
      </div>
      <h2>Configuration CLI / IDE (Authorization: Bearer)</h2>
      <p class="sub">Copiez votre jeton personnel ci-dessus dans l’en-tête <code>Authorization</code> de votre client :</p>
      <pre><code>claude mcp add --transport http --header "Authorization: Bearer ${escapeHtml(result.token)}" pharmasoins ${escapeHtml(mcpUrl)}</code></pre>
      <pre><code>{
  "mcpServers": {
    "pharmasoins": {
      "url": "${escapeHtml(mcpUrl)}",
      "headers": {
        "Authorization": "Bearer ${escapeHtml(result.token)}"
      }
    }
  }
}</code></pre>
    `
    : '';

  return renderHtmlShell({
    title: 'Pharmasoins MCP — Code d’invitation / Invite Access',
    body: `
      <span class="badge">Pharmasoins MCP · Private Access</span>
      <h1>Activer un code d’invitation / Redeem Invite Code</h1>
      <p class="sub">
        <strong>ChatGPT / Claude.ai (Web) :</strong> Ajoutez simplement <code>${escapeHtml(mcpUrl)}</code> comme connecteur MCP — l’écran de connexion OAuth vous demandera ce même code automatiquement.<br>
        <strong>CLI / IDE / API (Gemini CLI, Claude Code, Cursor, OpenCode) :</strong> Échangez votre code ci-dessous contre un jeton Bearer personnel.
      </p>
      ${errorBox}
      ${issuedBox}
      <form method="POST" action="/oauth/access">
        <label for="invite_code">Code d’invitation à usage unique / One-time invite code</label>
        <input id="invite_code" name="invite_code" type="text" placeholder="PHS-INV-XXXX-XXXX-XXXX" autocomplete="off" required maxlength="80">
        <button type="submit">Échanger contre un jeton / Redeem Token</button>
      </form>
      <div class="box notice">
        Le code d’invitation est invalidé dès sa première utilisation. Les contributeurs écrivent uniquement dans une file locale soumise à validation par le curateur — jamais directement dans le graphe public.
      </div>
    `,
  });
}

/**
 * Mount MCP OAuth 2.1, DCR, RFC 9728 / RFC 8414 metadata, and invite-redemption routes.
 */
export function mountMcpOAuth(app, {
  store,
  getBaseUrl,
  rateLimitKeyFn = (req) => String(req.socket?.remoteAddress || 'anon'),
  oauthSecret = null,
} = {}) {
  const secret = String(
    oauthSecret
    || process.env.AIPHARM_OAUTH_SECRET
    || process.env.AIPHARM_OWNER_TOKEN
    || randomBytes(32).toString('hex'),
  );
  const authFailures = new Map();
  const registerBuckets = new Map();

  const urlEncoded = express.urlencoded({ extended: false, limit: '16kb' });
  const jsonParser = express.json({ limit: '16kb' });
  const parseTokenBody = (req, res, next) => {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (ct.includes('application/x-www-form-urlencoded')) return urlEncoded(req, res, next);
    return jsonParser(req, res, next);
  };

  app.use('/.well-known', (req, res, next) => {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.use('/oauth', (req, res, next) => {
    if (['/register', '/token', '/revoke', '/redeem'].includes(req.path)) {
      setCorsHeaders(res);
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    next();
  });

  const handleProtectedResourceMetadata = (req, res) => {
    const base = getBaseUrl(req);
    res.json({
      resource: `${base}/mcp`,
      authorization_servers: [base],
      bearer_methods_supported: ['header'],
      scopes_supported: ['mcp:read', 'mcp:contribute', 'mcp:admin'],
      resource_name: 'Pharmasoins Clinical Knowledge MCP',
      resource_documentation: `${base}/oauth/access`,
    });
  };
  app.get('/.well-known/oauth-protected-resource', handleProtectedResourceMetadata);
  app.get('/.well-known/oauth-protected-resource/mcp', handleProtectedResourceMetadata);

  const handleAuthServerMetadata = (req, res) => {
    const base = getBaseUrl(req);
    res.json({
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['mcp:read', 'mcp:contribute', 'mcp:admin'],
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${base}/oauth/access`,
    });
  };
  app.get('/.well-known/oauth-authorization-server', handleAuthServerMetadata);
  app.get('/.well-known/openid-configuration', handleAuthServerMetadata);

  app.post('/oauth/register', jsonParser, (req, res) => {
    const key = rateLimitKeyFn(req);
    const quota = takeAttemptQuota(registerBuckets, key, MAX_REGISTERS_PER_WINDOW, REGISTER_WINDOW_MS);
    if (!quota.allowed) {
      return res.status(429).set('Retry-After', String(quota.retryAfterSec)).json({
        error: 'too_many_requests',
        error_description: 'Client registration rate limit exceeded',
      });
    }
    recordFailure(registerBuckets, key, REGISTER_WINDOW_MS);

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!redirectUris.length || redirectUris.length > 10 || !redirectUris.every(isAllowedRedirectUri)) {
      console.warn(`[oauth] register 400 reason=invalid_redirect_uri count=${redirectUris.length}`);
      return res.status(400).json({
        error: 'invalid_redirect_uri',
        error_description: 'Provide 1..10 valid HTTPS, loopback HTTP, or safe native redirect_uris without fragments or credentials',
      });
    }
    try {
      const client = store.registerClient({
        clientName: typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name : 'MCP Client',
        redirectUris,
        grantTypes: body.grant_types,
        responseTypes: body.response_types,
        tokenEndpointAuthMethod: body.token_endpoint_auth_method || 'none',
      });
      console.info(`[oauth] register 201 client=${client.clientId} auth=${client.tokenEndpointAuthMethod} uris=${client.redirectUris.length}`);
      return res.status(201).json({
        client_id: client.clientId,
        ...(client.clientSecret ? { client_secret: client.clientSecret, client_secret_expires_at: 0 } : {}),
        client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000),
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        grant_types: client.grantTypes,
        response_types: client.responseTypes,
        token_endpoint_auth_method: client.tokenEndpointAuthMethod,
      });
    } catch (err) {
      console.warn(`[oauth] register 400 reason=invalid_client_metadata`);
      return res.status(400).json({ error: 'invalid_client_metadata', error_description: err.message });
    }
  });

  app.get('/oauth/authorize', (req, res) => {
    const q = req.query || {};
    const responseType = String(q.response_type || '');
    const clientId = String(q.client_id || '');
    let redirectUri = String(q.redirect_uri || '');
    const codeChallenge = String(q.code_challenge || '');
    const codeChallengeMethod = String(q.code_challenge_method || '');
    const state = typeof q.state === 'string' ? q.state : '';
    const resource = typeof q.resource === 'string' ? q.resource : '';
    const scope = typeof q.scope === 'string' && q.scope.trim() ? q.scope.trim().slice(0, 120) : 'mcp:read';

    const client = store.getClient(clientId);
    if (!client) {
      console.warn(`[oauth] authorize GET 400 client=${clientId || 'missing'} reason=unknown-client`);
      return sendHtml(res, 400, renderHtmlShell({
        title: 'Pharmasoins MCP — Erreur OAuth',
        body: '<h1>Client inconnu / Unknown client</h1><div class="box err">Paramètre <code>client_id</code> invalide ou non enregistré.</div>',
      }), { csp: AUTHORIZE_HTML_CSP });
    }
    if (!redirectUri && client.redirectUris.length === 1) {
      redirectUri = client.redirectUris[0];
    }
    if (!client.redirectUris.includes(redirectUri)) {
      console.warn(`[oauth] authorize GET 400 client=${client.clientId} reason=invalid-redirect-uri`);
      return sendHtml(res, 400, renderHtmlShell({
        title: 'Pharmasoins MCP — Erreur OAuth',
        body: '<h1>Redirection refusée / Invalid redirect_uri</h1><div class="box err">L’URI de redirection ne correspond pas à l’enregistrement du client.</div>',
      }), { csp: AUTHORIZE_HTML_CSP });
    }
    if (responseType !== 'code') {
      console.warn(`[oauth] authorize GET 400 client=${client.clientId} reason=unsupported-response-type`);
      return sendHtml(res, 400, renderHtmlShell({
        title: 'Pharmasoins MCP — Erreur OAuth',
        body: '<h1>Type non supporté</h1><div class="box err">Seul <code>response_type=code</code> est accepté.</div>',
      }), { csp: AUTHORIZE_HTML_CSP });
    }
    if (codeChallengeMethod !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
      console.warn(`[oauth] authorize GET 400 client=${client.clientId} reason=pkce-required`);
      return sendHtml(res, 400, renderHtmlShell({
        title: 'Pharmasoins MCP — Erreur PKCE',
        body: '<h1>PKCE S256 requis / PKCE S256 required</h1><div class="box err">Un <code>code_challenge</code> valide avec <code>code_challenge_method=S256</code> est obligatoire.</div>',
      }), { csp: AUTHORIZE_HTML_CSP });
    }

    const base = getBaseUrl(req);
    const nonce = randomBytes(16).toString('hex');
    const flowToken = signFlowPayload({
      nonce,
      issuer: base,
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri,
      codeChallenge,
      codeChallengeMethod: 'S256',
      state,
      resource,
      scope,
      exp: Date.now() + FLOW_TTL_MS,
    }, secret);

    const cookieParts = [`ps_oauth_csrf=${nonce}`, 'Path=/oauth', 'HttpOnly', 'SameSite=Lax'];
    if (base.startsWith('https://')) cookieParts.push('Secure');
    res.setHeader('Set-Cookie', cookieParts.join('; '));

    return sendHtml(res, 200, buildAuthorizePage({
      clientName: client.clientName,
      redirectUri,
      scope,
      flowToken,
    }), { csp: AUTHORIZE_HTML_CSP });
  });

  app.post('/oauth/authorize', urlEncoded, (req, res) => {
    const body = req.body || {};
    const flow = verifyFlowToken(String(body.flow_token || ''), secret);
    const cookies = parseCookies(req.headers.cookie);
    if (!flow || !cookies.ps_oauth_csrf || !safeStrEqual(cookies.ps_oauth_csrf, flow.nonce)) {
      console.warn(`[oauth] authorize POST 400 reason=session-expired hasFlow=${Boolean(flow)} hasCookie=${Boolean(cookies.ps_oauth_csrf)}`);
      return sendHtml(res, 400, renderHtmlShell({
        title: 'Pharmasoins MCP — Session expirée',
        body: '<h1>Session expirée / Session expired</h1><div class="box err">Relancez la connexion depuis votre application IA pour obtenir un nouvel écran d’autorisation.</div>',
      }), { csp: AUTHORIZE_HTML_CSP });
    }

    const key = rateLimitKeyFn(req);
    const quota = takeAttemptQuota(authFailures, key, MAX_AUTH_FAILURES_PER_WINDOW, AUTH_ATTEMPT_WINDOW_MS);
    if (!quota.allowed) {
      console.warn(`[oauth] authorize POST 429 client=${flow.clientId} reason=rate-limited`);
      return sendHtml(res.set('Retry-After', String(quota.retryAfterSec)), 429, buildAuthorizePage({
        clientName: flow.clientName,
        redirectUri: flow.redirectUri,
        scope: flow.scope,
        flowToken: String(body.flow_token || ''),
        error: 'Trop de tentatives. Réessayez dans 15 minutes / Too many attempts.',
      }), { csp: AUTHORIZE_HTML_CSP });
    }

    const rawCredential = String(body.invite_code || '').trim().replace(/^Bearer\s+/i, '').trim();
    const credentialKind = rawCredential.startsWith('phs_tok_') ? 'personal' : 'invite';
    let authorizedGrant = null;
    if (credentialKind === 'personal') {
      const verified = store.verifyAccessToken(rawCredential, { touch: false });
      if (!verified.ok || verified.tokenRecord?.kind !== 'personal') {
        recordFailure(authFailures, key, AUTH_ATTEMPT_WINDOW_MS);
        console.warn(`[oauth] authorize POST 400 client=${flow.clientId} kind=personal reason=invalid-token`);
        return sendHtml(res, 400, buildAuthorizePage({
          clientName: flow.clientName,
          redirectUri: flow.redirectUri,
          scope: flow.scope,
          flowToken: String(body.flow_token || ''),
          error: 'Jeton personnel invalide, suspendu, expiré ou révoqué / Invalid, paused, expired, or revoked personal token.',
        }), { csp: AUTHORIZE_HTML_CSP });
      }
      authorizedGrant = verified.grant;
    } else {
      const redeemed = store.redeemInvite({
        code: rawCredential,
        mode: 'oauth',
        clientId: flow.clientId,
      });
      if (!redeemed.ok) {
        recordFailure(authFailures, key, AUTH_ATTEMPT_WINDOW_MS);
        console.warn(`[oauth] authorize POST 400 client=${flow.clientId} kind=invite reason=invalid-invite`);
        return sendHtml(res, 400, buildAuthorizePage({
          clientName: flow.clientName,
          redirectUri: flow.redirectUri,
          scope: flow.scope,
          flowToken: String(body.flow_token || ''),
          error: redeemed.error,
        }), { csp: AUTHORIZE_HTML_CSP });
      }
      authorizedGrant = redeemed.grant;
    }

    const { code } = store.createAuthCode({
      clientId: flow.clientId,
      redirectUri: flow.redirectUri,
      codeChallenge: flow.codeChallenge,
      codeChallengeMethod: 'S256',
      resource: flow.resource,
      scope: scopeForRole(authorizedGrant.role),
      grantId: authorizedGrant.id,
    });

    const issuer = flow.issuer || getBaseUrl(req);
    const redirectTarget = new URL(flow.redirectUri);
    redirectTarget.searchParams.set('code', code);
    if (flow.state) redirectTarget.searchParams.set('state', flow.state);
    redirectTarget.searchParams.set('iss', issuer);

    let redirectHost = 'unknown';
    try { redirectHost = new URL(flow.redirectUri).host || 'unknown'; } catch { /* ignore */ }
    console.info(`[oauth] authorize POST 302 client=${flow.clientId} grant=${authorizedGrant.id} kind=${credentialKind} redirectHost=${redirectHost}`);

    const clearCookieParts = ['ps_oauth_csrf=', 'Path=/oauth', 'Max-Age=0', 'HttpOnly', 'SameSite=Lax'];
    if (issuer.startsWith('https://')) clearCookieParts.push('Secure');
    res.set({
      'cache-control': 'no-store',
      'set-cookie': clearCookieParts.join('; '),
    });
    return res.redirect(302, redirectTarget.toString());
  });

  app.post('/oauth/token', parseTokenBody, (req, res) => {
    res.set({ 'cache-control': 'no-store', pragma: 'no-cache' });
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const grantType = String(body.grant_type || '');
    const creds = extractClientCredentials(req, body);
    if (!creds.ok) {
      if (creds.status === 401 && creds.usedBasic) {
        res.set('WWW-Authenticate', 'Basic realm="pharmasoins-oauth"');
      }
      console.warn(`[oauth] token POST ${creds.status} grant_type=${grantType || 'missing'} error=${creds.error}`);
      return res.status(creds.status).json({ error: creds.error, error_description: creds.error_description });
    }

    if (grantType === 'authorization_code') {
      const result = store.exchangeAuthCode({
        code: body.code,
        clientId: creds.clientId,
        clientSecret: creds.clientSecret,
        redirectUri: String(body.redirect_uri || ''),
        codeVerifier: body.code_verifier,
      });
      if (!result.ok) {
        const status = result.status === 401 ? 401 : 400;
        if (status === 401 && creds.usedBasic) {
          res.set('WWW-Authenticate', 'Basic realm="pharmasoins-oauth"');
        }
        console.warn(`[oauth] token POST ${status} grant_type=authorization_code client=${creds.clientId || 'missing'} error=${result.error}`);
        return res.status(status).json({ error: result.error, error_description: result.error_description });
      }
      console.info(`[oauth] token POST 200 grant_type=authorization_code client=${creds.clientId || 'unknown'} grant=${result.grant?.id || 'unknown'}`);
      return res.json({
        access_token: result.access_token,
        token_type: result.token_type,
        expires_in: result.expires_in,
        refresh_token: result.refresh_token,
        scope: result.scope,
      });
    }

    if (grantType === 'refresh_token') {
      const result = store.exchangeRefreshToken({
        refreshToken: body.refresh_token,
        clientId: creds.clientId || null,
        clientSecret: creds.clientSecret || null,
      });
      if (!result.ok) {
        const status = result.status === 401 ? 401 : 400;
        if (status === 401 && creds.usedBasic) {
          res.set('WWW-Authenticate', 'Basic realm="pharmasoins-oauth"');
        }
        console.warn(`[oauth] token POST ${status} grant_type=refresh_token client=${creds.clientId || 'missing'} error=${result.error}`);
        return res.status(status).json({ error: result.error, error_description: result.error_description });
      }
      console.info(`[oauth] token POST 200 grant_type=refresh_token client=${creds.clientId || 'unknown'} grant=${result.grant?.id || 'unknown'}`);
      return res.json({
        access_token: result.access_token,
        token_type: result.token_type,
        expires_in: result.expires_in,
        refresh_token: result.refresh_token,
        scope: result.scope,
      });
    }

    console.warn(`[oauth] token POST 400 grant_type=${grantType || 'missing'} error=unsupported_grant_type`);
    return res.status(400).json({
      error: 'unsupported_grant_type',
      error_description: 'Supported grant_type values: authorization_code, refresh_token',
    });
  });

  app.post('/oauth/revoke', parseTokenBody, (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (typeof body.token === 'string' && body.token) {
      store.revokeRawToken(body.token);
    }
    return res.status(200).json({ ok: true });
  });

  app.get('/oauth/access', (req, res) => {
    return sendHtml(res, 200, buildAccessPage({ baseUrl: getBaseUrl(req) }));
  });

  app.post('/oauth/access', urlEncoded, (req, res) => {
    const baseUrl = getBaseUrl(req);
    const key = rateLimitKeyFn(req);
    const quota = takeAttemptQuota(authFailures, key, MAX_AUTH_FAILURES_PER_WINDOW, AUTH_ATTEMPT_WINDOW_MS);
    if (!quota.allowed) {
      return sendHtml(res.set('Retry-After', String(quota.retryAfterSec)), 429, buildAccessPage({
        baseUrl,
        error: 'Trop de tentatives. Réessayez dans 15 minutes / Too many attempts.',
      }));
    }
    const redeemed = store.redeemInvite({ code: req.body?.invite_code, mode: 'personal' });
    if (!redeemed.ok) {
      recordFailure(authFailures, key, AUTH_ATTEMPT_WINDOW_MS);
      return sendHtml(res, 400, buildAccessPage({ baseUrl, error: redeemed.error }));
    }
    return sendHtml(res, 200, buildAccessPage({ baseUrl, result: redeemed }));
  });

  app.post('/oauth/redeem', parseTokenBody, (req, res) => {
    const baseUrl = getBaseUrl(req);
    const key = rateLimitKeyFn(req);
    const quota = takeAttemptQuota(authFailures, key, MAX_AUTH_FAILURES_PER_WINDOW, AUTH_ATTEMPT_WINDOW_MS);
    if (!quota.allowed) {
      return res.status(429).set('Retry-After', String(quota.retryAfterSec)).json({
        error: 'too_many_requests',
        error_description: 'Too many failed invite attempts; retry later',
      });
    }
    const code = req.body?.inviteCode ?? req.body?.invite_code ?? req.body?.code;
    const redeemed = store.redeemInvite({ code, mode: 'personal' });
    if (!redeemed.ok) {
      recordFailure(authFailures, key, AUTH_ATTEMPT_WINDOW_MS);
      return res.status(400).json({ error: 'invalid_invite', error_description: redeemed.error });
    }
    return res.status(201).json({
      ok: true,
      token: redeemed.token,
      tokenId: redeemed.tokenRecord.id,
      grantId: redeemed.grant.id,
      label: redeemed.grant.label,
      role: redeemed.grant.role,
      scope: scopeForRole(redeemed.grant.role),
      expiresAt: redeemed.grant.expiresAt,
      mcpUrl: `${baseUrl}/mcp`,
      warning: 'Store this token securely; it is shown only once.',
    });
  });
}
